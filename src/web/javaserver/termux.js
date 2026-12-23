'use strict'
// Termux のパッケージ置き場から、Android 向けに作られた OpenJDK とライブラリを取ってきて展開する。
// (PocketCube Server の TermuxRepo・DebExtractor と同じ動き。MIT・しろのAIあそびば)
// Termux のパッケージは Android の libc(bionic)向けなので、スマホでそのまま動く。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const zlib = require('zlib')
const http = require('./http')

const MAIN_BASE = 'https://packages-cf.termux.dev/apt/termux-main'
const MAIN_INDEX = [MAIN_BASE + '/dists/stable/main/binary-aarch64']
// playit.gg のエージェントは Termux User Repository(TUR)にある。一覧が取れないときは GitHub の写し
const TUR_BASE = 'https://tur.kcubeterm.com'
const TUR_INDEX = [TUR_BASE + '/dists/tur-packages/tur/binary-aarch64', 'https://raw.githubusercontent.com/termux-user-repository/dists/master/dists/tur-packages/tur/binary-aarch64']

const TERMUX_PREFIX = 'data/data/com.termux/files/usr/'
const TERMUX_PREFIX_ABS = '/data/data/com.termux/files/usr'
const MAX_META = 1 << 20
const PKG_RE = /^[a-z0-9][a-z0-9+.-]{0,99}$/

function parseDepends(v) {
  if (!v || !v.trim()) return []
  return v.split(',').map(p => p.split('|')[0].trim().split(' ')[0].split('(')[0].trim()).filter(Boolean)
}

function parseIndex(text) {
  const out = new Map()
  for (const block of text.split('\n\n')) {
    const f = {}
    for (const line of block.split('\n')) {
      if (!line || line[0] === ' ' || line[0] === '\t') continue // (何行にもわたる説明は使わない)
      const i = line.indexOf(':')
      if (i <= 0) continue
      f[line.slice(0, i)] = line.slice(i + 1).trim()
    }
    if (!f.Package || !f.Filename || !PKG_RE.test(f.Package)) continue // (名前はファイル名にも使うので、決まった形だけ)
    out.set(f.Package, { name: f.Package, version: f.Version || '', depends: [...parseDepends(f.Depends), ...parseDepends(f['Pre-Depends'])], filename: f.Filename, sha256: f.SHA256 || null, size: Number(f.Size) || -1 })
  }
  return out
}

async function loadIndex(dirs = MAIN_INDEX, log = () => {}) {
  let last
  for (const dir of dirs) {
    for (const name of ['Packages', 'Packages.gz']) {
      const url = dir + '/' + name
      try {
        log('パッケージ一覧を取得: ' + url.replace(/^https:\/\//, '').split('/')[0] + ' の ' + name)
        let buf = await http.getBuffer(url)
        if (name.endsWith('.gz')) buf = zlib.gunzipSync(buf)
        const map = parseIndex(buf.toString('utf8'))
        if (map.size) { log('  ' + map.size + ' 個のパッケージを読み込みました'); return map }
      } catch (e) { last = e; log('  取得できませんでした: ' + e.message) }
    }
  }
  throw new Error('パッケージ一覧を取得できませんでした' + (last ? '(' + last.message + ')' : ''))
}

// root と、その依存を全部たどる
function resolve(index, root, log = () => {}) {
  const out = new Map()
  const stack = [root]
  while (stack.length) {
    const name = stack.pop()
    if (out.has(name)) continue
    const p = index.get(name)
    if (!p) { log('  ※ ' + name + ' は一覧に無いので飛ばします'); continue }
    out.set(name, p)
    for (const d of p.depends) if (!out.has(d)) stack.push(d)
  }
  return [...out.values()]
}

function checkFilename(p) {
  const fn = p.filename
  if (fn.startsWith('/') || fn.includes('..') || fn.includes('://') || !/^[A-Za-z0-9._+~/:-]+$/.test(fn)) throw new Error(p.name + ' のファイル名がおかしいので、ダウンロードしません')
}

// ---- .deb の展開 ----
// (場所の確かめは realpathSync.native で。JS の realpathSync は「リンク/..」を文字の上で消すので、本当の行き先と違うことがある)
const lstat = f => { try { return fs.lstatSync(f) } catch (_) { return null } }

class Extractor {
  constructor(usrDir, log = () => {}) {
    this.usr = usrDir
    fs.mkdirSync(usrDir, { recursive: true })
    this.usrReal = fs.realpathSync.native(usrDir)
    this.log = log
  }
  inside(f) {
    let c
    try { c = fs.realpathSync.native(f) } catch (_) { return false }
    return c === this.usrReal || c.startsWith(this.usrReal + path.sep)
  }
  // 親のフォルダを作り、それが usr の中にあるか確かめる(途中のリンクで外へ出ないように)
  safeParent(target) {
    const parent = path.dirname(target)
    // (作る前に、すでにあるいちばん近い親で確かめる)
    let p = parent
    while (!lstat(p)) p = path.dirname(p)
    if (!this.inside(p)) return false // (壊れたリンクも、たどれないので外とみなす)
    try { fs.mkdirSync(parent, { recursive: true }) } catch (_) { return false }
    return this.inside(parent)
  }
  mapPath(raw) {
    let n = raw.replace(/^\.\//, '').replace(/^\/+/, '')
    if (!n.startsWith(TERMUX_PREFIX)) return null
    n = n.slice(TERMUX_PREFIX.length).replace(/\/+$/, '')
    if (!n) return null
    const parts = n.split('/')
    if (parts.some(s => s === '..' || s === '.' || s === '')) return null
    return path.join(this.usr, ...parts)
  }
  // usr の中のリンクを全部たどり直して、外に出るものを消す
  sweepLinks() {
    const walk = d => {
      let ents = []
      try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch (_) { return }
      for (const e of ents) {
        const f = path.join(d, e.name)
        if (e.isSymbolicLink()) {
          let real = null
          try { real = fs.realpathSync.native(f) } catch (_) { continue }
          if (!(real === this.usrReal || real.startsWith(this.usrReal + path.sep))) { fs.rmSync(f, { force: true }); this.log('  ※ たどると usr の外に出るリンクを消しました: ' + path.relative(this.usr, f)) }
        } else if (e.isDirectory()) walk(f)
      }
    }
    walk(this.usr)
  }
  async extract(debFile) {
    const fd = fs.openSync(debFile, 'r')
    try {
      const rd = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.subarray(0, n) }
      if (rd(0, 8).toString('latin1') !== '!<arch>\n') throw new Error('deb ではありません: ' + path.basename(debFile))
      let pos = 8
      const total = fs.fstatSync(fd).size
      while (pos + 60 <= total) {
        const h = rd(pos, 60)
        const name = h.toString('latin1', 0, 16).trim().replace(/\/$/, '')
        const sizeText = h.toString('latin1', 48, 58).trim()
        const size = /^\d+$/.test(sizeText) ? Number(sizeText) : -1
        pos += 60
        if (size < 0 || pos + size > total) throw new Error('deb が壊れています: ' + path.basename(debFile))
        if (name.startsWith('data.tar')) {
          if (size === 0) throw new Error('deb の中身が空です: ' + path.basename(debFile))
          const src = fs.createReadStream(debFile, { start: pos, end: pos + size - 1 })
          let stream
          if (name.endsWith('.xz')) {
            const { XzReadableStream } = require('xz-decompress')
            const { Readable } = require('stream')
            stream = Readable.fromWeb(new XzReadableStream(Readable.toWeb(src)))
          } else if (name.endsWith('.gz')) { stream = zlib.createGunzip(); src.on('error', e => stream.destroy(e)); src.pipe(stream) }
          else if (name === 'data.tar') stream = src
          else { src.destroy(); throw new Error('対応していない圧縮の形: ' + name) }
          try { await this.untar(stream) } finally { src.destroy(); stream.destroy() }
          return
        }
        pos += size + (size % 2)
      }
      throw new Error('data.tar が見つかりません: ' + path.basename(debFile))
    } finally { fs.closeSync(fd) }
  }
  async untar(stream) {
    // (流れてくる tar を 512 バイトずつ読む)
    let buf = Buffer.alloc(0)
    const chunks = stream[Symbol.asyncIterator]()
    let ended = false
    const need = async n => {
      while (buf.length < n && !ended) {
        const r = await chunks.next()
        if (r.done) ended = true
        else buf = buf.length ? Buffer.concat([buf, r.value]) : Buffer.from(r.value)
      }
      return buf.length >= n
    }
    const take = n => { const b = buf.subarray(0, n); buf = buf.subarray(n); return b }
    const skip = async n => { while (n > 0) { if (!(await need(Math.min(n, 1 << 20)))) throw new Error('tar が途中で切れています'); const k = Math.min(n, buf.length); take(k); n -= k } }
    const str = (b, o, l) => { const s = b.subarray(o, o + l); const z = s.indexOf(0); return (z < 0 ? s : s.subarray(0, z)).toString('utf8') }
    const oct = (b, o, l) => {
      let v
      if (b[o] & 0x80) { v = 0; for (let i = o + 1; i < o + l; i++) v = v * 256 + b[i] } // (大きいファイルは base-256)
      else { const s = str(b, o, l).trim(); v = !s ? 0 : /^[0-7]+$/.test(s) ? parseInt(s, 8) : -1 }
      if (!Number.isSafeInteger(v) || v < 0 || v > 16 * 1024 ** 3) throw new Error('tar の見出しが壊れています')
      return v
    }
    let longName = null, longLink = null, paxPath = null, paxLink = null
    const links = [], made = []
    let sawEnd = false
    while (true) {
      if (!(await need(512))) break
      const h = take(512)
      if (h.every(x => x === 0)) { sawEnd = true; break }
      const type = String.fromCharCode(h[156] || 48)
      const size = oct(h, 124, 12)
      const mode = oct(h, 100, 8)
      let name = str(h, 0, 100)
      const prefix = str(h, 345, 155)
      if (prefix) name = prefix + '/' + name
      let link = str(h, 157, 100)
      const padded = Math.ceil(size / 512) * 512
      if ('LKx'.includes(type) && size > MAX_META) throw new Error('tar の見出しが大きすぎます')
      if (type === 'L' || type === 'K' || type === 'x') {
        if (!(await need(padded))) throw new Error('tar が途中で切れています')
        const body = take(padded).subarray(0, size)
        if (type === 'L') longName = body.toString('utf8').replace(/\0+$/, '')
        else if (type === 'K') longLink = body.toString('utf8').replace(/\0+$/, '')
        else {
          // pax: "長さ key=value\n" の並び
          let i = 0
          while (i < body.length) {
            const sp = body.indexOf(32, i); if (sp < 0) break
            const len = Number(body.toString('latin1', i, sp)); if (!Number.isInteger(len) || len <= sp - i + 1 || i + len > body.length) break
            const kv = body.toString('utf8', sp + 1, i + len - 1)
            const eq = kv.indexOf('=')
            if (eq > 0) { const k = kv.slice(0, eq), v = kv.slice(eq + 1); if (k === 'path') paxPath = v; if (k === 'linkpath') paxLink = v }
            i += len
          }
        }
        continue
      }
      if (type === 'g') { await skip(padded); continue }
      name = paxPath || longName || name
      link = paxLink || longLink || link
      longName = longLink = paxPath = paxLink = null
      const target = this.mapPath(name)
      if (!target || !this.safeParent(target)) { if (target) this.log('  ※ usr の外を指すので飛ばします: ' + name); await skip(padded); continue }
      if (type === '5') {
        const st = lstat(target)
        if (st && !st.isDirectory()) { this.log('  ※ フォルダの場所にほかの物があるので飛ばします: ' + name) }
        else if (!st) fs.mkdirSync(target)
        await skip(padded)
      } else if (type === '2') {
        // (Termux の場所を指すリンクは usr を指すように直す。usr の外を指すリンクは作らない)
        const to = link === TERMUX_PREFIX_ABS || link.startsWith(TERMUX_PREFIX_ABS + '/') ? this.usr + link.slice(TERMUX_PREFIX_ABS.length) : link
        const resolved = path.resolve(path.dirname(target), to)
        const usrAbs = path.resolve(this.usr)
        if (!(resolved === usrAbs || resolved.startsWith(usrAbs + path.sep))) { this.log('  ※ usr の外を指すリンクなので飛ばします: ' + name + ' → ' + link); await skip(padded); continue }
        const st = lstat(target)
        if (st && st.isDirectory()) { this.log('  ※ フォルダの場所にリンクは作りません: ' + name); await skip(padded); continue }
        if (st) fs.rmSync(target, { force: true })
        try { fs.symlinkSync(to, target); made.push(target) } catch (e) { this.log('  ※ リンクを作れません: ' + name + ' (' + e.message + ')') }
        await skip(padded)
      } else if (type === '1') {
        // ハードリンク: 中身がそろってから写す
        const from = this.mapPath(link)
        if (from) links.push([from, target])
        await skip(padded)
      } else if (type === '0' || type === '\0' || type === '7') {
        const st = lstat(target)
        if (st && st.isDirectory()) { this.log('  ※ フォルダの場所にファイルは書きません: ' + name); await skip(padded); continue }
        if (st) fs.rmSync(target, { force: true }) // (リンクならリンクだけ消す。たどった先には書かない)
        const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600)
        try {
          let left = size
          while (left > 0) {
            if (!(await need(Math.min(left, 1 << 20)))) throw new Error('tar が途中で切れています: ' + name)
            const k = Math.min(left, buf.length)
            const chunk = take(k)
            let off = 0
            while (off < chunk.length) off += fs.writeSync(fd, chunk, off, chunk.length - off) // (一度に全部書けないこともある)
            left -= k
          }
        } finally { fs.closeSync(fd) }
        fs.chmodSync(target, (mode & 0o111) ? 0o700 : 0o600)
        await skip(padded - size)
      } else {
        await skip(padded) // (デバイスなどは要らない)
      }
    }
    if (!sawEnd) throw new Error('tar が途中で切れています')
    // (リンクを組み合わせると、1つずつ見たときは中でも、たどると外に出ることがある。たどった先で確かめ直す)
    for (const l of made) {
      let real = null
      try { real = fs.realpathSync.native(l) } catch (_) { continue } // (先がまだ無いリンクは、たどれないので害がない)
      if (!(real === this.usrReal || real.startsWith(this.usrReal + path.sep))) { fs.rmSync(l, { force: true }); this.log('  ※ たどると usr の外に出るリンクを消しました: ' + path.relative(this.usr, l)) }
    }
    for (const [from, to] of links) {
      // (元は usr の中の、リンクでない普通のファイルだけ。たどって外のファイルを写さない)
      const sf = lstat(from)
      if (!sf || !sf.isFile() || !this.inside(from) || !this.safeParent(to)) { this.log('  ※ ハードリンクを写せません: ' + to); continue }
      const st = lstat(to)
      if (st && st.isDirectory()) continue
      try { if (st) fs.rmSync(to, { force: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); fs.chmodSync(to, sf.mode & 0o777) } catch (e) { this.log('  ※ ハードリンクを写せません: ' + to + ' (' + e.message + ')') }
    }
    // (残りを読み切る。途中でやめると xz の読み手が止まらないことがある)
    while (!ended) { const r = await chunks.next(); if (r.done) ended = true }
  }
}

// (版の「1:」(エポック)はファイル名に : が入るので、URL では %3A にする。PocketCube はここで止まる)
// .deb をダウンロードして、大きさと SHA256 を確かめる。失敗したら書きかけを消す
async function download(base, p, dest, onProgress) {
  checkFilename(p)
  await http.download(base + '/' + p.filename.replace(/:/g, '%3A'), dest, { sha256: p.sha256, size: p.size > 0 ? p.size : undefined, onProgress })
}

module.exports = { MAIN_BASE, MAIN_INDEX, TUR_BASE, TUR_INDEX, parseIndex, parseDepends, loadIndex, resolve, download, Extractor }
