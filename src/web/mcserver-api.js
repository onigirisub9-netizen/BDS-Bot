// ============================================================
// 管理画面から「自作サーバー」(mcserver/)を動かす
//   GET  /api/mcserver          設定・動いているか・入っている人・ログの最後・この端末の IP
//   POST /api/mcserver/start    起動(別の node で動かす。iPad などでは同じ node のスレッド)
//   POST /api/mcserver/stop     止める(保存してから)
//   POST /api/mcserver/config   設定を保存(動いている間は、次に起動したときから)
//   POST /api/mcserver/cmd      サーバーの画面にコマンドを打つ(gamemode・give・tp など。OP と同じ)
// ============================================================

const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')

const DATA = path.join(require('../paths').DATA_ROOT, 'mcserver-data')
const CONFIG = path.join(DATA, 'mcserver.json')
const STATUS = path.join(DATA, 'status.json')
const LOG = path.join(DATA, 'server.log')
const SCRIPT = path.join(require('../paths').ROOT, 'mcserver', 'index.js')
const USE_WORKERS = process.env.BOT_WORKERS === '1'

let proc = null // { child, alive, started, wanted, write }

function defaults() { return require('../../mcserver/src/config').DEFAULTS }

// ワールドの名前: worlds/ の中の1つのフォルダだけ(.. や . で始まる名前・/ は使わせない)
const WORLD_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,31}$/

// (一時ファイルの名前は書くたびに変える。サーバーの /op と管理画面の保存が同時でも、互いの一時ファイルを壊さない)
function writeAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp'
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

// 設定を読む。ファイルがあるのに読めない(壊れている)ときは投げる
// (黙って既定に戻して保存すると、許可リストや「Xbox だけ」が外れてしまう)
function readConfig() {
  if (!fs.existsSync(CONFIG)) return { ...defaults() }
  const saved = JSON.parse(fs.readFileSync(CONFIG, 'utf8'))
  const bad = require('../../mcserver/src/config').checkConfig(saved)
  if (bad) throw new Error(bad)
  return { ...defaults(), ...saved }
}
function readConfigSafe() {
  try { return { config: readConfig() } } catch (e) { return { config: { ...defaults() }, error: '設定ファイル(mcserver.json)が壊れています: ' + e.message } }
}

// 画面から来た設定を確かめる。型が違う値は使わず、今の値のままにする。
// 使えない値(ワールドの名前など)は errors に入れる(呼ぶ側が 400 を返して、何も保存しない)
function cleanConfig(body) {
  const d = defaults()
  const out = readConfig()
  const errors = []
  const str = (v, max = 64) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null)?.replace(/[\x00-\x1f]/g, '').trim().slice(0, max)
  // 数: 数か、数だけの文字。空・null・true などは「変えない」
  const int = (v, lo, hi) => {
    if (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)) v = Number(v)
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
    return Math.min(hi, Math.max(lo, Math.floor(v)))
  }
  // (名前の一覧: 文字の一覧か、カンマで区切った文字。文字でない物がまざっていたら使わない = 今の一覧のまま)
  const names = v => {
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,、\n]/) : null
    if (!list || list.some(s => typeof s !== 'string')) return undefined
    return list.map(s => str(s, 32)).filter(Boolean).slice(0, 100)
  }
  const set = (key, value) => { if (value !== undefined && value !== null) out[key] = value }
  if ('name' in body) set('name', str(body.name) || undefined)
  if ('world' in body) {
    const w = str(body.world, 32)
    if (w && WORLD_RE.test(w)) out.world = w
    else errors.push('ワールドの名前は、英数字・_・-・. だけ(. で始めない・32文字まで)にしてください')
  }
  if ('port' in body) set('port', int(body.port, 1024, 65535))
  if ('javaPort' in body) set('javaPort', int(body.javaPort, 1024, 65535))
  if ('maxPlayers' in body) set('maxPlayers', int(body.maxPlayers, 1, 100))
  if ('viewDistance' in body) set('viewDistance', int(body.viewDistance, 2, 16))
  if ('gamemode' in body && ['survival', 'creative', 'adventure'].includes(body.gamemode)) out.gamemode = body.gamemode
  if ('kind' in body && ['mcserver', 'nukkit', 'nukkit-mot', 'pmmp'].includes(body.kind)) out.kind = body.kind
  if ('difficulty' in body && ['peaceful', 'easy', 'normal', 'hard'].includes(body.difficulty)) out.difficulty = body.difficulty
  if ('version' in body && /^(auto|1\.26\.(60|70))$/.test(String(body.version))) out.version = body.version
  if ('worldType' in body && ['normal', 'flat'].includes(body.worldType)) out.worldType = body.worldType
  if ('seed' in body) {
    if (body.seed === '' || body.seed === null) out.seed = null
    else set('seed', int(body.seed, -2147483648, 2147483647))
  }
  // (「はい・いいえ」は true / false だけ受け付ける。"false" のような文字は使わない)
  for (const k of ['lan', 'raknet', 'java', 'javaOnlineMode', 'plugins', 'onlineMode', 'offlineOps', 'pvp', 'keepInventory', 'daylightCycle', 'mobs']) if (typeof body[k] === 'boolean') out[k] = body[k]
  if ('ops' in body) set('ops', names(body.ops))
  if ('whitelist' in body) set('whitelist', names(body.whitelist))
  if (!out.lan && !out.raknet && !out.java) out.raknet = true // (全部切ると誰も入れない)
  if (out.java && out.javaPort === out.port) errors.push('Java のポートと統合版のポートは別の番号にしてください')
  void d
  return Object.defineProperty(out, 'errors', { value: errors, enumerable: false })
}

function running() { return !!(proc && proc.alive) }
function stopping() { return !!(proc && proc.alive && !proc.wanted) }

function status() {
  let live = null
  if (running() && proc.kind && proc.kind !== 'mcserver') live = logStatus()
  else if (running()) {
    try {
      const s = JSON.parse(fs.readFileSync(STATUS, 'utf8'))
      // (前の起動の残りを今の状態と思わない: 今回の起動の印と合うものだけ)
      if (Date.now() - s.at < 10000 && s.run === proc.run) live = s
    } catch (_) {}
  }
  return {
    running: running(),
    stopping: stopping(),
    ready: !!live,
    started: proc?.started || null,
    status: live,
    ...(({ config, error }) => ({ config, configError: error || null }))(readConfigSafe()),
    addresses: lanAddresses(),
    log: tail(LOG, 120),
    worlds: listWorlds(),
    pluginDir: path.join(DATA, 'plugins'),
    pluginFiles: listPlugins(),
    addonDir: path.join(DATA, 'addons'),
    addonFiles: listAddons()
  }
}

function listPlugins() {
  try { return fs.readdirSync(path.join(DATA, 'plugins')).filter(n => /\.c?js$/.test(n) || fs.existsSync(path.join(DATA, 'plugins', n, 'index.js'))) } catch (_) { return [] }
}

// Java・PHP のサーバーの状態(今回の起動のログから読む)
function logStatus() {
  let text = ''
  try {
    const fd = fs.openSync(LOG, 'r')
    const size = fs.fstatSync(fd).size
    const from = Math.max(proc.logStart, size - 512 * 1024)
    const buf = Buffer.alloc(size - from)
    fs.readSync(fd, buf, 0, buf.length, from)
    fs.closeSync(fd)
    text = buf.toString('utf8')
  } catch (_) { return null }
  if (!/サーバーを起動しました/.test(text)) return null
  const c = readConfig()
  const online = new Map()
  for (const line of text.split('\n')) {
    let m = /💬 (.+?) がゲームに参加しました/.exec(line)
    if (m) online.set(m[1].toLowerCase(), m[1])
    m = /💬 (.+?) がゲームを抜けました/.exec(line)
    if (m) online.delete(m[1].toLowerCase())
  }
  return { run: proc.run, kind: proc.kind, name: c.name, world: c.world, port: c.port, raknet: true, lan: false, java: false, motd: c.name, seed: (/シード (-?\d+)/.exec(text) || [])[1] || '?', time: '-', plugins: [], players: [...online.values()].map(name => ({ name, gamemode: '', pos: { x: '-', y: '-', z: '-' }, health: '-', via: proc.kind, op: c.ops.some(o => o.toLowerCase() === name.toLowerCase()) })) }
}

function listWorlds() {
  const kind = (() => { try { return readConfig().kind || 'mcserver' } catch (_) { return 'mcserver' } })()
  const dir = kind === 'mcserver' ? path.join(DATA, 'worlds') : path.join(DATA, kind, 'worlds')
  try { return fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'level.json'))) } catch (_) { return [] }
}

function lanAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address)
  }
  return out
}

function tail(file, lines) {
  try {
    const fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, 64 * 1024)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, size - len)
    fs.closeSync(fd)
    return buf.toString('utf8').split('\n').slice(-lines).join('\n')
  } catch (_) { return '' }
}

// ---- 自作 Nukkit・Nukkit-MOT(Java)・自作 PMMP(PHP)を動かす ----
const ROOT = require('../paths').ROOT
const { spawnSync } = require('child_process')
function has(cmd) { try { return spawnSync(cmd, [cmd === 'java' ? '-version' : '-v'], { stdio: 'ignore' }).status === 0 } catch (_) { return false } }

// 設定 -> server.properties・ops.txt・white-list.txt(Nukkit・PMMP と同じ形)
function writeProperties(dir, c) {
  fs.mkdirSync(dir, { recursive: true })
  const props = {
    motd: c.name, 'server-port': c.port, 'level-name': c.world, 'level-seed': c.seed ?? '', 'level-type': c.worldType, gamemode: c.gamemode, difficulty: c.difficulty,
    'max-players': c.maxPlayers, 'view-distance': c.viewDistance, 'white-list': c.whitelist.length > 0, pvp: c.pvp !== false, 'keep-inventory': !!c.keepInventory, 'do-daylight-cycle': c.daylightCycle !== false
  }
  writeAtomic(path.join(dir, 'server.properties'), '# 管理画面の「自作サーバー」の設定から作りました(ここを直しても、管理画面で保存すると上書きされます)\n' + Object.entries(props).map(([k, v]) => k + '=' + String(v).replace(/[\r\n]/g, ' ')).join('\n') + '\n')
  writeAtomic(path.join(dir, 'ops.txt'), c.ops.join('\n') + '\n')
  writeAtomic(path.join(dir, 'white-list.txt'), c.whitelist.join('\n') + '\n')
}

// APK の中: 部品は lib の下(libphp.so など)。Java は Android にある app_process で動かす
const APP_LIB = process.env.BOT_APP === '1' && process.env.RAKNET_NATIVE_PATH ? path.dirname(process.env.RAKNET_NATIVE_PATH) : null
// Windows 版・Linux 版: 同梱の Java・PHP(BDS-Bot/runtime/java・BDS-Bot/runtime/php)
const RUNTIME = path.join(ROOT, '..', 'runtime')
const EXE = process.platform === 'win32' ? '.exe' : ''
function bundled(...p) { const f = path.join(RUNTIME, ...p); return fs.existsSync(f) ? f : null }

// その種類のサーバーを動かす命令。動かせなければ { error }
function commandFor(c) {
  const dir = path.join(DATA, c.kind)
  if (c.kind === 'pmmp') {
    const start = path.join(ROOT, 'servers', 'pmmp', 'start.php')
    if (APP_LIB && fs.existsSync(path.join(APP_LIB, 'libphp.so'))) return { dir, cmd: path.join(APP_LIB, 'libphp.so'), args: ['-n', '-d', 'memory_limit=1G', start, dir], env: { LD_LIBRARY_PATH: APP_LIB } }
    const php = bundled('php', 'php' + EXE)
    if (php) {
      const ext = path.join(path.dirname(php), 'ext')
      const exts = fs.existsSync(ext) ? ['-d', 'extension_dir=' + ext, '-d', 'extension=sockets', '-d', 'extension=openssl'] : []
      return { dir, cmd: php, args: ['-n', ...exts, '-d', 'memory_limit=1G', start, dir] }
    }
    if (!has('php')) return { error: 'PHP が入っていません(Termux なら pkg install php、Ubuntu なら apt install php-cli)' }
    return { dir, cmd: 'php', args: [start, dir] }
  }
  const main = c.kind === 'nukkit-mot' ? 'jp.bdsbot.nukkit.MotMain' : 'jp.bdsbot.nukkit.Main'
  if (APP_LIB) {
    // Android: dex にした jar を app_process で動かす(Android の中の Java)。書き込める dex は読まないことがあるので読み取り専用にする
    const jar = path.join(ROOT, 'servers', 'nukkit', 'build', 'bds-nukkit-android.jar')
    if (!fs.existsSync(jar)) return { error: 'この APK には自作 Nukkit が入っていません' }
    try { fs.chmodSync(jar, 0o444) } catch (_) {}
    return { dir, cmd: '/system/bin/app_process', args: ['/system/bin', main, dir], env: { CLASSPATH: jar } }
  }
  const java = bundled('java', 'bin', 'java' + EXE)
  if (!java && !has('java')) return { error: 'Java(17 以上)が入っていません(Termux なら pkg install openjdk-21、Ubuntu なら apt install openjdk-21-jre-headless)' }
  const jar = path.join(ROOT, 'servers', 'nukkit', 'build', c.kind === 'nukkit-mot' ? 'bds-nukkit-mot.jar' : 'bds-nukkit.jar')
  if (!fs.existsSync(jar)) {
    // (まだ作っていなければ作る。javac が要る)
    const r = spawnSync('bash', [path.join(ROOT, 'servers', 'nukkit', 'build.sh')], { encoding: 'utf8' })
    if (!fs.existsSync(jar)) return { error: '自作 Nukkit を作れませんでした(javac が要ります): ' + String(r.stdout || r.stderr || '').slice(-300) }
  }
  return { dir, cmd: java || 'java', args: ['-Dstdout.encoding=UTF-8', '-jar', jar, dir] }
}

function start() {
  if (stopping()) return 'stopping'
  if (running()) return null
  fs.mkdirSync(DATA, { recursive: true })
  const { error } = readConfigSafe()
  if (error) return error
  if (!fs.existsSync(CONFIG)) writeAtomic(CONFIG, JSON.stringify(readConfig(), null, 2))
  // ログは大きくなりすぎたら後ろだけ残す
  try { if (fs.statSync(LOG).size > 2e6) fs.writeFileSync(LOG, tail(LOG, 2000)) } catch (_) {}
  fs.appendFileSync(LOG, '\n===== ▶ ' + new Date().toLocaleString() + ' 起動 =====\n')
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const env = { ...process.env, MCSERVER_DATA: DATA, MCSERVER_STDIN: '1', MCSERVER_RUN: run }
  const config = readConfig()
  const entry = { alive: true, started: Date.now(), wanted: true, run, kind: config.kind || 'mcserver', logStart: fs.existsSync(LOG) ? fs.statSync(LOG).size : 0 }
  if (entry.kind !== 'mcserver') {
    if (USE_WORKERS) return 'この端末(iPad など)では Java・PHP のサーバーは動かせません'
    const c = commandFor(config)
    if (c.error) { fs.appendFileSync(LOG, '❌ ' + c.error + '\n'); return c.error }
    writeProperties(c.dir, config)
    const out = fs.openSync(LOG, 'a')
    const child = spawn(c.cmd, c.args, { cwd: c.dir, env: { ...process.env, LANG: 'C.UTF-8', ...(c.env || {}) }, stdio: ['pipe', out, out] })
    fs.closeSync(out)
    entry.child = child
    entry.write = line => { try { return child.stdin.write(line + '\n'), true } catch (_) { return false } }
    entry.kill = () => child.kill('SIGKILL')
    child.stdin.on('error', () => {})
    child.on('error', e => { entry.alive = false; fs.appendFileSync(LOG, '❌ 起動できない: ' + e.message + '\n') })
    child.on('exit', code => { entry.alive = false; if (code && entry.wanted) fs.appendFileSync(LOG, '⚠️ サーバーが止まりました(終了コード ' + code + ')\n') })
    proc = entry
    return null
  }
  if (USE_WORKERS) {
    const { Worker } = require('worker_threads')
    const log = fs.createWriteStream(LOG, { flags: 'a' })
    log.on('error', () => {})
    const w = new Worker(SCRIPT, { env, stdout: true, stderr: true, stdin: true, argv: [] })
    // (片方が先に終わってログを閉じると、もう片方の書き込みで落ちる。閉じるのは終わったときだけ)
    w.stdout.pipe(log, { end: false })
    w.stderr.pipe(log, { end: false })
    entry.child = w
    // (止まりかけのスレッドに書いて、管理画面ごと落ちないように)
    w.stdin.on('error', () => {})
    entry.write = line => { try { return w.stdin.write(line + '\n'), true } catch (_) { return false } }
    entry.kill = () => w.terminate()
    w.on('exit', () => { entry.alive = false; log.end() })
    w.on('error', e => { entry.alive = false; fs.appendFileSync(LOG, '❌ ' + e.message + '\n') })
  } else {
    const out = fs.openSync(LOG, 'a')
    const child = spawn(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', SCRIPT], { cwd: DATA, env, stdio: ['pipe', out, out] }) // (アドオンのスクリプトを本物の ES モジュールで動かす)
    fs.closeSync(out)
    entry.child = child
    entry.write = line => { try { return child.stdin.write(line + '\n'), true } catch (_) { return false } }
    entry.kill = () => child.kill('SIGKILL') // (保存して止まるのを待っても止まらなかったとき)
    child.stdin.on('error', () => {})
    child.on('error', e => { entry.alive = false; fs.appendFileSync(LOG, '❌ 起動できない: ' + e.message + '\n') })
    child.on('exit', code => {
      entry.alive = false
      if (code && entry.wanted) fs.appendFileSync(LOG, '⚠️ サーバーが止まりました(終了コード ' + code + ')\n')
    })
  }
  proc = entry
  return null
}

function stop() {
  if (!running()) return
  const p = proc
  p.wanted = false
  p.write('stop')
  // (保存して止まるのを待つ。15秒たっても止まらなければ切る)
  setTimeout(() => { if (p.alive) { try { p.kill() } catch (_) {} } }, 15000)
}

// addons フォルダの中身(アドオン・mod)
function listAddons() {
  try { return fs.readdirSync(path.join(DATA, 'addons')).filter(f => !f.startsWith('.') && f !== 'README.txt') } catch (_) { return [] }
}

// 送られたファイルを保存する(管理画面から入れる。アプリの中のフォルダは、ファイルアプリから見えないため)
//   .mcpack / .mcaddon / .zip / .jar -> addons/、.js -> plugins/
const UPLOAD_MAX = 300 * 1024 * 1024
function uploadTarget(name) {
  const base = path.basename(String(name || '')).replace(/[^\w.\- \p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu, '_').slice(0, 120)
  if (!base || base.startsWith('.')) return null
  if (/\.(mcpack|mcaddon|zip|jar)$/i.test(base)) return path.join(DATA, 'addons', base)
  if (/\.c?js$/i.test(base)) return path.join(DATA, 'plugins', base)
  return null
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []
    let size = 0
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('大きすぎます(300MB まで)')); req.destroy(); return } parts.push(c) })
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

async function handle(req, res, url, send, readBody) {
  if (req.method === 'GET' && url.pathname === '/api/mcserver') return send(res, 200, status())
  if (req.method !== 'POST') return send(res, 405, { error: 'method' })
  if (url.pathname === '/api/mcserver/start') {
    const error = start()
    return send(res, error ? 400 : 200, error ? { error } : { ok: true })
  }
  if (url.pathname === '/api/mcserver/stop') { stop(); return send(res, 200, { ok: true }) }
  if (url.pathname === '/api/mcserver/config') {
    const body = await readBody(req)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'bad body' })
    let config
    try { config = cleanConfig(body) } catch (e) { return send(res, 500, { error: '設定ファイル(mcserver.json)が壊れているので保存しません: ' + e.message }) }
    if (config.errors.length) return send(res, 400, { error: config.errors.join(' / ') })
    fs.mkdirSync(DATA, { recursive: true })
    writeAtomic(CONFIG, JSON.stringify(config, null, 2))
    return send(res, 200, { ok: true, config, restart: running() })
  }
  if (url.pathname === '/api/mcserver/upload') {
    const target = uploadTarget(url.searchParams.get('name'))
    if (!target) return send(res, 400, { error: '入れられるのは .mcpack .mcaddon .zip .jar(アドオン・mod)と .js(プラグイン)です' })
    let buf
    try { buf = await readRaw(req, UPLOAD_MAX) } catch (e) { return send(res, 400, { error: e.message }) }
    if (!buf.length) return send(res, 400, { error: '空のファイルです' })
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target + '.part', buf)
    fs.renameSync(target + '.part', target)
    return send(res, 200, { ok: true, saved: path.basename(target), kind: target.includes(path.sep + 'plugins' + path.sep) ? 'plugin' : 'addon', restart: running() })
  }
  if (url.pathname === '/api/mcserver/remove') {
    const body = await readBody(req)
    const target = uploadTarget(body?.name)
    if (!target || !fs.existsSync(target)) return send(res, 404, { error: 'ありません' })
    fs.rmSync(target, { force: true })
    return send(res, 200, { ok: true, restart: running() })
  }
  if (url.pathname === '/api/mcserver/cmd') {
    const body = await readBody(req)
    const line = (typeof body?.line === 'string' ? body.line : '').replace(/[\r\n]/g, ' ').trim().slice(0, 300)
    if (!line) return send(res, 400, { error: 'empty' })
    if (!running() || stopping()) return send(res, 400, { error: 'not running' })
    if (!proc.write(line)) return send(res, 500, { error: 'write failed' })
    return send(res, 200, { ok: true })
  }
  return send(res, 404, { error: 'not found' })
}

module.exports = { handle, status, start, stop, cleanConfig }
