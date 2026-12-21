// ============================================================
// 自作サーバーの世話: ワールドのバックアップ・戻す・止まった理由・自動で起動し直すかどうか
//   mcserver-api.js から使う。考え方は PocketCube Server(MIT・しろのAIあそびば)を参考にした。コードは自分で書いた
//
//   バックアップの置き場所: mcserver-data/backups/<種類>/<ワールド>/<日付-時刻-理由>/
//     world/        ワールドのフォルダの写し(チャンクはもう圧縮してあるので、zip にはしない)
//     backup.json   いつ・なぜ・大きさ
// ============================================================
const fs = require('fs')
const path = require('path')

const ID_RE = /^\d{8}-\d{6}-(manual|auto|before)(-\d+)?$/
const DAY = 24 * 60 * 60 * 1000
const KEEP_BEFORE = 2 // 「戻す前の控え」を残す数

const two = n => String(n).padStart(2, '0')
function stamp(d) { return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) }

// 中のファイルの一覧(相対パス・大きさ)。書いている途中の .tmp とリンクは入れない
async function walk(dir, rel = '') {
  const out = []
  for (const e of await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name)
    if (e.isDirectory()) out.push(...await walk(dir, p))
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push({ p, size: (await fs.promises.stat(path.join(dir, p))).size })
  }
  return out
}

async function copyTree(from, to, files) {
  for (const f of files) {
    const dst = path.join(to, f.p)
    await fs.promises.mkdir(path.dirname(dst), { recursive: true })
    await fs.promises.copyFile(path.join(from, f.p), dst)
  }
}

function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize } catch (_) { return Infinity } // (調べられない node では止めない)
}

const mb = n => (n / 1048576).toFixed(1) + 'MB'

class Backups {
  constructor(data) { this.data = data; this.root = path.join(data, 'backups') }
  dir(kind, world) { return path.join(this.root, kind, world) }

  list(kind, world) {
    let names
    try { names = fs.readdirSync(this.dir(kind, world)) } catch (_) { return [] }
    const out = []
    for (const id of names) {
      if (!ID_RE.test(id)) continue
      try { out.push({ id, ...JSON.parse(fs.readFileSync(path.join(this.dir(kind, world), id, 'backup.json'), 'utf8')) }) } catch (_) {}
    }
    return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  }

  async create(kind, world, worldDir, reason, keep) {
    if (!fs.existsSync(path.join(worldDir, 'level.json'))) throw new Error('ワールド「' + world + '」はまだありません')
    const files = await walk(worldDir)
    const size = files.reduce((n, f) => n + f.size, 0)
    // (空きを使い切ると、サーバー自身の保存もできなくなる)
    const free = freeBytes(this.data)
    if (free < size * 1.2 + 200 * 1048576) throw new Error('空き容量が足りません(ワールド ' + mb(size) + '・空き ' + mb(free) + ')')
    const base = this.dir(kind, world)
    fs.mkdirSync(base, { recursive: true })
    const now = new Date()
    let id = stamp(now) + '-' + reason
    for (let n = 2; fs.existsSync(path.join(base, id)); n++) id = stamp(now) + '-' + reason + '-' + n
    // (写し終わってから名前を付ける。途中で止まった物を、使えるバックアップと思わないように)
    const tmp = path.join(base, '.part-' + id)
    try {
      await copyTree(worldDir, path.join(tmp, 'world'), files)
      fs.writeFileSync(path.join(tmp, 'backup.json'), JSON.stringify({ at: now.getTime(), reason, size, files: files.length }))
      fs.renameSync(tmp, path.join(base, id))
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true })
      throw e
    }
    this.prune(kind, world, keep)
    return { id, at: now.getTime(), reason, size, files: files.length }
  }

  // 自動の物だけ、古い順に消す。自分で作った物(manual)は消さない
  prune(kind, world, keep) {
    const base = this.dir(kind, world)
    const list = this.list(kind, world)
    const old = [...list.filter(b => b.reason === 'auto').slice(Math.max(1, keep)), ...list.filter(b => b.reason === 'before').slice(KEEP_BEFORE)]
    for (const b of old) fs.rmSync(path.join(base, b.id), { recursive: true, force: true })
    for (const n of fs.readdirSync(base)) if (n.startsWith('.part-')) fs.rmSync(path.join(base, n), { recursive: true, force: true })
  }

  find(kind, world, id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null
    return this.list(kind, world).find(b => b.id === id) || null
  }

  // 戻す(サーバーが止まっているときだけ呼ぶ)。今のワールドは先に控えを取る
  async restore(kind, world, worldDir, id, keep) {
    const b = this.find(kind, world, id)
    if (!b) throw new Error('そのバックアップはありません')
    const from = path.join(this.dir(kind, world), id, 'world')
    const files = await walk(from)
    if (files.length !== b.files || !files.some(f => f.p === 'level.json')) throw new Error('バックアップが壊れています(ファイルの数が合いません)。今のワールドはそのままです')
    const next = path.join(this.data, '.restore-' + process.pid), old = path.join(this.data, '.replaced-' + process.pid)
    for (const d of [next, old]) fs.rmSync(d, { recursive: true, force: true })
    try {
      await copyTree(from, next, files)
      const before = fs.existsSync(path.join(worldDir, 'level.json')) ? await this.create(kind, world, worldDir, 'before', keep) : null
      fs.mkdirSync(path.dirname(worldDir), { recursive: true })
      const had = fs.existsSync(worldDir)
      if (had) fs.renameSync(worldDir, old)
      try { fs.renameSync(next, worldDir) } catch (e) { if (had) fs.renameSync(old, worldDir); throw e }
      fs.rmSync(old, { recursive: true, force: true })
      return { before }
    } finally { fs.rmSync(next, { recursive: true, force: true }) }
  }

  remove(kind, world, id) {
    if (!this.find(kind, world, id)) return false
    fs.rmSync(path.join(this.dir(kind, world), id), { recursive: true, force: true })
    return true
  }

  // 自動のバックアップの時間か(1日に1回)
  due(kind, world, now = Date.now()) {
    const last = this.list(kind, world).find(b => b.reason === 'auto')
    return !last || now - last.at >= DAY
  }
}

// ログと終わり方から、止まった理由をやさしい言葉にする。分からなければ null
function explain(log, code, signal) {
  const port = /EADDRINUSE[^\n]*?:(\d+)\s*$/m.exec(log)
  if (port) return 'ポート ' + port[1] + ' が、ほかのアプリかサーバーで使われています。そちらを止めるか、設定でポートの番号を変えてください。'
  if (/EADDRINUSE|Address already in use|BindException/i.test(log)) return 'ポートが、ほかのアプリかサーバーで使われています。そちらを止めるか、設定でポートの番号を変えてください。'
  if (/ENOSPC|No space left on device/i.test(log)) return '端末の空き容量がなくなりました。いらないファイルを消してください。'
  if (/heap out of memory|OutOfMemoryError|Allowed memory size/i.test(log)) return 'メモリが足りなくなりました。「見える距離」を小さくするか、アドオン・プラグインを減らしてください。'
  if (/UnsupportedClassVersionError/.test(log)) return 'Java が古すぎます。Java 17 以上を入れてください。'
  if (/設定 .*(おかしい|読めない)ので起動しません/.test(log)) return '設定ファイル(mcserver.json)がおかしいので、起動できません。'
  if (signal === 'SIGKILL' || code === 137) return '端末に止められました。メモリが足りないか、電池を守る機能のためです。ほかのアプリを閉じるか、BDS Bot を電池の最適化から外してください。'
  return null
}

// 落ちたあと、自動で起動し直すか。{ again, why }
//   crashes: 前に自動で起動し直した時刻の一覧
const WINDOW = 10 * 60 * 1000
const MAX_RESTARTS = 3
function decideRestart({ enabled, reachedReady, crashes, now = Date.now() }) {
  if (!enabled) return { again: false, why: '' }
  if (!reachedReady) return { again: false, why: '起動の途中で止まったので、自動では起動し直しません(同じ所でまた止まるため)' }
  if (crashes.filter(t => now - t < WINDOW).length >= MAX_RESTARTS) return { again: false, why: '10分の間に何度も落ちたので、自動で起動し直すのをやめました' }
  return { again: true, why: '' }
}

module.exports = { Backups, explain, decideRestart }
