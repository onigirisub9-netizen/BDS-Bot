'use strict'
// 🌐 playit.gg のトンネルで、家の外の友達からも Java 版サーバーに入れるようにする。
// しくみは PocketCube Server(MIT・しろのAIあそびば)の PlayitManager と同じ:
// - エージェント本体(playitd)は、Android では Termux User Repository の Android 向けビルドを /system/bin/linker64 で動かす。
//   PC では playit 公式の GitHub のリリース(SHA256 を確かめる)を使う
// - アカウントとの連携(claim)は、playit 公式の CLI と同じ手順: コードを作る → 本人がブラウザで承認 → 秘密鍵を受け取る
// - 公開アドレスは、エージェントの鍵で playit の API に聞いて画面に出す
// playit のアカウント作成・利用規約への同意・トンネルの作成は、本人がブラウザで行う(ここでは代わりにしない)
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const http = require('./http')
const termux = require('./termux')

const API = process.env.PLAYIT_API || 'https://api.playit.gg'
const RELEASES = process.env.PLAYIT_RELEASES || 'https://api.github.com/repos/playit-cloud/playit-agent/releases/latest'
const ESC = String.fromCharCode(27)
const ANSI = new RegExp(ESC + '\\[[0-9;?]*[A-Za-z]', 'g')
const CLAIM_MS = 10 * 60 * 1000
const POLL_MS = 30 * 1000
const MAX_BODY = 1 << 20
const KEY_RE = /^[0-9a-f]{16,256}$/i
const CLAIM_URL_RE = /^https:\/\/playit\.gg\/claim\/[0-9a-f]{10}$/

// PC で使う公式の配布物(GitHub のリリースの名前)
function desktopAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'linux') return { x64: 'playit-linux-amd64', arm64: 'playit-linux-aarch64', ia32: 'playit-linux-i686', arm: 'playit-linux-armv7' }[arch] || null
  if (platform === 'win32') return { x64: 'playitd-windows-x86_64-signed.exe', ia32: 'playitd-windows-x86-signed.exe', arm64: 'playitd-windows-x86_64-signed.exe' }[arch] || null
  return null
}

const PHASES = {
  not_installed: '未準備', installing: 'ダウンロード中', not_linked: 'アカウント未連携', linking: 'ブラウザでの承認待ち', ready: '連携済み(止まっています)', running: '外に公開中', stopping: '止めています'
}

const lstat = f => { try { return fs.lstatSync(f) } catch (_) { return null } }
// 自分だけが書く小さなファイル。置かれたリンクの先に書かないように、一時ファイルを O_EXCL で作ってから名前を変える
function writeOwn(file, text, mode = 0o600) {
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode)
  try { fs.writeSync(fd, text) } finally { fs.closeSync(fd) }
  try { fs.renameSync(tmp, file) } catch (e) { fs.rmSync(tmp, { force: true }); throw e }
}
// ポート番号: 数字か、数字だけの文字列のときだけ
function portOf(v) {
  if (typeof v === 'number' ? Number.isInteger(v) : typeof v === 'string' && /^\s*\d{1,5}\s*$/.test(v)) { const n = Number(v); if (n >= 1 && n <= 65535) return n }
  return null
}
// トンネルのローカルのポート。API の agent_config.fields に名前と値で入っていることがある
function localPortOf(t) {
  const n = portOf(t.local_port)
  if (n) return n
  const fields = t.agent_config && Array.isArray(t.agent_config.fields) ? t.agent_config.fields : []
  for (const o of fields) {
    if (!o || typeof o.name !== 'string') continue
    const name = o.name.toLowerCase()
    if (name.includes('port') && name.includes('local')) { const v = portOf(o.value); if (v) return v }
  }
  return null
}
// playit.gg の https のリンクだけ
function playitLink(v) {
  if (typeof v !== 'string' || v.length > 300) return null
  try { const u = new URL(v); return u.protocol === 'https:' && (u.hostname === 'playit.gg' || u.hostname.endsWith('.playit.gg')) && !u.username && !u.password ? u.href : null } catch (_) { return null }
}
const isTunnel = t => t && typeof t === 'object' && typeof t.address === 'string'

class Playit {
  // opts: { base, log, android, command(テスト用: [実行ファイル, ...先頭の引数]), isServerLive(), runningWorld() }
  constructor({ base, log = () => {}, android = false, command = null, isServerLive = () => false, runningWorld = () => null } = {}) {
    this.root = path.resolve(base)
    this.dir = path.join(this.root, 'playit')
    this.log = t => log('[playit] ' + t)
    this.android = android
    this.command = command
    this.isServerLive = isServerLive
    this.runningWorld = runningWorld
    this.installing = null // (ダウンロード中の Promise)
    this.lastError = null
    this.claim = null // { gen, code, cancelled, abort, done }
    this.claimGen = 0
    this.proc = null
    this.stopping = null // (止めている途中の Promise)
    this.wanted = false // (止めると言われるまでは、落ちても動かし直す)
    this.autoStarted = false
    this.restarts = []
    this.timers = new Set()
    this.pollGen = 0
    this.clearView()
  }
  clearView() { this.tunnels = []; this.pending = []; this.notices = []; this.addressError = null; this.account = null }

  // ---- 場所 ----
  get secretFile() { return path.join(this.dir, 'playit.toml') }
  get stateFile() { return path.join(this.dir, 'state.json') }
  get pidFile() { return path.join(this.dir, 'playitd.pid') }
  ensureDir() {
    fs.mkdirSync(this.root, { recursive: true })
    const st = lstat(this.dir)
    if (st && !st.isDirectory()) throw new Error('playit のフォルダがおかしいです(リンクかファイルになっています)')
    if (!st) fs.mkdirSync(this.dir, { mode: 0o700 })
    try { fs.chmodSync(this.dir, 0o700) } catch (_) {}
  }
  // f が playit のフォルダの中にあって、途中にリンクが無いこと(リンクの先の物を動かさない・書かない)
  noLinks(f) {
    const rel = path.relative(this.dir, f)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return false
    let cur = this.dir
    const st0 = lstat(cur)
    if (!st0 || !st0.isDirectory()) return false
    for (const part of rel.split(path.sep).filter(Boolean)) {
      cur = path.join(cur, part)
      const st = lstat(cur)
      if (!st || st.isSymbolicLink()) return false
    }
    return true
  }
  binary() {
    if (this.command) return this.command[0]
    const f = this.android ? path.join(this.dir, 'usr', 'bin', 'playitd') : path.join(this.dir, 'bin', 'playitd' + (process.platform === 'win32' ? '.exe' : ''))
    const st = lstat(f)
    return st && st.isFile() && st.size > 0 && this.noLinks(f) ? f : null
  }
  state() {
    try { if (!this.noLinks(this.stateFile)) return {}; const j = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {} } catch (_) { return {} }
  }
  saveState(patch) {
    this.ensureDir()
    const j = { ...this.state(), ...patch }
    writeOwn(this.stateFile, JSON.stringify(j))
    return j
  }
  // 「サーバーの起動と一緒に公開する」ワールド(ワールドごと。ほかのワールドを勝手に外に出さない)
  autoWorlds() { const a = this.state().autoWorlds; return Array.isArray(a) ? a.filter(x => typeof x === 'string').slice(0, 200) : [] }
  isAuto(id) { return typeof id === 'string' && this.autoWorlds().includes(id) }
  setAuto(id, on) {
    if (typeof id !== 'string' || !/^[a-z0-9]{6,24}$/.test(id)) throw new Error('ワールドがおかしいです')
    const s = new Set(this.autoWorlds())
    if (on === true) s.add(id); else s.delete(id)
    this.saveState({ autoWorlds: [...s] })
  }

  // 鍵(16進数)。ファイルは playitd が読む形(playit.toml の secret_key)
  secret() {
    try {
      if (!this.noLinks(this.secretFile)) return null
      const m = /^\s*secret_key\s*=\s*"([0-9a-fA-F]+)"\s*$/m.exec(fs.readFileSync(this.secretFile, 'utf8'))
      return m && KEY_RE.test(m[1]) ? m[1] : null
    } catch (_) { return null }
  }
  saveSecret(key) {
    if (typeof key !== 'string' || !KEY_RE.test(key.trim())) throw new Error('受け取った鍵の形が正しくありません')
    this.ensureDir()
    writeOwn(this.secretFile, 'secret_key = "' + key.trim() + '"\n')
  }

  phase() {
    if (this.installing) return 'installing'
    if (!this.binary()) return 'not_installed'
    if (this.claim) return 'linking'
    if (!this.secret()) return 'not_linked'
    if (this.stopping) return 'stopping'
    return this.proc ? 'running' : 'ready'
  }

  // ---- 1. エージェントのダウンロード ----
  install() {
    if (this.installing) return this.installing
    if (this.command) return Promise.resolve()
    if (this.proc || this.stopping || this.wanted) return Promise.reject(new Error('公開を止めてから準備し直してください'))
    if (this.claim) return Promise.reject(new Error('連携が終わってから準備し直してください'))
    this.lastError = null
    const run = (async () => {
      await null // (下で this.installing に入れてから動かす。すぐ失敗しても、印が残らないように)
      const cache = path.join(this.root, 'cache')
      try {
        this.ensureDir()
        fs.mkdirSync(cache, { recursive: true })
        if (this.android) await this.installAndroid(cache)
        else await this.installDesktop(cache)
        const ok = await this.selfTest()
        if (!ok) { this.lastError = '準備しましたが、動作の確認に失敗しました(ログを見てください)'; this.log(this.lastError) } else this.log('準備できました')
      } catch (e) {
        this.lastError = 'ダウンロードに失敗: ' + http.friendly(e)
        this.log(this.lastError)
      }
    })()
    this.installing = run.finally(() => { if (this.installing === p) this.installing = null })
    const p = this.installing
    return p
  }
  async installAndroid(cache) {
    if (process.arch !== 'arm64') throw new Error('playit の Android 向けビルドは arm64 だけです')
    const index = await http.retrying('playit の一覧の読み込み', () => termux.loadIndex(termux.TUR_INDEX, t => this.log(t)), { log: t => this.log(t) })
    const pkg = index.get('playit')
    if (!pkg) throw new Error('一覧に playit が見つかりません')
    this.log('playit ' + pkg.version + '(約' + Math.max(1, Math.round(pkg.size / 1e6)) + 'MB)をダウンロードします')
    const deb = path.join(cache, 'playit.deb')
    const staging = path.join(this.dir, 'usr.new')
    const usr = path.join(this.dir, 'usr')
    const old = path.join(this.dir, 'usr.old')
    try {
      await http.retrying('playit のダウンロード', () => termux.download(termux.TUR_BASE, pkg, deb), { log: t => this.log(t) })
      fs.rmSync(staging, { recursive: true, force: true })
      fs.mkdirSync(staging, { recursive: true })
      const ex = new termux.Extractor(staging, t => this.log(t))
      await ex.extract(deb)
      if (ex.sweepLinks) ex.sweepLinks()
      const st = lstat(path.join(staging, 'bin', 'playitd'))
      if (!st || !st.isFile() || !st.size) throw new Error('展開しましたが bin/playitd が見つかりません')
      // (前の物を退かしてから入れ替える。失敗したら戻す)
      fs.rmSync(old, { recursive: true, force: true })
      if (lstat(usr)) fs.renameSync(usr, old)
      try { fs.renameSync(staging, usr) } catch (e) { if (lstat(old)) fs.renameSync(old, usr); throw e }
      fs.rmSync(old, { recursive: true, force: true })
      this.saveState({ version: String(pkg.version).slice(0, 20) })
    } finally {
      fs.rmSync(deb, { force: true })
      fs.rmSync(staging, { recursive: true, force: true })
    }
  }
  async installDesktop(cache) {
    const name = desktopAsset()
    if (!name) throw new Error('この PC(' + process.platform + '/' + process.arch + ')向けの playit はありません。playit.gg の公式アプリを使ってください')
    const rel = await http.retrying('playit の配布情報の読み込み', () => http.getJson(RELEASES), { log: t => this.log(t) })
    const assets = rel && typeof rel === 'object' && Array.isArray(rel.assets) ? rel.assets : []
    const a = assets.find(x => x && x.name === name)
    const sha256 = a && typeof a.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(a.digest) ? a.digest.slice(7) : null
    const url = a && typeof a.browser_download_url === 'string' && /^https:\/\/github\.com\/playit-cloud\/playit-agent\/releases\/download\//.test(a.browser_download_url) ? a.browser_download_url : null
    const size = a && Number.isInteger(a.size) && a.size > 0 && a.size < 200e6 ? a.size : null
    if (!url || !sha256 || !size) throw new Error('playit の配布物(' + name + ')か、その SHA256 が見つかりません')
    const tag = typeof rel.tag_name === 'string' ? rel.tag_name.replace(/^v/, '').slice(0, 20) : '?'
    this.log('playit ' + tag + '(' + name + '・約' + Math.max(1, Math.round(size / 1e6)) + 'MB)をダウンロードします')
    const tmp = path.join(cache, 'playitd.download')
    try {
      await http.retrying('playit のダウンロード', () => http.download(url, tmp, { sha256, size }), { log: t => this.log(t) })
      fs.chmodSync(tmp, 0o755)
      const dest = path.join(this.dir, 'bin', 'playitd' + (process.platform === 'win32' ? '.exe' : ''))
      const bst = lstat(path.dirname(dest))
      if (bst && !bst.isDirectory()) throw new Error('playit の bin フォルダがおかしいです')
      if (!bst) fs.mkdirSync(path.dirname(dest), { mode: 0o700 })
      fs.renameSync(tmp, dest)
      this.saveState({ version: tag })
    } finally { fs.rmSync(tmp, { force: true }) }
  }

  // 実行の形 { cmd, args, env, cwd }
  spec(args) {
    const bin = this.binary()
    if (!bin) return null
    const env = { ...process.env, RUST_LOG: 'info', NO_COLOR: '1', TERM: 'dumb' }
    for (const k of ['NODE_OPTIONS', 'LD_PRELOAD', 'LD_LIBRARY_PATH']) delete env[k]
    for (const d of ['home', 'tmp']) { const f = path.join(this.dir, d); const st = lstat(f); if (!st) fs.mkdirSync(f, { mode: 0o700 }); else if (!st.isDirectory()) throw new Error('playit の ' + d + ' フォルダがおかしいです') }
    if (this.android) { env.HOME = path.join(this.dir, 'home'); env.TMPDIR = path.join(this.dir, 'tmp') }
    if (this.command) return { cmd: this.command[0], args: [...this.command.slice(1), ...args], env, cwd: this.dir }
    if (this.android) return { cmd: '/system/bin/linker64', args: [bin, ...args], env, cwd: this.dir }
    return { cmd: bin, args, env, cwd: this.dir }
  }

  // 一度だけ --help で動かして、起動できるか確かめる(20秒で切る。切っても終わらなければ、あきらめる)
  selfTest() {
    let s
    try { s = this.spec(['--help']) } catch (e) { this.log(e.message); return Promise.resolve(false) }
    if (!s) return Promise.resolve(false)
    return new Promise(resolve => {
      let done = false
      const finish = v => { if (!done) { done = true; clearTimeout(t1); clearTimeout(t2); resolve(v) } }
      let p
      try { p = spawn(s.cmd, s.args, { env: s.env, cwd: s.cwd, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { this.log('動作確認で起動できませんでした: ' + e.message); return finish(false) }
      let out = ''
      const add = d => { if (out.length < 4000) out += d }
      p.stdout.on('data', add); p.stderr.on('data', add)
      const t1 = setTimeout(() => { try { p.kill('SIGKILL') } catch (_) {} }, 20000)
      const t2 = setTimeout(() => { this.log('動作確認が終わりません'); finish(false) }, 25000)
      p.on('error', e => { this.log('動作確認で起動できませんでした: ' + e.message); finish(false) })
      p.on('close', code => { const ok = code === 0 && /secret/i.test(out); if (!ok) this.log('動作確認の終了コード: ' + code + ' ' + out.replace(ANSI, '').slice(0, 300)); finish(ok) })
    })
  }

  // ---- 2. playit の API ----
  // (答えの中身は、エラーのときもログに出さない。鍵が入っていることがある)
  async call(p, body, key, signal) {
    const headers = { 'Content-Type': 'application/json', 'User-Agent': http.USER_AGENT }
    if (key) headers.Authorization = 'Agent-Key ' + key
    const sig = !signal ? AbortSignal.timeout(30000) : AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal
    const res = await fetch(API + p, { method: 'POST', headers, body: JSON.stringify(body || {}), signal: sig })
    if (res.status === 429) { res.body?.cancel().catch(() => {}); throw new Error('混み合っています(HTTP 429)') }
    if (res.status >= 500) { res.body?.cancel().catch(() => {}); throw new Error('playit のサーバーのエラー(HTTP ' + res.status + ')') }
    const parts = []
    let n = 0
    if (res.body) for await (const c of res.body) { n += c.length; if (n > MAX_BODY) throw new Error('playit の答えが大きすぎます'); parts.push(Buffer.from(c)) }
    let j
    try { j = JSON.parse(Buffer.concat(parts).toString('utf8')) } catch (_) { throw new Error('playit の答えが読めません(HTTP ' + res.status + ')') }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('playit の答えの形がおかしいです(HTTP ' + res.status + ')')
    return j
  }

  // ---- 3. アカウントとの連携 ----
  claimUrl() { return this.claim ? 'https://playit.gg/claim/' + this.claim.code : null }

  // 連携を始める。本人が開くページの URL を返し、承認されるのを裏で待つ
  startClaim() {
    if (this.claim) return { url: this.claimUrl() }
    if (this.installing) throw new Error('ダウンロードが終わるまで待ってください')
    if (!this.binary()) throw new Error('先に playit を準備してください')
    if (this.proc || this.stopping || this.wanted) throw new Error('公開を止めてから連携してください')
    const c = { gen: ++this.claimGen, code: crypto.randomBytes(5).toString('hex'), cancelled: false, ctl: new AbortController() }
    this.claim = c
    c.done = this.waitClaim(c).catch(e => { if (!c.cancelled) this.log('連携中にエラー: ' + e.message) }).finally(() => { if (this.claim === c) this.claim = null })
    return { url: this.claimUrl() }
  }
  // 承認待ちをやめる。待っている途中の通信もやめて、終わるのを待つ
  async cancelClaim() {
    const c = this.claim
    if (!c) return
    c.cancelled = true
    c.ctl.abort()
    await c.done
  }
  live(c) { return this.claim === c && !c.cancelled }
  claimSleep(c, ms) {
    return new Promise(r => {
      const t = setTimeout(done, ms)
      function done() { clearTimeout(t); c.ctl.signal.removeEventListener('abort', done); r() }
      c.ctl.signal.addEventListener('abort', done)
    })
  }

  async waitClaim(c) {
    this.log('playit.gg のページで、ログインしてから承認してください(ページは画面のボタンから開けます)')
    const endAt = Date.now() + (this.claimMs || CLAIM_MS)
    const step = this.claimStepMs || 2000
    const version = 'playit ' + (this.state().version || '1.0.6')
    let last = ''
    const gone = () => { if (!this.live(c)) { this.log('連携をやめました'); return true } if (Date.now() > endAt) { this.log('時間切れです。もう一度「アカウントと連携」を押してください'); return true } return false }
    for (;;) {
      if (gone()) return
      let res
      try { res = await this.call('/claim/setup', { code: c.code, agent_type: 'assignable', version }, null, c.ctl.signal) } catch (e) { if (!this.live(c)) continue; this.log('通信エラー(やり直します): ' + e.message); await this.claimSleep(c, step * 1.5); continue }
      if (!this.live(c)) continue
      const data = typeof res.data === 'string' ? res.data.slice(0, 60) : ''
      if (res.status !== 'success') return this.log('連携できませんでした: ' + String(res.status).slice(0, 30) + ' ' + data)
      if (data !== last) {
        last = data
        if (data === 'UserRejected') return this.log('承認されませんでした')
        this.log({ WaitingForUserVisit: 'ページが開かれるのを待っています', WaitingForUser: 'ページで承認されるのを待っています', UserAccepted: '承認されました' }[data] || '状態: ' + data)
      }
      if (data === 'UserAccepted') break
      await this.claimSleep(c, step)
    }
    for (;;) {
      if (gone()) return
      let res
      try { res = await this.call('/claim/exchange', { code: c.code }, null, c.ctl.signal) } catch (e) { if (!this.live(c)) continue; this.log('通信エラー(やり直します): ' + e.message); await this.claimSleep(c, step * 1.5); continue }
      if (!this.live(c)) continue // (やめたあとに届いた鍵は保存しない)
      if (res.status === 'success' && res.data && typeof res.data === 'object' && typeof res.data.secret_key === 'string') {
        this.saveSecret(res.data.secret_key)
        this.clearView()
        this.saveState({ tunnels: [] })
        this.log('連携できました。次は playit.gg のページで「Minecraft Java」のトンネルを作ってください(ローカルのポートは 25565)')
        return
      }
      const why = typeof res.data === 'string' ? res.data.slice(0, 40) : ''
      if (['CodeNotFound', 'CodeExpired', 'UserRejected'].includes(why)) return this.log('連携できませんでした: ' + why)
      await this.claimSleep(c, step)
    }
  }

  // 今の連携の印(鍵そのものは出さない。古い画面から、新しい連携を消さないため)
  linkId() { const k = this.secret(); return k ? crypto.createHash('sha256').update(k).digest('hex').slice(0, 12) : null }

  // この端末の鍵を消す(playit.gg のページに残ったエージェントは、そちらで消す)
  async forget() {
    await this.cancelClaim()
    await this.stop()
    await this.killStale()
    this.ensureDir()
    if (lstat(this.secretFile) && !this.noLinks(this.secretFile)) throw new Error('鍵のファイルがおかしいです(リンクになっています)')
    fs.rmSync(this.secretFile, { force: true })
    this.clearView()
    this.saveState({ tunnels: [] })
    this.log('この端末に保存していた鍵を消しました。playit.gg のページに残ったエージェントは、そちらで削除できます')
  }

  // ---- 4. 起動・停止 ----
  // 動かす。auto のときは、サーバーが止まったら止める。答えはエラーの文(うまくいったら null)
  async start({ auto = false } = {}) {
    if (this.stopping) return 'いま止めています。少し待ってからもう一度'
    if (this.proc) { if (!auto) this.autoStarted = false; return null }
    if (this.installing) return 'ダウンロードが終わるまで待ってください'
    if (this.claim) return '連携が終わるまで待ってください'
    if (!this.binary()) return '先に playit を準備してください'
    if (!this.secret()) return '先にアカウントと連携してください'
    this.wanted = true
    this.autoStarted = auto
    this.autoWorld = auto ? this.runningWorld() : null
    if (!auto) this.restarts = []
    await this.killStale()
    if (!this.wanted || this.proc) return null
    this.clearView()
    const err = this.spawnOnce()
    if (err) { this.wanted = false; this.autoStarted = false; return err }
    this.startPolling()
    this.watchServer()
    return null
  }

  spawnOnce() {
    let p
    try {
      // (鍵はファイルで渡す。--secret で渡すと、ほかのプログラムから引数として見える)
      const args = ['--secret-path', this.secretFile]
      if (process.platform !== 'win32') { fs.rmSync(path.join(this.dir, 'playitd.sock'), { force: true }); args.push('--socket-path', 'playitd.sock') }
      const s = this.spec(args)
      if (!s) return '先に playit を準備してください'
      p = spawn(s.cmd, s.args, { env: s.env, cwd: s.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { this.log('エージェントを起動できませんでした: ' + e.message); return 'エージェントを起動できませんでした: ' + e.message }
    this.proc = p
    if (p.pid) { try { writeOwn(this.pidFile, String(p.pid)) } catch (_) {} }
    this.log('エージェントを起動しました')
    const key = this.secret()
    const mask = key ? new RegExp(key, 'gi') : null
    const reader = stream => {
      let buf = ''
      stream.setEncoding('utf8')
      stream.on('data', d => {
        buf += d
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          let line = buf.slice(0, i).replace(ANSI, '').replace(/\r$/, '')
          buf = buf.slice(i + 1)
          if (mask) line = line.replace(mask, '****') // (鍵がログに出ることはない想定だが、念のため伏せる)
          if (line.trim()) this.log(line.slice(0, 1000))
        }
        if (buf.length > 16384) buf = '' // (改行の無い長すぎる行は捨てる。途中で切って鍵の一部を出さない)
      })
    }
    reader(p.stdout); reader(p.stderr)
    let ended = false
    const end = why => {
      if (ended) return
      ended = true
      if (this.proc !== p) return
      this.proc = null
      try { fs.rmSync(this.pidFile, { force: true }) } catch (_) {}
      this.log('エージェントが止まりました(' + why + ')')
      if (!this.wanted) return
      this.pollGen++ // (落ちる前に聞いたアドレスの答えは、動かし直したあとに使わない)
      if (this.autoGone()) { this.wanted = false; this.stopTimers(); return }
      const now = Date.now()
      this.restarts = this.restarts.filter(t => now - t < 10 * 60 * 1000)
      if (this.restarts.length >= 5) { this.log('何度も止まるので、動かし直すのをやめました'); this.wanted = false; this.stopTimers(); return }
      this.restarts.push(now)
      this.log(Math.round((this.restartMs || 15000) / 1000) + '秒後に動かし直します')
      this.sleep(this.restartMs || 15000).then(() => {
        if (!this.wanted || this.proc || this.stopping) return
        if (this.autoGone()) { this.wanted = false; this.stopTimers(); return }
        if (this.spawnOnce()) { this.wanted = false; this.stopTimers(); return }
        this.startPolling()
      })
    }
    p.on('error', e => { this.log('エージェントのエラー: ' + e.message); if (!p.pid) end('起動できません') })
    p.on('close', (code, sig) => end(sig || '終了コード ' + code))
    return null
  }

  sleep(ms) { return new Promise(r => { const t = setTimeout(() => { this.timers.delete(t); r() }, ms); this.timers.add(t) }) }

  // 前に自分が動かしたまま残っている playitd を止める(/proc で、同じプログラム・同じ鍵ファイルのものだけ。止まるのを5秒まで待つ)
  async killStale() {
    let pid
    try { if (!this.noLinks(this.pidFile)) return; pid = Number(fs.readFileSync(this.pidFile, 'utf8')) } catch (_) { return }
    try { fs.rmSync(this.pidFile, { force: true }) } catch (_) {}
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || (this.proc && this.proc.pid === pid)) return
    const cmdline = () => { try { return fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split(String.fromCharCode(0)) } catch (_) { return null } }
    const cmd = cmdline()
    const bin = this.binary()
    if (!cmd || !bin || !cmd.includes(bin) || !cmd.includes(this.secretFile)) return
    try { process.kill(pid, 'SIGTERM') } catch (_) { return }
    this.log('前に動かしたままのエージェント(pid ' + pid + ')を止めます')
    for (let i = 0; i < 50 && cmdline(); i++) await new Promise(r => setTimeout(r, 100))
    if (cmdline()) { try { process.kill(pid, 'SIGKILL') } catch (_) {} }
  }

  stopTimers() {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    if (this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null }
  }

  // 止める。止まるのを待つ(10秒で切る。切っても終わらなければ、さらに3秒であきらめる)
  stop() {
    this.wanted = false
    this.autoStarted = false
    this.stopTimers()
    this.pollGen++
    this.clearView()
    if (this.stopping) return this.stopping
    const p = this.proc
    if (!p) return Promise.resolve()
    const release = () => { if (this.proc === p) { this.proc = null; try { fs.rmSync(this.pidFile, { force: true }) } catch (_) {} } }
    if (p.exitCode !== null || p.signalCode !== null) { release(); return Promise.resolve() }
    const s = new Promise(resolve => {
      let done = false
      const finish = () => { if (done) return; done = true; clearTimeout(t1); clearTimeout(t2); release(); resolve() }
      const t1 = setTimeout(() => { try { p.kill('SIGKILL') } catch (_) {} }, this.killMs || 10000)
      const t2 = setTimeout(finish, (this.killMs || 10000) + 3000)
      p.once('close', finish)
      try { p.kill('SIGTERM') } catch (_) { setImmediate(finish) }
    })
    this.stopping = s.finally(() => { if (this.stopping === stopping) this.stopping = null })
    const stopping = this.stopping
    return stopping
  }

  // 一緒に公開したワールドが止まった・別のワールドに変わった(自動の起動し直しの間はまだ動いているとみる)
  autoGone() {
    if (!this.autoStarted) return false
    if (!this.isServerLive()) return true
    const w = this.runningWorld()
    return w !== null && this.autoWorld !== null && w !== this.autoWorld
  }

  // サーバーと一緒に動かしたときは、サーバーが止まったら止める(落ちて動かし直しを待っている間も)
  watchServer() {
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = setInterval(() => {
      if (this.wanted && this.autoGone()) { this.log('一緒に公開したワールドが止まったので、公開もやめます'); this.stop() }
    }, this.watchMs || 5000)
  }

  // ---- 5. 公開アドレス ----
  startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer)
    const gen = ++this.pollGen
    const once = () => { const proc = this.proc; return this.fetchAddresses(gen).catch(e => { if (gen === this.pollGen && this.proc === proc) this.addressError = 'アドレスを取得できませんでした(' + e.message + ')' }) }
    this.sleep(this.firstPollMs || 3000).then(() => { if (this.proc && gen === this.pollGen) once() })
    this.pollTimer = setInterval(() => { if (this.proc && gen === this.pollGen) once() }, this.pollMs || POLL_MS)
  }

  async fetchAddresses(gen = this.pollGen) {
    const key = this.secret()
    const proc = this.proc
    if (!key || !proc) return
    const res = await this.call('/v1/agents/rundata', {}, key)
    // (止めた・落ちた・連携を外した・鍵が変わったあとに届いた答えは使わない)
    if (gen !== this.pollGen || this.proc !== proc || this.secret() !== key) return
    const d = res.data
    if (res.status !== 'success' || !d || typeof d !== 'object' || Array.isArray(d) || !Array.isArray(d.tunnels)) { this.addressError = 'アドレスを取得できませんでした(' + String(res.status).slice(0, 30) + ')'; return }
    const str = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : ''
    const found = []
    for (const t of d.tunnels.slice(0, 50)) {
      if (!t || typeof t !== 'object' || typeof t.display_address !== 'string') continue
      found.push({ address: str(t.display_address), name: str(t.name, 80), kind: str(t.tunnel_type_display, 80), proto: str(t.port_type, 10).toLowerCase(), localPort: localPortOf(t), disabled: t.disabled_reason ? String(t.disabled_reason).slice(0, 200) : null })
    }
    this.tunnels = found
    this.pending = (Array.isArray(d.pending) ? d.pending.slice(0, 20) : []).filter(t => t && typeof t === 'object').map(t => ({ name: str(t.name, 80), kind: str(t.tunnel_type_display, 80), msg: str(t.status_msg) }))
    this.notices = (Array.isArray(d.notices) ? d.notices.slice(0, 10) : []).filter(n => n && typeof n === 'object').map(n => ({ priority: str(n.priority, 20), message: str(n.message, 300), link: playitLink(n.resolve_link) }))
    this.account = d.permissions && typeof d.permissions === 'object' ? str(d.permissions.account_status, 30) : null
    this.addressError = null
    const saved = JSON.stringify(this.savedTunnels())
    if (JSON.stringify(found) !== saved) {
      if (found.length) for (const t of found) this.log('外から接続: ' + t.address + ' [' + t.kind + (t.proto ? ' / ' + t.proto.toUpperCase() : '') + ']' + (t.disabled ? '(無効: ' + t.disabled + ')' : ''))
      else this.log('トンネルがまだありません。playit.gg のページで「Add Tunnel」→「Minecraft Java」を選び、ローカルのポートを 25565 にして作ってください')
      this.saveState({ tunnels: found })
    }
  }
  savedTunnels() { const a = this.state().tunnels; return Array.isArray(a) ? a.filter(isTunnel).slice(0, 50) : [] }

  // Java 版のアドレス: TCP のトンネルで、ローカルが 25565 のもの → 種類が Java のもの → ポートの分からない TCP
  javaAddress(list = this.tunnels) {
    const ok = list.filter(t => isTunnel(t) && !t.disabled && t.address && (t.proto === 'tcp' || t.proto === 'both' || !t.proto))
    const t = ok.find(t => t.localPort === 25565) || ok.find(t => /java/i.test(t.kind || '')) || ok.find(t => t.localPort == null && !/bedrock/i.test(t.kind || ''))
    return t ? t.address : null
  }

  status() {
    const phase = this.phase()
    const url = this.claimUrl()
    return {
      phase, phaseLabel: PHASES[phase], android: this.android, link: this.linkId(), version: this.state().version || null, error: this.lastError,
      autoWorlds: this.autoWorlds(), claimUrl: url && CLAIM_URL_RE.test(url) ? url : null,
      running: !!this.proc && !this.stopping, autoStarted: this.autoStarted, world: this.proc ? this.runningWorld() : null,
      tunnels: this.proc ? this.tunnels : [], pending: this.proc ? this.pending : [], notices: this.proc ? this.notices : [],
      account: this.proc ? this.account : null, address: this.proc ? this.javaAddress() : null, lastAddress: this.javaAddress(this.savedTunnels()), addressError: this.proc ? this.addressError : null
    }
  }
}

module.exports = { Playit, desktopAsset, localPortOf, playitLink, PHASES, CLAIM_URL_RE }
