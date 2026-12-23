'use strict'
// サーバー構成(ワールド1つぶん)。種類・版・MOD・ワールドを構成ごとに別々に持つ。
// 置き場所: <javaserver>/profiles/<id>/{profile.json, server/, backups/}
// (PocketCube Server の Profiles・Settings・Backup と同じ動き。MIT・しろのAIあそびば。バックアップは zip ではなくフォルダの写し)
const fs = require('fs')
const os = require('os')
const path = require('path')
const catalog = require('./catalog')

const ID_RE = /^[a-z0-9]{6,24}$/

function writeAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp'
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

class Profiles {
  constructor(base) { this.base = base; this.root = path.join(base, 'profiles') }
  dir(id) { if (!ID_RE.test(String(id))) throw new Error('構成の ID がおかしいです'); return path.join(this.root, id) }
  serverDir(p) { const d = path.join(this.dir(p.id), 'server'); fs.mkdirSync(d, { recursive: true }); return d }
  backupDir(p) { const d = path.join(this.dir(p.id), 'backups'); fs.mkdirSync(d, { recursive: true }); return d }
  addonDir(p) { const t = catalog.TYPES[p.type]; if (!t || !t.addonDir) return null; const d = path.join(this.serverDir(p), t.addonDir); fs.mkdirSync(d, { recursive: true }); return d }
  all() {
    let names = []
    try { names = fs.readdirSync(this.root) } catch (_) {}
    return names.filter(n => ID_RE.test(n)).map(n => this.get(n)).filter(Boolean).sort((a, b) => (b.lastPlayed || b.created) - (a.lastPlayed || a.created))
  }
  // (構成のファイルがあるか。読めない・壊れているときも「ある」)
  exists(id) { try { return fs.existsSync(path.join(this.dir(id), 'profile.json')) } catch (_) { return false } }
  get(id) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'profile.json'), 'utf8')) } catch (_) { return null }
  }
  save(p) { fs.mkdirSync(this.dir(p.id), { recursive: true }); writeAtomic(path.join(this.dir(p.id), 'profile.json'), JSON.stringify(p, null, 2)) }
  create({ name, type, mc, loader }) {
    if (!catalog.TYPES[type]) throw new Error('サーバーの種類がおかしいです')
    if (!catalog.isSupported(mc)) throw new Error('この版(' + mc + ')は使えません(1.18 以降の正式版だけです)')
    if (type !== 'vanilla' && !(typeof loader === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(loader) && !loader.includes('..'))) throw new Error(catalog.TYPES[type].label + ' の版を選んでください')
    const p = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      name: String(name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40) || 'ワールド',
      type, mc, loader: type === 'vanilla' ? null : loader, java: catalog.javaFor(mc),
      created: Date.now(), lastPlayed: 0, installed: false, launch: []
    }
    this.save(p)
    return p
  }
  touch(p) { p.lastPlayed = Date.now(); this.save(p) }
  rename(id, name) { const p = this.get(id); if (!p) return null; p.name = String(name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40) || p.name; this.save(p); return p }
  remove(id) { fs.rmSync(this.dir(id), { recursive: true, force: true }) }
  describe(p) {
    const t = catalog.TYPES[p.type] || { label: p.type }
    if (p.type === 'vanilla') return 'バニラ ・ Minecraft ' + p.mc
    if (p.type === 'paper') return 'Paper ビルド ' + p.loader + ' ・ Minecraft ' + p.mc
    return t.label + ' ' + p.loader + ' ・ Minecraft ' + p.mc
  }

  // ---- server.properties ----
  readProps(p) {
    const out = {}
    try {
      for (const line of fs.readFileSync(path.join(this.serverDir(p), 'server.properties'), 'utf8').split(/\r?\n/)) {
        if (!line || line.startsWith('#')) continue
        const i = line.indexOf('=')
        if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
      }
    } catch (_) {}
    return out
  }
  // 決めた項目だけ書き換える(ほかの行・並びはそのまま)
  writeProps(p, changes) {
    const file = path.join(this.serverDir(p), 'server.properties')
    let lines = []
    // (読めないときは、消してしまわないよう書かない。無いときだけ新しく作る)
    try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/) } catch (e) { if (e.code !== 'ENOENT') throw e }
    const want = new Map(Object.entries(changes).filter(([k]) => /^[a-z0-9][a-z0-9.-]{0,63}$/.test(k)).map(([k, v]) => [k, String(v).replace(/[\r\n]/g, ' ')]))
    const done = new Set()
    lines = lines.map(l => {
      const i = l.indexOf('=')
      if (l.startsWith('#') || i <= 0) return l
      const k = l.slice(0, i).trim()
      if (!want.has(k)) return l
      done.add(k); return k + '=' + want.get(k) // (同じ項目が何行あっても全部変える)
    })
    while (lines.length && lines[lines.length - 1] === '') lines.pop()
    for (const [k, v] of want) if (!done.has(k)) lines.push(k + '=' + v)
    writeAtomic(file, lines.join('\n') + '\n')
  }
  levelName(p) { return this.readProps(p)['level-name'] || 'world' }
  // バックアップの対象(Paper などはネザーとエンドが別のフォルダ)
  worldDirs(p) {
    const sd = this.serverDir(p), n = this.levelName(p)
    if (!/^[^/\\]+$/.test(n) || n === '..' || n === '.') return []
    // (リンクはたどらない。写しに中身が入らなかったり、戻すときに外を消したりしないように)
    return [n, n + '_nether', n + '_the_end'].filter(x => { try { return fs.lstatSync(path.join(sd, x)).isDirectory() } catch (_) { return false } })
  }

  // ---- EULA(利用者が画面で自分でチェックしたときだけ書く) ----
  eulaAccepted(p) {
    try { return fs.readFileSync(path.join(this.serverDir(p), 'eula.txt'), 'utf8').split(/\r?\n/).some(l => l.trim().toLowerCase() === 'eula=true') } catch (_) { return false }
  }
  writeEula(p, accepted) {
    writeAtomic(path.join(this.serverDir(p), 'eula.txt'), '# https://aka.ms/MinecraftEULA\n# アプリの画面で利用者本人がチェックした結果\neula=' + (accepted === true) + '\n')
  }
}

// ---- 設定(全部の構成で共通) ----
const DEFAULTS = { memoryMb: 4096, autoRestart: true, autoBackup: true, keepBackups: 5 }
class Settings {
  constructor(base) { this.file = path.join(base, 'settings.json') }
  // この端末で選べるメモリ上限(MB)。全体から 3GB ほどは OS とほかのアプリに残す
  maxMemoryMb() { return Math.max(1024, Math.floor(os.totalmem() / 1048576) - 3072) }
  get() {
    let s = {}
    try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch (_) {}
    const out = { ...DEFAULTS, ...s }
    out.memoryMb = Math.min(Math.max(1024, Number(out.memoryMb) || 4096), this.maxMemoryMb())
    out.keepBackups = Math.min(Math.max(1, Number(out.keepBackups) || 5), 50)
    out.maxMemoryMb = this.maxMemoryMb()
    return out
  }
  set(body) {
    const cur = this.get()
    const next = { memoryMb: cur.memoryMb, autoRestart: cur.autoRestart, autoBackup: cur.autoBackup, keepBackups: cur.keepBackups, lastBackupDay: cur.lastBackupDay || {} }
    if (body && 'memoryMb' in body) next.memoryMb = Number(body.memoryMb) || cur.memoryMb
    for (const k of ['autoRestart', 'autoBackup']) if (body && k in body) next[k] = body[k] === true
    if (body && 'keepBackups' in body) next.keepBackups = Number(body.keepBackups) || cur.keepBackups
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    writeAtomic(this.file, JSON.stringify(next, null, 2))
    return this.get()
  }
  setLastBackupDay(id, day) {
    const s = this.get(); const m = s.lastBackupDay || {}; m[id] = day
    let raw = {}; try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch (_) {}
    raw.lastBackupDay = m
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    writeAtomic(this.file, JSON.stringify(raw, null, 2))
  }
}

// ---- バックアップ(フォルダの写し。backups/<日時>/ に world・world_nether・world_the_end) ----
const STAMP_RE = /^\d{8}-\d{6}(-\d+)?$/
function stamp(d = new Date()) { const z = n => String(n).padStart(2, '0'); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) }
function dirSize(d) { let n = 0; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); n += e.isDirectory() ? dirSize(f) : (e.isFile() ? fs.statSync(f).size : 0) } } catch (_) {} return n }

class Backup {
  constructor(profiles) { this.profiles = profiles; this.pinned = new Set() }
  list(p) {
    const bd = this.profiles.backupDir(p)
    return fs.readdirSync(bd).filter(n => STAMP_RE.test(n)).map(n => {
      let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(bd, n, 'backup.json'), 'utf8')) } catch (_) {}
      return { id: n, time: meta.time || fs.statSync(path.join(bd, n)).mtimeMs, size: meta.size || 0, worlds: meta.worlds || [], reason: meta.reason || 'manual' }
    }).sort((a, b) => b.time - a.time)
  }
  free(dir) { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize } catch (_) { return Infinity } }
  // サーバーが動いている間は、呼ぶ側で save-off・save-all flush してから呼ぶ
  create(p, reason, keep, log = () => {}) {
    const dirs = this.profiles.worldDirs(p)
    if (!dirs.length) { log('バックアップするワールドがまだありません'); return null }
    const sd = this.profiles.serverDir(p), bd = this.profiles.backupDir(p)
    const need = dirs.reduce((n, d) => n + dirSize(path.join(sd, d)), 0)
    if (this.free(bd) < need + 300 * 1048576) throw new Error('空き容量が足りないので、バックアップしませんでした')
    let id = stamp(), k = 2
    while (fs.existsSync(path.join(bd, id))) id = stamp() + '-' + k++
    const part = path.join(bd, '.part-' + id)
    try {
      fs.rmSync(part, { recursive: true, force: true })
      for (const d of dirs) fs.cpSync(path.join(sd, d), path.join(part, d), { recursive: true, filter: s => path.basename(s) !== 'session.lock' })
      fs.writeFileSync(path.join(part, 'backup.json'), JSON.stringify({ time: Date.now(), size: need, worlds: dirs, reason, mc: p.mc, type: p.type }))
      fs.renameSync(part, path.join(bd, id))
    } catch (e) { fs.rmSync(part, { recursive: true, force: true }); throw e }
    // 古いものを消す(戻している途中のものは残す)
    const all = this.list(p).filter(b => b.id !== id)
    for (const b of all.slice(Math.max(1, keep) - 1)) if (!this.pinned.has(p.id + '/' + b.id)) fs.rmSync(path.join(bd, b.id), { recursive: true, force: true })
    log('バックアップが終わりました(' + Math.round(need / 1048576) + 'MB、' + keep + '個まで残します)')
    return { id, size: need }
  }
  // サーバーを止めた状態で呼ぶ。今のワールドを先にバックアップしてから、選んだものに戻す
  restore(p, id, keep, log = () => {}) {
    if (!STAMP_RE.test(String(id))) throw new Error('そのバックアップはありません')
    const src = path.join(this.profiles.backupDir(p), id)
    if (!fs.existsSync(src)) throw new Error('そのバックアップはありません')
    const key = p.id + '/' + id
    this.pinned.add(key)
    try {
      const sd = this.profiles.serverDir(p)
      // (戻すのはワールドのフォルダだけ。サーバー本体や設定は上書きしない。先に中身を確かめてから、今のワールドの控えを取る)
      let meta = {}
      try { meta = JSON.parse(fs.readFileSync(path.join(src, 'backup.json'), 'utf8')) } catch (_) {}
      const isDir = f => { try { return fs.lstatSync(f).isDirectory() } catch (_) { return false } }
      const base = (Array.isArray(meta.worlds) ? meta.worlds : []).find(n => typeof n === 'string' && isDir(path.join(src, n)) && fs.existsSync(path.join(src, n, 'level.dat')))
      const worlds = base && /^[^/\\.][^/\\]{0,63}$/.test(base) ? [base, base + '_nether', base + '_the_end'].filter(n => meta.worlds.includes(n) && isDir(path.join(src, n))) : []
      if (!worlds.length) throw new Error('このバックアップにはワールドが入っていません')
      // (今のワールドと同じ名前のときだけ戻す。違う名前だと、控えを取っていないフォルダを消してしまうため)
      if (base !== this.profiles.levelName(p)) throw new Error('このバックアップのワールドの名前(' + base + ')が、今の設定(level-name=' + this.profiles.levelName(p) + ')と違うので戻せません')
      if (['mods', 'plugins', 'libraries', 'config', 'logs', 'crash-reports', 'versions', 'cache'].includes(base)) throw new Error('このバックアップは戻せません')
      const need = worlds.reduce((n, w) => n + dirSize(path.join(src, w)), 0)
      if (this.free(sd) < need + 100 * 1048576) throw new Error('空き容量が足りないので、戻しませんでした')
      try { this.create(p, 'before', keep + 1, log) } catch (e) { log('戻す前のバックアップができませんでした: ' + e.message); throw e }
      // (先に別の場所へ写し終えてから入れかえる。途中で失敗しても今のワールドは残る)
      const stage = path.join(sd, '.restore-' + Date.now())
      const old = path.join(sd, '.old-' + Date.now())
      let keepOld = false
      try {
        for (const w of worlds) fs.cpSync(path.join(src, w), path.join(stage, w), { recursive: true })
        fs.mkdirSync(old)
        const current = [...new Set([...this.profiles.worldDirs(p), ...worlds.filter(w => { try { return fs.lstatSync(path.join(sd, w)).isDirectory() } catch (_) { return false } })])]
        const moved = []
        try {
          for (const d of current) { fs.renameSync(path.join(sd, d), path.join(old, d)); moved.push(d) }
          for (const w of worlds) fs.renameSync(path.join(stage, w), path.join(sd, w))
        } catch (e) {
          // (元に戻す。戻せなかったら、今のワールドは消さずに残して知らせる)
          for (const w of worlds) { try { if (!fs.existsSync(path.join(stage, w))) fs.rmSync(path.join(sd, w), { recursive: true, force: true }) } catch (_) {} }
          for (const d of moved) { try { fs.renameSync(path.join(old, d), path.join(sd, d)) } catch (_) { keepOld = true } }
          if (keepOld) log('※ 元に戻せなかったワールドを ' + old + ' に残しました')
          throw e
        }
        if (worlds.length && !worlds.includes(this.profiles.levelName(p))) log('※ バックアップのワールドの名前(' + worlds.join('・') + ')が、今の設定(level-name=' + this.profiles.levelName(p) + ')と違います')
      } finally {
        fs.rmSync(stage, { recursive: true, force: true })
        if (!keepOld) fs.rmSync(old, { recursive: true, force: true })
      }
      log('バックアップ ' + id + ' に戻しました')
    } finally { this.pinned.delete(key) }
  }
  remove(p, id) {
    if (!STAMP_RE.test(String(id))) return false
    const d = path.join(this.profiles.backupDir(p), id)
    if (!fs.existsSync(d)) return false
    fs.rmSync(d, { recursive: true, force: true })
    return true
  }
}

module.exports = { Profiles, Settings, Backup, writeAtomic, ID_RE }
