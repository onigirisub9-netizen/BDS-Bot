'use strict'
// MOD(Paper ならプラグイン)の一覧。jar の中の説明ファイルから名前と前提 MOD を読む。
// オフにするときは「.jar.disabled」に名前を変える(ローダーは .jar だけを読む)。
// (PocketCube Server の Mods と同じ動き。MIT・しろのAIあそびば)
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const catalog = require('./catalog')
const BOM = String.fromCharCode(0xfeff)

// ---- jar(zip)の中のファイルを読む ----
function readZipEntries(file, wanted) {
  const out = {}
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const tailLen = Math.min(size, 65557)
    const tail = Buffer.alloc(tailLen)
    fs.readSync(fd, tail, 0, tailLen, size - tailLen)
    let eocd = -1
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    if (eocd < 0) return out
    const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16)
    if (cdSize > 8 * 1048576 || count > 200000) return out
    const cd = Buffer.alloc(cdSize)
    fs.readSync(fd, cd, 0, cdSize, cdOff)
    let p = 0
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break
      const method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24)
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32), loff = cd.readUInt32LE(p + 42)
      const name = cd.toString('utf8', p + 46, p + 46 + nlen)
      p += 46 + nlen + xlen + clen
      if (!wanted.includes(name) || name in out || usize > 4 * 1048576 || csize > 4 * 1048576) continue // (同じ名前が何度あっても1回だけ)
      if (cd.readUInt32LE(p - 46 - nlen - xlen - clen) !== 0x02014b50) break
      const lh = Buffer.alloc(30)
      if (fs.readSync(fd, lh, 0, 30, loff) !== 30 || lh.readUInt32LE(0) !== 0x04034b50) continue
      const data = Buffer.alloc(csize)
      fs.readSync(fd, data, 0, csize, loff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28))
      // (書いてある大きさは偽れるので、展開する量にも上限を付ける)
      try { const buf = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 4 * 1048576 }) : null; if (buf) out[name] = buf.toString('utf8') } catch (_) {}
    }
  } finally { fs.closeSync(fd) }
  return out
}

// ローダー本体や Minecraft など、MOD として入れなくてよいもの
const BUILT_IN = new Set(['minecraft', 'java', 'forge', 'neoforge', 'javafml', 'lowcodefml', 'fml', 'mcp', 'fabricloader', 'fabric-loader', 'quilt_loader', 'quilt_base', 'paper', 'spigot', 'bukkit'])

// mods.toml をざっくり読む: 表示名・modId・必須の依存
function parseToml(t) {
  let name = null, section = '', depId = null, depRequired = false, depRange = null, mcRange = null
  const ids = new Set(), req = new Set()
  const flush = () => { if (depId && depRequired) req.add(depId); if (depId === 'minecraft' && depRange) mcRange = depRange; depId = null; depRequired = false; depRange = null }
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.split(' #')[0].trim()
    if (line.startsWith('[')) { if (section.startsWith('[[dependencies')) flush(); section = line; continue }
    const i = line.indexOf('=')
    const k = (i < 0 ? line : line.slice(0, i)).trim()
    const v = i < 0 ? '' : line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
    if (section === '[[mods]]') { if (k === 'modId') ids.add(v); if (k === 'displayName' && name == null) name = v }
    else if (section.startsWith('[[dependencies')) {
      if (k === 'modId') { if (depId) flush(); depId = v }
      if (k === 'versionRange') depRange = v
      if (k === 'mandatory' && v === 'true') depRequired = true
      if (k === 'type' && v.toLowerCase() === 'required') depRequired = true
    }
  }
  if (section.startsWith('[[dependencies')) flush()
  return { name, ids, req, mcRange }
}

function read(file) {
  const base = path.basename(file)
  const enabled = base.endsWith('.jar')
  let name = base.replace(/\.disabled$/, '').replace(/\.jar$/, '')
  const ids = new Set(), req = new Set(), kinds = new Set(), mcReq = []
  let clientOnly = false, isRange = false
  try {
    const z = readZipEntries(file, ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml', 'fabric.mod.json', 'quilt.mod.json', 'paper-plugin.yml', 'plugin.yml'])
    if (z['META-INF/neoforge.mods.toml'] != null) kinds.add('neoforge')
    if (z['META-INF/mods.toml'] != null) kinds.add('forge')
    const toml = z['META-INF/neoforge.mods.toml'] || z['META-INF/mods.toml']
    if (toml) { const tm = parseToml(toml); if (tm.name) name = tm.name; tm.ids.forEach(x => ids.add(x)); tm.req.forEach(x => req.add(x)); if (tm.mcRange) { mcReq.push(tm.mcRange); isRange = true } }
    const S = v => typeof v === 'string' && v.length <= 200 ? v : null // (おかしい値は使わない)
    const isObj = v => v && typeof v === 'object' && !Array.isArray(v)
    if (z['fabric.mod.json']) {
      kinds.add('fabric')
      try {
        const o = JSON.parse(z['fabric.mod.json'].replace(BOM, '').replace(/[\r\n\t]+/g, ' '))
        if (isObj(o)) {
          if (o.environment === 'client') clientOnly = true
          const mc = isObj(o.depends) ? o.depends.minecraft : null
          if (S(mc)) mcReq.push(mc); else if (Array.isArray(mc)) mc.filter(S).forEach(x => mcReq.push(x))
          if (S(o.name)) name = o.name
          if (S(o.id)) ids.add(o.id)
          if (Array.isArray(o.provides)) o.provides.filter(S).forEach(x => ids.add(x))
          if (isObj(o.depends)) Object.keys(o.depends).forEach(x => req.add(x))
        }
      } catch (_) {}
    }
    if (z['quilt.mod.json']) {
      kinds.add('quilt')
      try {
        const ql = (JSON.parse(z['quilt.mod.json']) || {}).quilt_loader
        if (isObj(ql)) {
          if (S(ql.id)) ids.add(ql.id)
          if (isObj(ql.metadata) && S(ql.metadata.name)) name = ql.metadata.name
          if (Array.isArray(ql.depends)) for (const d of ql.depends) { if (S(d)) req.add(d); else if (isObj(d) && !d.optional && S(d.id)) req.add(d.id) }
        }
      } catch (_) {}
    }
    const yml = z['paper-plugin.yml'] || z['plugin.yml']
    if (yml) {
      kinds.add('plugin')
      let m = /^name:\s*['"]?([^'"\n]+)/m.exec(yml)
      if (m) { name = m[1].trim(); ids.add(name.toLowerCase()) }
      m = /^depend:\s*\[([^\]]*)\]/m.exec(yml)
      if (m) m[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').toLowerCase()).filter(Boolean).forEach(x => req.add(x))
    }
  } catch (_) { /* 読めない jar は名前だけで出す */ }
  // (おかしい jar で一覧や相性の確かめが重くならないよう、数と長さに上限を付ける)
  const cut = a => a.filter(x => typeof x === 'string' && x.length <= 200).slice(0, 100)
  return { file: base, enabled, name: String(name).slice(0, 200), ids: cut([...ids]), requires: cut([...req].filter(x => !BUILT_IN.has(x) && !ids.has(x))), kinds: [...kinds], clientOnly, mcReq: cut(mcReq).slice(0, 10), mcReqIsRange: isRange }
}

// ---- Minecraft の版の条件に合うか ----
function termOk(mc, t) {
  t = t.trim()
  if (!t || t === '*') return true
  const m = /^(>=|<=|>|<|=|~|\^)?\s*(.+)$/.exec(t)
  if (!m) return true
  const op = m[1] || '', v = m[2].trim()
  if (/[xX*]$/.test(v)) { const pre = v.replace(/\.?[xX*]$/, ''); return mc === pre || mc.startsWith(pre + '.') }
  const c = catalog.compare(mc, v)
  switch (op) {
    case '>=': return c >= 0
    case '<=': return c <= 0
    case '>': return c > 0
    case '<': return c < 0
    case '~': return c >= 0 && catalog.key(mc).slice(0, 2).join('.') === catalog.key(v).slice(0, 2).join('.')
    case '^': return c >= 0 && catalog.key(mc)[0] === catalog.key(v)[0]
    default: return catalog.key(mc).join('.') === catalog.key(v).join('.') || mc === v
  }
}
// Fabric の条件(空白区切りは「かつ」)
const predOk = (mc, pred) => pred.trim().split(/\s+/).every(t => termOk(mc, t))
// Forge の範囲("[1.20,1.21)" や "[1.20.1]"。いくつか並んでいるときは「または」)
function rangeOk(mc, r) {
  const parts = r.match(/[\[(][^\])]*[\])]/g)
  if (!parts) return predOk(mc, r)
  return parts.some(p => {
    const lo = p[0], hi = p[p.length - 1], body = p.slice(1, -1)
    if (!body.includes(',')) return catalog.compare(mc, body) === 0
    const [a, b] = body.split(',').map(s => s.trim())
    if (a) { const c = catalog.compare(mc, a); if (lo === '[' ? c < 0 : c <= 0) return false }
    if (b) { const c = catalog.compare(mc, b); if (hi === ']' ? c > 0 : c >= 0) return false }
    return true
  })
}
function matches(mc, reqs, isRange) { try { return reqs.some(r => isRange ? rangeOk(mc, r) : predOk(mc, r)) } catch (_) { return true } }

// このワールドに合わない MOD か(ローダー違い・版違い・画面だけの MOD)
function fitProblem(m, p) {
  const k = new Set(m.kinds)
  const label = (catalog.TYPES[p.type] || {}).label || p.type
  if (k.size) {
    const ok = { fabric: k.has('fabric'), quilt: k.has('quilt') || k.has('fabric'), forge: k.has('forge'), neoforge: k.has('neoforge') || k.has('forge'), paper: k.has('plugin'), vanilla: true }[p.type]
    if (!ok) {
      const forWhat = k.has('plugin') ? 'Paper などのプラグイン' : k.has('neoforge') ? 'NeoForge 用' : k.has('forge') ? 'Forge 用' : k.has('quilt') ? 'Quilt 用' : 'Fabric 用'
      return m.name + ' は ' + forWhat + 'です。このワールド(' + label + ')では使えません。'
    }
  }
  if (m.clientOnly) return m.name + ' は遊ぶ側(PC)だけで使う MOD です。サーバーでは読み込まれません。'
  if (m.mcReq.length && !matches(p.mc, m.mcReq, m.mcReqIsRange)) return m.name + ' は Minecraft ' + m.mcReq.join(' / ') + ' 用です。このワールドは ' + p.mc + ' なので、このままだと起動しません。'
  return null
}

const isFabricApiModule = d => d === 'fabric' || d === 'fabric-api' || d === 'fabric-api-base' || /^fabric-[a-z0-9-]+-v\d+$/.test(d)
// 足りない前提 MOD・合わない MOD
function problems(mods, p) {
  const on = mods.filter(m => m.enabled)
  const fit = p ? on.map(m => fitProblem(m, p)).filter(Boolean) : []
  const haveOn = new Set(on.flatMap(m => m.ids))
  const off = mods.filter(m => !m.enabled)
  const miss = on.flatMap(m => m.requires.filter(d => !haveOn.has(d)).filter(d =>
    // Fabric API の中の細かいモジュール(fabric-xxx-v1・fabric-api-base など)は Fabric API 本体に入っている
    !(isFabricApiModule(d) && (haveOn.has('fabric-api') || haveOn.has('fabric') || haveOn.has('quilted_fabric_api'))) && !(d.startsWith('quilt') && haveOn.has('quilted_fabric_api'))
  ).map(d => {
    const offMod = off.find(o => o.ids.includes(d))
    return offMod ? m.name + ' に必要な ' + offMod.name + ' がオフです。オンにしないと起動に失敗することがあります。' : m.name + ' に必要な「' + d + '」が入っていません。'
  }))
  return [...new Set([...fit, ...miss])]
}

const JAR_RE = /^[^/\\\0]{1,120}\.jar(\.disabled)?$/
const isRealDir = d => { try { return fs.lstatSync(d).isDirectory() } catch (_) { return false } }
function list(dir) {
  if (!isRealDir(dir)) return [] // (mods がリンクなら読まない)
  let names = []
  try { names = fs.readdirSync(dir) } catch (_) {}
  const isFile = n => { try { return fs.lstatSync(path.join(dir, n)).isFile() } catch (_) { return false } } // (リンクは読まない)
  const mods = names.filter(n => JAR_RE.test(n) && !n.startsWith('.') && isFile(n)).map(n => read(path.join(dir, n)))
  for (const m of mods) m.library = mods.some(o => o !== m && o.requires.some(r => m.ids.includes(r)))
  return mods.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
}
function safeName(name) {
  let n = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[\r\n\0]/g, '').trim()
  if (/\.jar$/i.test(n) && !n.endsWith('.jar')) n = n.slice(0, -4) + '.jar'
  return n
}
// 入れる。うまくいったら null、だめなら理由(入れた名前は safeName(name))
function add(dir, name, buf) {
  const n = safeName(name)
  if (!JAR_RE.test(n) || n.startsWith('.') || !n.endsWith('.jar') || n.length <= 4) return '「' + n + '」は jar ファイルではないので入れませんでした'
  if (fs.existsSync(path.join(dir, n + '.disabled'))) return '「' + n + '」はオフの状態で入っています。一覧でオンにしてください'
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return '「' + n + '」は jar(zip)の形ではありません'
  try { fs.lstatSync(path.join(dir, n)); return '「' + n + '」はもう入っています。入れ替えるときは、先に一覧で消してください' } catch (_) {}
  fs.mkdirSync(dir, { recursive: true })
  // (書きかけの jar がローダーに読まれないよう、別名で書いてから名前を変える。別名は毎回変えて、すでにある物には書かない)
  const tmp = path.join(dir, '.' + Date.now().toString(36) + Math.random().toString(36).slice(2) + '.part')
  fs.writeFileSync(tmp, buf, { flag: 'wx' })
  try { fs.renameSync(tmp, path.join(dir, n)) } catch (e) { fs.rmSync(tmp, { force: true }); throw e }
  return null
}
// もう書き終えた一時ファイルを入れる(大きいファイルをメモリに全部読まないため)。うまくいったら null
function addFile(dir, name, tmpFile) {
  const n = safeName(name)
  const fail = msg => { fs.rmSync(tmpFile, { force: true }); return msg }
  if (!isRealDir(dir)) return fail('MOD のフォルダがありません')
  if (!JAR_RE.test(n) || n.startsWith('.') || !n.endsWith('.jar') || n.length <= 4) return fail('「' + n + '」は jar ファイルではないので入れませんでした')
  if (fs.existsSync(path.join(dir, n + '.disabled'))) return fail('「' + n + '」はオフの状態で入っています。一覧でオンにしてください')
  const head = Buffer.alloc(4); const fd = fs.openSync(tmpFile, 'r'); try { fs.readSync(fd, head, 0, 4, 0) } finally { fs.closeSync(fd) }
  if (head.readUInt32LE(0) !== 0x04034b50) return fail('「' + n + '」は jar(zip)の形ではありません')
  // (同じ名前の MOD は上書きしない。入れ替えるときは、先に消してもらう)
  try { fs.lstatSync(path.join(dir, n)); return fail('「' + n + '」はもう入っています。入れ替えるときは、先に一覧で消してください') } catch (_) {}
  fs.renameSync(tmpFile, path.join(dir, n))
  return null
}
const isPlainFile = f => { try { return fs.lstatSync(f).isFile() } catch (_) { return false } }
function setEnabled(dir, file, on) {
  if (!JAR_RE.test(file) || file.startsWith('.') || !isRealDir(dir)) return false
  const from = path.join(dir, file)
  if (!isPlainFile(from)) return false
  const to = path.join(dir, on ? file.replace(/\.disabled$/, '') : (file.endsWith('.disabled') ? file : file + '.disabled'))
  if (from === to || !fs.existsSync(from) || fs.existsSync(to)) return false // (同じ名前のものを上書きして消さない)
  fs.renameSync(from, to)
  return true
}
function remove(dir, file) { if (!JAR_RE.test(file) || file.startsWith('.') || !isRealDir(dir)) return false; const f = path.join(dir, file); if (!isPlainFile(f)) return false; fs.rmSync(f); return true }

module.exports = { list, read, add, addFile, safeName, setEnabled, remove, problems, fitProblem, matches, readZipEntries }
