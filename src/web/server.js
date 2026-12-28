// ============================================================
// ブラウザから bot を管理する画面(node web.js → http://127.0.0.1:8080)
//
//  - LAN に出ているワールド(スマホなどで「LAN プレイヤーに表示」にしたワールド)を探して表示
//  - bot を追加・起動・停止。行き先は「LAN のワールド(Microsoft アカウント)」か「BDS サーバー」
//  - 初めての bot は、Microsoft ログインのコードを画面に出す(microsoft.com/link で入力)
//  - bot ごとの今の作業・体力・ゲーム内の名前・最新のログ
//
// 追加の部品は使わない(Node の http だけ)。既定ではこのスマホからだけ開ける(WEB_HOST で変更)
// ============================================================

const http = require('http')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const { discoverNethernet } = require('../core/bedrock-client')
const { SERVERS } = require('../core/servers')
const { L, setLang, translateTask } = require('../i18n/lang')

const WEB_HOST = process.env.WEB_HOST || '127.0.0.1'
const WEB_PORT = Number(process.env.WEB_PORT || 8080)
const DIR = require('../paths').DATA_ROOT
const BOTS_FILE = path.join(DIR, 'bots.json') // 画面で追加した bot と行き先
// bot 名の検査は src/web/bot-name.js に 1 か所だけ(URL から来る名前は必ずここを通す)
const { NAME_RE, botNameFromSegment, insideDir } = require('./bot-name')

// ---------- 設定(bot.conf: KEY=value または KEY="value") ----------
function readConf() {
  const conf = {}
  try {
    for (const line of fs.readFileSync(path.join(DIR, 'bot.conf'), 'utf8').split('\n')) {
      const m = /^\s*([A-Z_]+)=(?:"([^"]*)"|'([^']*)'|(.*))\s*$/.exec(line)
      if (m) conf[m[1]] = m[2] ?? m[3] ?? (m[4] || '').trim()
    }
  } catch (_) {}
  return conf
}

// いつもの7人(BDS サーバーの仲間)。bots.json がまだなければ、この7人で始める
const REGULARS = ['Mikan', 'Yuzu', 'Momo', 'Sakura', 'Kaede', 'Hinata', 'Sora']
function loadBots() {
  try { return JSON.parse(fs.readFileSync(BOTS_FILE, 'utf8')) } catch (_) {
    // (BDS がない所(Windows の exe など)では、BDS 用の7人は出さない。空から始めて、画面のはじめかたを見せる)
    return fs.existsSync(path.join(BDS_DIR, 'start.sh')) ? REGULARS.map(name => ({ name, mode: 'bds' })) : []
  }
}
function saveBots(bots) {
  fs.writeFileSync(BOTS_FILE, JSON.stringify(bots, null, 2))
}

// ---------- 動いている bot(この画面で起動したものも、start-bots.sh で起動したものも) ----------
const children = new Map() // name -> { proc, wanted, alive }
// iPad・iPhone(IPA)では別の node を起動できない(1つのアプリに node は1つだけ)ので、bot を同じ node の中のスレッド(worker)で動かす
const USE_WORKERS = process.env.BOT_WORKERS === '1'

const HAS_PROC = fs.existsSync('/proc')

function runningPids() {
  const result = new Map()
  // Windows(/proc がない): この画面で起動して、まだ動いている bot だけ
  if (!HAS_PROC || USE_WORKERS) {
    for (const [name, c] of children) if (c.alive) result.set(name, c.proc.pid ?? c.proc.threadId)
    return result
  }
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
      // アプリ(APK)では node が libnode.so という名前なので、自分と同じ実行ファイルも bot として見る
      if ((!/node$/.test(cmd[0]) && cmd[0] !== process.execPath) || !cmd.some(a => a.endsWith('bot.js'))) continue
      const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
      const name = env.find(e => e.startsWith('BOT_NAME='))?.slice(9)
      if (name) result.set(name, Number(pid))
    } catch (_) {}
  }
  return result
}

// bot が書く今の様子(<名前>.status.json): つないでいる / 待っている(あと何秒・なぜ)/ 入った
function readStatus(name) {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(DIR, name.toLowerCase() + '.status.json'), 'utf8'))
    return { phase: st.phase, waitSec: st.phase === 'waiting' ? Math.max(0, Math.round((st.until - Date.now()) / 1000)) : null, why: st.why || null, transport: st.transport, host: st.host, port: st.port }
  } catch (_) { return null }
}

function logFile(name) {
  return path.join(DIR, name.toLowerCase() + '.log')
}

// 動かしたい bot の名前(止めるボタンを押すまで覚えておく)。アプリが入れ直し・再起動・電池の都合で止められても、
// 次に画面が動き出したときに起動し直す(前は止まったままで、入れ直すたびに手で起動し直していた)
const WANTED_FILE = path.join(DIR, 'running.json')
function wantedNames() {
  try { return new Set(JSON.parse(fs.readFileSync(WANTED_FILE, 'utf8'))) } catch (_) { return new Set() }
}
function setWanted(name, on) {
  const names = wantedNames()
  if (on === names.has(name)) return
  if (on) names.add(name); else names.delete(name)
  try { fs.writeFileSync(WANTED_FILE, JSON.stringify([...names])) } catch (_) {}
}

// 💬 チャット オン/オフ: bot のアプリの設定(src/app/features/autochat.js)と同じファイル
function autochatFile(name) {
  return insideDir(require('../paths').root('.'), `autochat-${name}.json`)
}
function isQuiet(name) {
  try { return JSON.parse(fs.readFileSync(autochatFile(name), 'utf8')).on === false } catch (_) { return false }
}

function startBot(bot) {
  setWanted(bot.name, true)
  if (runningPids().has(bot.name)) return
  const conf = readConf()
  const lan = bot.mode === 'lan'
  // remote: ほかのサーバー(Geyser を入れた Java 版の Paper など)に、Microsoft アカウントで入る
  const remote = bot.mode === 'remote'
  // java: Java版サーバー(Paper など)に mineflayer で入る(java-main.js)
  const java = bot.mode === 'java'
  const friend = bot.mode === 'friend'
  const realm = bot.mode === 'realm'
  const env = {
    ...process.env,
    ...conf,
    BOT_NAME: bot.name,
    TRANSPORT: lan ? 'nethernet' : friend ? 'friend' : 'raknet',
    AUTH: java ? (bot.auth === 'microsoft' ? 'microsoft' : 'offline') : (lan || remote || friend || realm ? 'microsoft' : 'offline'),
    REALM_INVITE: realm ? bot.realm || '' : '',
    FRIEND: friend ? bot.friend || '' : '',
    FRIEND_KEY: friend ? bot.friendKey || '' : '',
    SERVER: remote ? bot.server || '' : '',
    FRIEND_ADD: bot.friendAdd || '',
    BEHAVIOR: bot.behavior || 'stay',
    FRIEND_AUTO_ACCEPT: bot.autoAccept === false ? '0' : '1',
    ...(remote && { HOST: bot.host, PORT: String(bot.port || 19132), MC_VERSION: bot.version || conf.MC_VERSION || '' }),
    ...(java && { HOST: bot.host, PORT: String(bot.port || 25565), MC_VERSION: bot.version || '' }),
    OWNER: conf.OWNER ?? require('../core/owners').defaultOwners(),
    IGNORE: conf.IGNORE ?? require('../core/owners').defaultOwners()
  }
  // (持ち主をどこにも書いていないとき、空の OWNER を渡すと「誰でも」になってしまうので渡さない)
  if (conf.OWNER === undefined && !env.OWNER) delete env.OWNER
  // 画面で追加した bot を仲間として扱う(お互いを攻撃しない・物を届け合う)
  const names = loadBots().map(b => b.name)
  if (names.length) env.TEAM = [...new Set([...names, 'Mikan', 'Yuzu', 'Momo', 'Sakura', 'Kaede', 'Hinata', 'Sora'])].join(',')
  const out = fs.openSync(logFile(bot.name), 'a')
  const where = lan ? L('where.lan') : realm ? `Realms(${bot.realm})` : remote ? `${bot.host}:${bot.port || 19132}` : friend ? `${L('where.friend')}${bot.friend ? `(${bot.friend})` : ''}` : L('where.bds')
  // 「===== ▶」は起動の目印(botStatus が、ここから後ろを今の起動のログとして読む)
  fs.writeSync(out, `\n===== ▶ ${new Date().toLocaleString()} ${L('startedFromPanel')}(${where}) =====\n`)
  const script = path.join(require('../paths').ROOT, java ? 'java-main.js' : 'bot.js')
  let proc
  if (USE_WORKERS) {
    fs.closeSync(out)
    const log = fs.createWriteStream(logFile(bot.name), { flags: 'a' })
    proc = new (require('worker_threads').Worker)(script, { env, stdout: true, stderr: true })
    proc.stdout.pipe(log)
    proc.stderr.pipe(log)
    proc.on('error', e => log.write(`❌ ${String(e?.stack || e).split('\n').slice(0, 4).join(' ← ')}\n`))
    // 終わったら閉じる(起動し直すたびに開きっぱなしにすると、ファイルが足りなくなる)
    proc.once('exit', () => log.end())
  } else {
    proc = spawn(process.execPath, [script], { cwd: DIR, env, stdio: ['ignore', out, out] })
    fs.closeSync(out)
  }
  const entry = { proc, wanted: true, alive: true }
  children.set(bot.name, entry)
  // 起動そのものに失敗したとき(ENOENT・EAGAIN など)。受け手がないと管理画面ごと落ちる
  if (!USE_WORKERS) proc.on('error', e => {
    entry.alive = false
    try { fs.appendFileSync(logFile(bot.name), `❌ 起動できない: ${e.message}\n`) } catch (_) {}
  })
  proc.on('exit', code => {
    entry.alive = false
    // 落ちたら(止めるボタン以外で終わったら)5秒後に起動し直す
    if (entry.wanted && children.get(bot.name) === entry) {
      fs.appendFileSync(logFile(bot.name), `🔁 ${L('processEnded', { code })}\n`)
      setTimeout(() => { if (entry.wanted) startBot(bot) }, 5000)
    }
  })
}

function stopBot(name) {
  setWanted(name, false)
  const entry = children.get(name)
  if (entry) entry.wanted = false
  if (USE_WORKERS) return void entry?.proc.terminate()
  const pid = runningPids().get(name)
  if (pid) try { process.kill(pid) } catch (_) {}
}

// ---------- BDS サーバー(~/bds/start.sh。止めるときはコンソールに stop) ----------
// BDS の場所: BDS_DIR か ~/bds。なければ、Termux から見た proot-distro の ubuntu の中(/root/bds)
// (BDS は box64 で動くので、ubuntu の中にあるときは proot-distro で ubuntu に入って起動する)
const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr'
const PROOT_DISTRO = process.env.PROOT_DISTRO_NAME || 'ubuntu'
const PROOT_BDS = path.join(PREFIX, 'var/lib/proot-distro/containers', PROOT_DISTRO, 'rootfs/root/bds')
const LOCAL_BDS = process.env.BDS_DIR || path.join(process.env.HOME || '/root', 'bds')
const inProot = !fs.existsSync(path.join(LOCAL_BDS, 'start.sh')) && fs.existsSync(path.join(PROOT_BDS, 'start.sh')) && fs.existsSync(path.join(PREFIX, 'bin/proot-distro'))
const BDS_DIR = inProot ? PROOT_BDS : LOCAL_BDS
const { isZombie } = require('./proc')
function bdsPid() {
  if (!HAS_PROC) return null
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (/bedrock_server/.test(cmd.split('\0')[0]) && !isZombie(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'))) return Number(pid)
    } catch (_) {}
  }
  return null
}
function bdsStatus() {
  const pid = bdsPid()
  if (!pid) return { running: false, ready: false }
  // ログの最後の起動以降に「Server started」があれば入れる状態
  const lines = tail(path.join(BDS_DIR, 'server.log'), 60000)
  const start = lines.map((l, i) => (/Starting Server/.test(l) ? i : -1)).filter(i => i >= 0).pop() ?? 0
  return { running: true, ready: lines.slice(start).some(l => /Server started/.test(l)) }
}
function startBds() {
  if (bdsPid()) return null
  if (!fs.existsSync(path.join(BDS_DIR, 'start.sh'))) {
    return `BDS が見つかりません(${BDS_DIR}/start.sh)。BDS が別の場所(proot の ubuntu の中など)にあるなら、そこで動かしている管理画面から起動するか、BDS_DIR=場所 を付けて管理画面を起動してください`
  }
  const proc = inProot
    ? spawn(path.join(PREFIX, 'bin/proot-distro'), ['login', PROOT_DISTRO, '--', 'bash', '/root/bds/start.sh'], { detached: true, stdio: 'ignore' })
    : spawn('bash', [path.join(BDS_DIR, 'start.sh')], { cwd: BDS_DIR, detached: true, stdio: 'ignore' })
  // 起動に失敗しても(bash・proot-distro が見つからないなど)管理画面は落とさない
  proc.on('error', e => console.log(`⚠️ BDS を起動できない: ${e.message}`))
  proc.unref()
  return null
}
function stopBds() {
  if (!bdsPid()) return
  // コンソール(console.fifo)に stop を送る。開けなければ(読む側がいない)何もしない
  try {
    const fd = fs.openSync(path.join(BDS_DIR, 'console.fifo'), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
    fs.writeSync(fd, 'say 管理画面からサーバーを止めます\nstop\n')
    fs.closeSync(fd)
  } catch (_) {}
}

// ---------- ログから様子を読む ----------
// from バイト目から後ろの行(最後の改行まで)。初めて(from=0)・遠すぎる・ログが作り直されたときは最後の 150KB から
function readFeed(file, from) {
  try {
    const size = fs.statSync(file).size
    let start = from
    let reset = false
    if (!(from > 0) || from > size || size - from > 400000) { start = Math.max(0, size - 150000); reset = true }
    if (start >= size) return { offset: size, reset, lines: [] }
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(size - start)
    fs.readSync(fd, buf, 0, buf.length, start)
    fs.closeSync(fd)
    const end = buf.lastIndexOf(10) // 書きかけの最後の行は次に回す
    if (end < 0) return { offset: start, reset, lines: [] }
    let text = buf.subarray(0, end).toString('utf8')
    // 途中から読んだら、最初の切れた行は捨てる
    if (reset && start > 0) text = text.slice(text.indexOf('\n') + 1)
    const lines = text.split('\n').filter(l => l && !l.startsWith('[debug]') && !/^\s+at |DeprecationWarning|trace-deprecation/.test(l))
    return { offset: start + end + 1, reset, lines }
  } catch (_) {
    return { offset: 0, reset: true, lines: [] }
  }
}

// (画面は1秒ごとに聞きに来るので、ログが変わっていなければ前に読んだものを返す)
const tailCache = new Map()
function tail(file, bytes = 24000) {
  try {
    const st = fs.statSync(file)
    const key = file + ':' + bytes
    const hit = tailCache.get(key)
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.lines
    const fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    const buf = Buffer.alloc(Math.min(bytes, size))
    fs.readSync(fd, buf, 0, buf.length, size - buf.length)
    fs.closeSync(fd)
    const lines = buf.toString('utf8').split('\n').filter(l => l && !l.startsWith('[debug]') && !/^\s+at |DeprecationWarning|trace-deprecation/.test(l))
    tailCache.set(key, { size: st.size, mtime: st.mtimeMs, lines })
    return lines
  } catch (_) {
    return []
  }
}

// ---------- 動いている bot との通り道(<名前>.sock。視点・操作の画面用) ----------
const net = require('net')
const remotes = new Map() // name -> { socket, pending: Map(id -> { resolve, reject, timer }), nextId, buffer }
function remoteCall(name, request, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let r = remotes.get(name)
    if (!r || r.socket.destroyed) {
      const socket = net.createConnection(require('../paths').ipc(name.toLowerCase() + '.sock'))
      r = { socket, pending: new Map(), nextId: 1, buffer: '' }
      remotes.set(name, r)
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        r.buffer += chunk
        let nl
        while ((nl = r.buffer.indexOf('\n')) >= 0) {
          const line = r.buffer.slice(0, nl)
          r.buffer = r.buffer.slice(nl + 1)
          let reply
          try { reply = JSON.parse(line) } catch (_) { continue }
          const p = r.pending.get(reply.id)
          if (!p) continue
          r.pending.delete(reply.id)
          clearTimeout(p.timer)
          p.resolve(reply)
        }
      })
      const fail = err => {
        for (const p of r.pending.values()) { clearTimeout(p.timer); p.reject(err) }
        r.pending.clear()
        if (remotes.get(name) === r) remotes.delete(name)
      }
      socket.on('error', fail)
      socket.on('close', () => fail(new Error('closed')))
    }
    const id = r.nextId++
    const timer = setTimeout(() => { r.pending.delete(id); reject(new Error('timeout')) }, timeoutMs)
    r.pending.set(id, { resolve, reject, timer })
    r.socket.write(JSON.stringify({ ...request, id }) + '\n')
  })
}

// 「チャット」に出す行: ふつうのチャットに出てくるもの(発言・bot が言った・参加・退出・スキンを変えた・tellraw などのお知らせ・ささやき・呼ばれた・誘い)と、
// アプリから打った文・その答え(📱・🔍)。それ以外(bot の考え・今やっていること・やることの列・つなぐ様子・エラー)は「ログ」だけに出す
const CHAT_LINE = /^(🗨️|🗣️|📤|➕|➖|👕|👥|📢|📱|📣|📨|💬|🤫|🔍)/
// 好きなスキン: skins/<名前>.png と、細い腕かどうか(skins/<名前>.json)。bot は入るとき・!cmd skin で読む(src/core/skin.js)
function skinPath(name, ext = 'png') {
  return path.join(DIR, 'skins', name.toLowerCase() + '.' + ext)
}
function skinInfo(name) {
  try {
    const stat = fs.statSync(skinPath(name))
    let slim = false
    try { slim = !!JSON.parse(fs.readFileSync(skinPath(name, 'json'), 'utf8')).slim } catch (_) {}
    return { slim, rev: Math.round(stat.mtimeMs) }
  } catch (_) { return null }
}

function inboxFile(name) {
  return path.join(DIR, name.toLowerCase() + '.inbox')
}

// 「🧭 バージョン 1.26.51 で接続します」の行(言語によらず、バージョン番号で見分ける。作業ではない)
const isVersionLine = l => /^🧭 /.test(l) && /\b1\.\d+\.\d+/.test(l)

function botStatus(bot, pids) {
  const lines = tail(logFile(bot.name))
  // いちばん最後に起動したところから
  const start = lines.map((l, i) => (/画面から起動|===== ▶/.test(l) || isVersionLine(l) ? i : -1)).filter(i => i >= 0).pop() ?? 0
  const since = lines.slice(start)
  const last = re => [...since].reverse().find(l => re.test(l))
  const login = last(/🔑/)
  const loggedIn = fs.existsSync(path.join(DIR, 'auth', bot.name)) && fs.readdirSync(path.join(DIR, 'auth', bot.name)).some(f => f.endsWith('xbl-cache.json'))
  const code = login && !since.slice(since.lastIndexOf(login)).some(l => /🪪|====|Signed in/.test(l)) ? /コード (\S+)/.exec(login)?.[1] : null
  return {
    name: bot.name,
    mode: bot.mode,
    running: pids.has(bot.name),
    gameName: /ゲーム内の名前: (\S+)/.exec(last(/🪪/) || '')?.[1] || null,
    hp: /→ ([\d.]+)/.exec(last(/^💔/) || '')?.[1] || null,
    task: translateTask(([...since].reverse().find(l => /^🧭/.test(l) && !isVersionLine(l)) || '').replace(/^🧭\s*/, '')) || null,
    loggedIn: bot.mode !== 'bds' ? loggedIn : null,
    host: bot.host || null,
    port: bot.port || null,
    server: (bot.mode === 'remote' && bot.server) || null,
    friend: bot.friend || '',
    realm: bot.realm || '',
    friendAdd: bot.friendAdd || '',
    autoAccept: bot.autoAccept !== false,
    quiet: isQuiet(bot.name),
    behavior: bot.behavior || 'stay',
    skin: skinInfo(bot.name),
    status: readStatus(bot.name),
    friendLog: since.filter(l => /^🤝 フレンド|^⚠️ フレンド|^🌍/.test(l)).slice(-4),
    loginCode: code,
    log: lines.filter(l => !CHAT_LINE.test(l)).slice(-12), // ログ: bot の考え・やること・つなぐ様子・エラー(チャットは入れない)
    // チャット欄: 届いたチャット・言ったこと・打ったコマンド・お知らせ(ログが多いので、長めに読む)
    chat: tail(logFile(bot.name), 150000).filter(l => CHAT_LINE.test(l)).slice(-120)
  }
}

// ---------- LAN のワールドを探す(10秒ごと) ----------
let world = null
let worldAt = 0
async function scanLoop() {
  for (;;) {
    const ad = await discoverNethernet('255.255.255.255', 3000).catch(() => null)
    if (ad) {
      world = { name: ad.levelName, host: ad.motd, version: ad.gameVersion, players: ad.playerCount, max: ad.playersMax, id: String(ad.networkId) }
      worldAt = Date.now()
    } else if (Date.now() - worldAt > 30000) {
      world = null
    }
    await new Promise(resolve => setTimeout(resolve, 10000))
  }
}

// 行き先: lan / bds / remote(host と port。Microsoft アカウントで入る)
function parseDest(body) {
  if (body.mode === 'bds') return { mode: 'bds' }
  const known = Object.hasOwn(SERVERS, body.mode) && SERVERS[body.mode]
  if (known) return { mode: 'remote', host: known.host, port: known.port, server: known.key }
  if (body.mode === 'friend') {
    const friendKey = String(body.friendKey || '').slice(0, 200)
    return { mode: 'friend', friend: String(body.friend || '').trim().slice(0, 64), ...(/^\d+\|/.test(friendKey) && { friendKey }) }
  }
  // Realms: 招待リンク(https://realms.gg/XXXX)か、その最後のコード
  if (body.mode === 'realm') {
    const code = String(body.realm || '').trim().replace(/^https?:\/\/(www\.)?realms\.gg\//i, '').replace(/[/?#].*$/, '')
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) return { error: 'Realms の招待リンクかコードを入れてください(例: https://realms.gg/AbCdEf12)', code: 'badRealm' }
    return { mode: 'realm', realm: code }
  }
  // java: Java版サーバー。host/port(既定25565)/version/auth(offline|microsoft)
  if (body.mode === 'java') {
    const host = String(body.host || '').trim()
    const port = Number(body.port || 25565)
    if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) return { error: 'サーバーのアドレスを入れてください(例: play.example.com や 192.168.0.20)', code: 'badHost' }
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'ポートは 1〜65535(Java はふつう 25565)', code: 'badPort' }
    return { mode: 'java', host, port, version: String(body.version || '').trim().slice(0, 16), auth: body.auth === 'microsoft' ? 'microsoft' : 'offline' }
  }
  if (body.mode !== 'remote') return { mode: 'lan' }
  const host = String(body.host || '').trim()
  const port = Number(body.port || 19132)
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) return { error: 'サーバーのアドレスを入れてください(例: play.example.com や 192.168.0.20)', code: 'badHost' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'ポートは 1〜65535(Geyser はふつう 19132)', code: 'badPort' }
  return { mode: 'remote', host, port }
}

// ---------- HTTP ----------
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

// body を文字列で読む。上限を超えたら BODY_TOO_LARGE、途中で切れたら BODY_ABORTED で失敗する
// (待ちっぱなしにしない。空の {} として続けると、設定を書き換えてしまう: スキンの slim など)。
// 失敗は handle() を呼ぶところ(safeHandle)で 413 などにする
class BodyError extends Error { constructor(code) { super(code); this.code = code } }
function readRaw(req, limit) {
  // 文字にするのは StringDecoder に任せる(UTF-8 の 1 文字が塊の境目で切れても化けない)。上限は今までどおり文字数
  req.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let data = '', done = false
    const finish = (err, v) => { if (done) return; done = true; err ? reject(err) : resolve(v) }
    req.on('data', chunk => {
      if (done) return
      data += chunk
      if (data.length > limit) { data = ''; finish(new BodyError('BODY_TOO_LARGE')) }
    })
    req.on('end', () => finish(null, data))
    req.on('close', () => finish(new BodyError('BODY_ABORTED')))
    req.on('error', () => finish(new BodyError('BODY_ABORTED')))
  })
}
// 空の body は {}。壊れた JSON は BAD_JSON で失敗する(空の {} として続けると、LAN のパスワードを消すなど設定を書き換えてしまう)
async function readBody(req, limit = 10000) {
  const data = await readRaw(req, limit)
  if (!data) return {}
  try { return JSON.parse(data) } catch (_) { throw new BodyError('BAD_JSON') }
}
// handle() の失敗でサーバーを落とさない(async なので、投げると未処理の拒否で node ごと終わる)
function safeHandle(req, res, lan) {
  handle(req, res, lan).catch(e => {
    const tooLarge = e && e.code === 'BODY_TOO_LARGE'
    if (!(e instanceof BodyError)) console.log(`⚠️ 管理画面の ${req.method} ${String(req.url).slice(0, 80)} で失敗: ${e && e.message}`)
    let sent = false
    if (!res.headersSent && !res.destroyed) {
      try {
        res.setHeader('connection', 'close')
        send(res, tooLarge ? 413 : e instanceof BodyError ? 400 : 500, { error: tooLarge ? 'too large' : e?.code === 'BAD_JSON' ? 'bad json' : 'failed', code: tooLarge ? 'tooLarge' : e?.code === 'BAD_JSON' ? 'badJson' : 'failed' })
        sent = true
      } catch (_) {}
    }
    // 送りかけの大きい body は切る(返事を送れたら送り終えてから、送れなかったらすぐ)
    if (tooLarge) { if (sent && !res.writableFinished) res.once('finish', () => req.destroy()); else req.destroy() }
  })
}

// ---------- ほかの端末(iPhone など)から使う ----------
// 同じ Wi-Fi の端末から、パスワードを入れて開けるようにする(既定ではしない)。別の番号(WEB_LAN_PORT、既定 8081)で待つ。
// パスワードは remote.json に置く。入れたら覚えておく印(クッキー)を渡す
const crypto = require('crypto')
const REMOTE_FILE = path.join(DIR, 'remote.json')
const WEB_LAN_PORT = Number(process.env.WEB_LAN_PORT || 8081)
let lanServer = null
function remoteConf() {
  try { return JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8')) } catch (_) { return {} }
}
function lanAddresses() {
  const out = []
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${WEB_LAN_PORT}/`)
  }
  return out
}
function startLan() {
  if (lanServer || !remoteConf().password) return
  lanServer = http.createServer((req, res) => safeHandle(req, res, true))
  lanServer.on('error', e => { console.log(`⚠️ ほかの端末用の入り口(${WEB_LAN_PORT})を開けない: ${e.message}`); lanServer = null })
  lanServer.listen(WEB_LAN_PORT, '0.0.0.0', () => console.log(`📱 ほかの端末からも開ける: ${lanAddresses().join(' ')}`))
}
// 止まり切る(ポートが空く)まで待つ。待たないと、すぐ始め直すときに EADDRINUSE で LAN の入り口が消える
function stopLan() {
  const s = lanServer
  lanServer = null
  if (!s) return Promise.resolve()
  return new Promise(resolve => { s.close(() => resolve()); s.closeAllConnections?.(); setTimeout(resolve, 2000).unref() })
}
const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest()
  const y = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(x, y)
}
function signedIn(req) {
  const conf = remoteConf()
  const cookie = /(?:^|;\s*)bdsbot=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1]
  return !!(conf.password && conf.token && cookie && sameText(cookie, conf.token))
}
const LOGIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>BDS Bot</title><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon.png"><meta name="apple-mobile-web-app-capable" content="yes">
<style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#1d2330;display:flex;justify-content:center;padding:15vh 16px}form{background:#fff;padding:24px;border-radius:12px;max-width:320px;width:100%;box-shadow:0 1px 3px #0002}input,button{font-size:16px;width:100%;box-sizing:border-box;padding:10px;margin-top:10px;border-radius:8px;border:1px solid #ccd}button{background:#2f6fde;color:#fff;border:0}@media (prefers-color-scheme:dark){body{background:#14161b;color:#e6e8ec}form{background:#1d2027}input{background:#14161b;color:#e6e8ec;border-color:#333}}</style></head>
<body><form method="post" action="/login"><b>BDS Bot</b><input type="password" name="password" placeholder="パスワード / Password" autofocus required><button>OK</button></form></body></html>`

const server = http.createServer((req, res) => safeHandle(req, res, false))
async function handle(req, res, lan) {
  const url = new URL(req.url, 'http://x')
  // ほかの端末(lan): パスワードを入れるまでは、入れる画面とアイコンだけ見せる
  if (lan) {
    if (req.method === 'POST' && url.pathname === '/login') {
      const data = await readRaw(req, 2000)
      const conf = remoteConf()
      const password = new URLSearchParams(data).get('password') || ''
      if (conf.password && sameText(password, conf.password)) {
        res.writeHead(303, { location: '/', 'set-cookie': `bdsbot=${conf.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` })
        return res.end()
      }
      await new Promise(r => setTimeout(r, 1000)) // (何度も試されないように少し待つ)
      return send(res, 401, LOGIN_PAGE, 'text/html; charset=utf-8')
    }
    const open = req.method === 'GET' && /^\/(icon\.png|manifest\.webmanifest)$/.test(url.pathname)
    if (!open && !signedIn(req)) {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return send(res, 200, LOGIN_PAGE, 'text/html; charset=utf-8')
      return send(res, 401, { error: 'login' })
    }
    // (ほかの端末の入り口の設定は、このスマホ・PC の画面からだけ変えられる)
    if (url.pathname === '/api/remote' && req.method !== 'GET') return send(res, 403, { error: 'forbidden' })
  }
  // 別のサイトから操作されないように、POST は同じ画面からだけ受け付ける
  if (req.method !== 'GET' && req.headers['x-bot-ui'] !== '1') return send(res, 403, { error: 'forbidden' })

  // ホーム画面に追加したとき(iPhone・Android)のアプリの名前とアイコン
  // 効果音(入っている Minecraft の本体の音。なければ 404 で、画面は自分で作った音を鳴らす)
  const snd = /^\/sound\/([a-z]+)$/.exec(url.pathname)
  if (req.method === 'GET' && snd) {
    const wav = require('./sounds').soundFor(snd[1])
    if (!wav) return send(res, 404, { error: 'nosound' })
    res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'max-age=3600' })
    return res.end(wav)
  }
  if (req.method === 'GET' && url.pathname === '/icon.png') {
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=86400' })
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'icon.png')))
  }
  if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
    return send(res, 200, JSON.stringify({ name: 'BDS Bot', short_name: 'BDS Bot', start_url: '/', display: 'standalone', background_color: '#f6f7f9', theme_color: '#2f6fde', icons: [{ src: '/icon.png', sizes: '192x192', type: 'image/png' }] }), 'application/manifest+json')
  }
  // ほかの端末から使う設定(パスワードを決める・やめる)
  if (url.pathname === '/api/remote') {
    if (req.method === 'POST') {
      const body = await readBody(req)
      const password = typeof body.password === 'string' ? body.password : ''
      if (password && password.length < 6) return send(res, 400, { error: 'short' })
      if (password) {
        fs.writeFileSync(REMOTE_FILE, JSON.stringify({ password, token: crypto.randomBytes(24).toString('hex') }), { mode: 0o600 })
        await stopLan()
        startLan()
      } else {
        try { fs.unlinkSync(REMOTE_FILE) } catch (_) {}
        await stopLan()
      }
    }
    return send(res, 200, { enabled: !!remoteConf().password, urls: remoteConf().password ? lanAddresses() : [] })
  }

  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'), 'text/html; charset=utf-8')
  }
  // チャット・ログ専用の画面(1人の bot を大きく見る)
  // 画面で選んだ言語(端末の言語)を bot にも伝える(bot のログ・返事の言葉)
  if (req.method === 'POST' && url.pathname === '/api/lang') {
    const body = await readBody(req)
    return send(res, setLang(body.lang) ? 200 : 400, { ok: true })
  }
  // 画面の言葉(日本語・English・中文・한국어)
  if (req.method === 'GET' && url.pathname === '/i18n.js') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'i18n.js'), 'utf8'), 'text/javascript; charset=utf-8')
  }
  // 画面の大きさ・端末に合わせて並べ方を変える(iPhone・iPad・Mac・折りたたみ)
  if (req.method === 'GET' && url.pathname === '/adaptive.js') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'adaptive.js'), 'utf8'), 'text/javascript; charset=utf-8')
  }
  if (req.method === 'GET' && url.pathname === '/chat') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'chat.html'), 'utf8'), 'text/html; charset=utf-8')
  }
  // 新しく増えたログの行だけ返す(?from=前に返した位置&kind=chat|log)。画面は足していくだけなので、読んでいる所が動かない
  const feed = /^\/api\/feed\/([^/]+)$/.exec(url.pathname)
  if (req.method === 'GET' && feed) {
    const name = botNameFromSegment(feed[1])
    if (!name) return send(res, 400, { error: 'name' })
    const result = readFeed(logFile(name), Number(url.searchParams.get('from') || 0))
    const lines = result.lines.filter(l => CHAT_LINE.test(l) === (url.searchParams.get('kind') !== 'log'))
    return send(res, 200, { offset: result.offset, reset: result.reset, lines, running: runningPids().has(name) })
  }
  // 🎵 演奏: 音楽ファイル(アプリが PCM にしたもの)・MIDI から曲を作る、曲の一覧(src/web/music-api.js)
  if (url.pathname.startsWith('/api/music/')) return require('./music-api').handleMusic(req, res, url, send)
  // 🖥️ 自作サーバー(mcserver/)の設定・起動・停止(src/web/mcserver-api.js)
  if (url.pathname === '/api/mcserver' || url.pathname.startsWith('/api/mcserver/')) return require('./mcserver-api').handle(req, res, url, send, readBody)
  // ☕ Java 版サーバー(本物の Paper・Fabric・Forge など。src/web/javaserver-api.js)
  if (url.pathname === '/api/javaserver' || url.pathname.startsWith('/api/javaserver/')) return require('./javaserver-api').handle(req, res, url, send, readBody)
  // 🛡️ ファイル保護(玄盾 / AegisGuard。端末の中だけで暗号化・難読化。src/web/aegis-api.js)
  if (url.pathname === '/api/aegis' || url.pathname.startsWith('/api/aegis/')) return require('./aegis-api').handle(req, res, url, send, readBody)
  if (req.method === 'GET' && url.pathname === '/java') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'java.html'), 'utf8'), 'text/html; charset=utf-8')
  }
  if (req.method === 'GET' && url.pathname === '/server') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'server.html'), 'utf8'), 'text/html; charset=utf-8')
  }
  if (req.method === 'GET' && url.pathname === '/aegis') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'aegis.html'), 'utf8'), 'text/html; charset=utf-8')
  }
  if (req.method === 'GET' && /^\/aegis\/[^/]+$/.test(url.pathname)) {
    const allow = { 'core.js': 'text/javascript', 'stream.js': 'text/javascript', 'archive.js': 'text/javascript', 'jszip.min.js': 'text/javascript', 'JSZIP_LICENSE.txt': 'text/plain' }
    const base = url.pathname.slice('/aegis/'.length)
    if (!allow[base]) return send(res, 404, { error: 'not found' })
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'aegis', base), 'utf8'), allow[base] + '; charset=utf-8')
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    const pids = runningPids()
    const bots = loadBots()
    // start-bots.sh で動いている bot も見せる(画面では止めるだけ)
    const extra = [...pids.keys()].filter(n => !bots.some(b => b.name === n)).map(n => ({ name: n, mode: 'bds', external: true }))
    return send(res, 200, { world, bds: process.env.BOT_APP === '1'
      // アプリ(APK)からは Termux 側の BDS が見えない・起動できないので、bot の行き先だけ出す
      ? { app: true, host: readConf().HOST || '127.0.0.1', port: readConf().PORT || '19132' }
      : { ...bdsStatus(), found: fs.existsSync(path.join(BDS_DIR, 'start.sh')), dir: BDS_DIR }, bots: [...bots, ...extra].map(b => ({ ...botStatus(b, pids), external: !!b.external })) })
  }

  if (req.method === 'POST' && url.pathname === '/api/bds/start') {
    const error = startBds()
    return send(res, error ? 400 : 200, error ? { error } : { ok: true })
  }
  if (req.method === 'POST' && url.pathname === '/api/bds/stop') { stopBds(); return send(res, 200, { ok: true }) }

  const m = /^\/api\/bots(?:\/([^/]+)(?:\/(start|stop|logout|behavior|friends|worlds|chat|view|pose|menu|menuopen|control|release|inventory|invmove|invdrop|swaphands|formreply|containertake|containerput|containerclose|creativelist|creativetake|music|musicplay|musicprepare|musicstop|skin|gamertag|quiet))?)?$/.exec(url.pathname)
  if (!m) return send(res, 404, { error: 'not found' })
  // URL の bot 名は必ず検査する(../ で bot のフォルダの外を指させない。壊れた %エンコードで落とさない)
  const name = m[1] ? botNameFromSegment(m[1]) : null
  if (m[1] && !name) return send(res, 400, { error: '名前が正しくありません(英数字と _ で16文字まで)', code: 'badName' })
  const bots = loadBots()
  // ログアウト・削除は、この管理画面に登録してある bot だけ(ほかの名前のフォルダには触れない)
  if (name && (m[2] === 'logout' || (req.method === 'DELETE' && !m[2])) && !bots.some(b => b.name === name)) return send(res, 404, { error: 'ない bot です', code: 'noBot' })

  if (req.method === 'POST' && !name) {
    const body = await readBody(req)
    if (!NAME_RE.test(body.name || '')) return send(res, 400, { error: '名前は英数字と _ で16文字まで', code: 'badName' })
    if (bots.some(b => b.name === body.name)) return send(res, 400, { error: 'その名前はもうあります', code: 'nameTaken' })
    const dest = parseDest(body)
    if (dest.error) return send(res, 400, dest)
    // まとめて追加(BDS だけ。アカウントが要らないので): 名前1・名前2 … と足す(すでにある名前は飛ばす)
    const count = Math.max(1, Math.min(30, Number(body.count) || 1))
    if (count > 1 && dest.mode === 'bds') {
      const added = []
      for (let i = 1; added.length < count && i <= count + 50; i++) {
        const n = `${body.name}${i}`.slice(0, 16)
        if (!NAME_RE.test(n) || bots.some(b => b.name === n)) continue
        bots.push({ name: n, ...dest })
        added.push(n)
      }
      saveBots(bots)
      return send(res, 200, { ok: true, added })
    }
    // (大きな公開サーバーの bot は、はじめは「止まったまま」。ロビーで勝手に動き回ると怪しまれる)
    bots.push({ name: body.name, ...dest, behavior: 'stay' })
    saveBots(bots)
    return send(res, 200, { ok: true })
  }
  if (!name) return send(res, 404, { error: 'not found' })
  if (req.method === 'POST' && m[2] === 'start') {
    const bot = bots.find(b => b.name === name)
    if (!bot) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    const body = await readBody(req)
    if (body.mode) {
      const dest = parseDest(body)
      if (dest.error) return send(res, 400, dest)
      delete bot.host; delete bot.port; delete bot.friend; delete bot.friendKey; delete bot.realm; delete bot.server
      Object.assign(bot, dest)
      saveBots(bots)
    }
    startBot(bot)
    return send(res, 200, { ok: true })
  }
  // 視点・操作の画面: bot の <名前>.sock に聞く
  if (['view', 'pose', 'menu', 'menuopen', 'control', 'release', 'inventory', 'invmove', 'invdrop', 'swaphands', 'formreply', 'containertake', 'containerput', 'containerclose', 'creativelist', 'creativetake', 'music', 'musicplay', 'musicprepare', 'musicstop'].includes(m[2])) {
    // 止まっている bot の「🎮 サーバー」: 前に入ったときのコマンドの一覧(<名前>.commands.json)と、サーバーの設定だけ返す
    if (req.method === 'GET' && m[2] === 'menu' && !runningPids().has(name)) {
      const bot = bots.find(b => b.name === name)
      const known = bot?.server && SERVERS[bot.server]
      let stored = null
      try { stored = JSON.parse(fs.readFileSync(path.join(DIR, name.toLowerCase() + '.commands.json'), 'utf8')) } catch (_) {}
      return send(res, 200, { spawned: false, server: known ? { key: known.key, name: known.name, lobby: known.lobby, commands: known.commands } : null, form: null, commands: stored?.commands || [] })
    }
    if (req.method === 'GET' && (m[2] === 'view' || m[2] === 'pose' || m[2] === 'menu' || m[2] === 'inventory' || m[2] === 'creativelist' || m[2] === 'music')) {
      const request = { type: m[2], radius: Number(url.searchParams.get('radius')) || undefined, rev: url.searchParams.get('rev') || undefined }
      return remoteCall(name, request).then(r => send(res, 200, r), e => send(res, 503, { error: e.message, code: 'noRemote' }))
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      return remoteCall(name, { ...body, type: m[2] }).then(r => send(res, 200, r), e => send(res, 503, { error: e.message, code: 'noRemote' }))
    }
    return send(res, 405, { error: 'method' })
  }
  // チャット欄から: bot の <名前>.inbox に1行書く(bot が0.5秒ごとに読む。!cmd などの意味は bot.js の appMessage)
  // フレンドのワールドの一覧(この bot のアカウントから見えるもの)。ログインしていなければ、20秒で諦める
  if (req.method === 'GET' && m[2] === 'worlds') {
    if (!bots.some(b => b.name === name)) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    const { listFriendWorlds } = require('../core/bedrock-client')
    const timeout = new Promise((resolve, reject) => setTimeout(() => reject(new Error('timeout')), 20000))
    return Promise.race([listFriendWorlds(name), timeout])
      .then(r => send(res, 200, r), e => send(res, 503, { error: e.message === 'timeout' ? 'Xbox に聞けませんでした(この bot がまだログインしていないかも。一度起動してログインしてください)' : e.message, code: 'worldsFailed' }))
  }
  if (req.method === 'POST' && m[2] === 'chat') {
    const body = await readBody(req)
    const text = String(body.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 256)
    if (!text) return send(res, 400, { error: '空です', code: 'empty' })
    // 登録も起動もしていない名前には受信箱(<名前>.inbox)を作らない(外から起動した bot は動いていれば送れる)
    if (!bots.some(b => b.name === name) && !runningPids().has(name)) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    // 自動コマンド(auto・every)の登録・消去は止まっている bot にもできる(次に起動したときに読む)
    if (!runningPids().has(name) && !/^!cmd\s+(auto|every|loop|stop|echo|suffix|mention|attack|autochat|clear)\b/i.test(text)) return send(res, 400, { error: `${name} は動いていません(起動してから送ってください)`, code: 'notRunning', name })
    fs.appendFileSync(inboxFile(name), text + '\n')
    return send(res, 200, { ok: true })
  }
  // 動き方(auto 自由に動く / stay 止まったまま / ghost 幽霊): 覚えておき、動いていればすぐ切りかえる
  if (req.method === 'POST' && m[2] === 'behavior') {
    const bot = bots.find(b => b.name === name)
    if (!bot) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    const body = await readBody(req)
    if (!['auto', 'stay', 'protect', 'ghost'].includes(body.behavior)) return send(res, 400, { error: 'auto / stay / protect / ghost', code: 'badBehavior' })
    bot.behavior = body.behavior
    saveBots(bots)
    if (runningPids().has(name)) fs.appendFileSync(inboxFile(name), `!cmd mode ${body.behavior}\n`)
    return send(res, 200, { ok: true })
  }
  // 💬 チャットしない: POST { quiet: true/false }。覚えて、動いていればその場で切りかえる(!cmd autochat off/on)
  if (req.method === 'POST' && m[2] === 'quiet') {
    const bot = bots.find(b => b.name === name)
    if (!bot) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    const body = await readBody(req)
    if (typeof body.quiet !== 'boolean') return send(res, 400, { error: 'quiet は true か false', code: 'badQuiet' })
    // bot が読むのと同じ autochat-<名前>.json に書く(止まっていても、次の起動でこのとおりになる。
    // ゲームで !cmd autochat off と打ったときも、画面の表示が合う)
    const file = autochatFile(name)
    if (!file) return send(res, 400, { error: 'name' })
    // 動いている bot には受信箱で伝えるだけ(bot が受け取って、自分で同じファイルに保存する。二重に書くと、
    // 片方だけ失敗したときに画面と bot の様子がずれる)。止まっていれば、ファイルに書いておく
    if (runningPids().has(name)) {
      fs.appendFileSync(inboxFile(name), `!cmd autochat ${body.quiet ? 'off' : 'on'}\n`)
      return send(res, 200, { ok: true, live: true })
    }
    let cur = {}
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch (_) {}
    fs.writeFileSync(file, JSON.stringify({ ...cur, on: !body.quiet }, null, 2))
    return send(res, 200, { ok: true })
  }
  if (req.method === 'POST' && m[2] === 'friends') {
    const bot = bots.find(b => b.name === name)
    if (!bot) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    const body = await readBody(req)
    const list = String(body.friendAdd || '').split(',').map(s => s.trim()).filter(Boolean)
    if (list.some(gt => !/^[A-Za-z0-9 #]{1,16}$/.test(gt))) return send(res, 400, { error: 'ゲーマータグは英数字・スペース・# で16文字まで(カンマ区切り)', code: 'badGamertag' })
    bot.friendAdd = list.join(',')
    bot.autoAccept = body.autoAccept !== false
    saveBots(bots)
    return send(res, 200, { ok: true, note: '次に起動したときから使われます' })
  }
  // スキン: GET で画像、POST { png: base64, slim } で入れる、DELETE で消す(いつものスキンに戻す)。動いていればすぐ着替える
  if (m[2] === 'skin') {
    if (!bots.some(b => b.name === name) && !runningPids().has(name)) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    if (req.method === 'GET') {
      try { return send(res, 200, fs.readFileSync(skinPath(name)), 'image/png') } catch (_) { return send(res, 404, { error: 'not found' }) }
    }
    if (req.method === 'POST') {
      const body = await readBody(req, 400000)
      let png = null
      if (body.png) {
        png = Buffer.from(String(body.png).replace(/^data:[^,]*,/, ''), 'base64')
        try { require('../core/skin').checkSkinPng(png) } catch (e) { return send(res, 400, { error: e.message, code: 'badSkin' }) }
      } else if (!fs.existsSync(skinPath(name))) return send(res, 400, { error: 'PNG がありません', code: 'badSkin' })
      fs.mkdirSync(path.join(DIR, 'skins'), { recursive: true })
      if (png) fs.writeFileSync(skinPath(name), png)
      fs.writeFileSync(skinPath(name, 'json'), JSON.stringify({ slim: !!body.slim }))
    } else if (req.method === 'DELETE') {
      fs.rmSync(skinPath(name), { force: true })
      fs.rmSync(skinPath(name, 'json'), { force: true })
    } else return send(res, 405, { error: 'method' })
    const running = runningPids().has(name)
    if (running) fs.appendFileSync(inboxFile(name), '!cmd skin\n')
    return send(res, 200, { ok: true, live: running })
  }
  // ゲーマータグ(Microsoft アカウントの bot だけ): GET で今の名前(?want=… で、その名前に変えられるか・無料かの下見。名前は変わらない)、
  // POST { gamertag } で変える(1回目は無料。2回目からは有料なので、変えずに xbox.com を案内する)。中身は core/gamertag.js
  if (m[2] === 'gamertag') {
    const bot = bots.find(b => b.name === name)
    if (!bot) return send(res, 404, { error: 'ない bot です', code: 'noBot' })
    if (bot.mode === 'bds') return send(res, 400, { error: 'BDS の bot は Microsoft アカウントを使わないので、ゲーマータグはありません', code: 'gtOffline' })
    const gt = require('../core/gamertag')
    const timeout = new Promise((resolve, reject) => setTimeout(() => reject(new gt.GamertagError('gtTimeout', 'Xbox に聞けませんでした(この bot がまだログインしていないかも。一度起動してログインしてください)')), 25000))
    const fail = e => send(res, e.code && e.code.startsWith('gt') ? 400 : 503, { error: e.message, code: e.code || 'gtFailed' })
    if (req.method === 'GET') {
      const want = url.searchParams.get('want')
      const job = want ? gt.preview(name, want) : gt.current(name).then(c => ({ current: c.unique }))
      return Promise.race([job, timeout]).then(r => send(res, 200, { ...r, tag: undefined, xuid: undefined, paidUrl: gt.PAID_URL }), fail)
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      return Promise.race([gt.change(name, body.gamertag), timeout]).then(r => {
        if (r.ok) console.log(`🏷️ ${name}: ゲーマータグを「${r.before}」から「${r.gamertag}」に変えた`)
        send(res, 200, r)
      }, fail)
    }
    return send(res, 405, { error: 'method' })
  }
  if (req.method === 'POST' && m[2] === 'stop') {
    stopBot(name)
    return send(res, 200, { ok: true })
  }
  // ログアウト: bot を止めて、Microsoft アカウントのログイン情報(auth/<名前>/ のトークン)を消す。
  // 次に起動すると、新しいログイン用のコードが出る(別のアカウントに変えられる)。端末の ID(device.json)は残す
  if (req.method === 'POST' && m[2] === 'logout') {
    stopBot(name)
    const dir = insideDir(DIR, 'auth', name)
    if (!dir) return send(res, 400, { error: '名前が正しくありません', code: 'badName' })
    let removed = 0
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f === 'device.json') continue
        fs.rmSync(path.join(dir, f), { recursive: true, force: true })
        removed++
      }
    } catch (_) {}
    return send(res, 200, { ok: true, removed })
  }
  if (req.method === 'DELETE' && !m[2] && name) {
    stopBot(name)
    saveBots(bots.filter(b => b.name !== name))
    return send(res, 200, { ok: true })
  }
  return send(res, 405, { error: 'method' })
}

startLan()
server.listen(WEB_PORT, WEB_HOST, () => {
  // Windows 版(BDS-Bot.bat・exe)・Linux 版は、動き出したらブラウザで画面を開く
  if (process.env.OPEN_BROWSER === '1' && process.platform === 'win32') require('child_process').exec(`start "" http://127.0.0.1:${WEB_PORT}/`)
  // Linux 版(start.sh)は xdg-open で開く(画面のない機械では何もしない)
  if (process.env.OPEN_BROWSER === '1' && process.platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    require('child_process').spawn('xdg-open', [`http://127.0.0.1:${WEB_PORT}/`], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  }
  // Mac 版(BDS-Bot.command)は open でブラウザを開く
  if (process.env.OPEN_BROWSER === '1' && process.platform === 'darwin') {
    require('child_process').spawn('open', [`http://127.0.0.1:${WEB_PORT}/`], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  }
  // 前に動いていた bot を起動し直す
  const wanted = wantedNames()
  const running = runningPids()
  for (const bot of loadBots()) {
    if (wanted.has(bot.name) && !running.has(bot.name)) {
      console.log(`🔁 前に動いていた bot を起動し直す: ${bot.name}`)
      startBot(bot)
    }
  }
  console.log(`🌐 bot の管理画面: http://${WEB_HOST === '0.0.0.0' ? '127.0.0.1' : WEB_HOST}:${WEB_PORT}`)
  console.log(`🗄️ BDS: ${fs.existsSync(path.join(BDS_DIR, 'start.sh')) ? BDS_DIR + (inProot ? `(proot-distro の ${PROOT_DISTRO} の中で起動する)` : '') : 'ない(BDS_DIR で場所を指定できます)'}`)
  scanLoop()
})

// 画面を止めても、起動した bot は止めない(続けて動く)
process.on('SIGINT', () => process.exit(0))
// アプリ(APK): bot か自作サーバーが動いている間、1分ごとに印を付ける(BotService が見て、熱・電池の注意を出すか決める)
if (process.env.BOT_APP === '1') {
  setInterval(() => {
    try { if (runningPids().size || require('./mcserver-api').running() || require('./javaserver-api').running()) fs.writeFileSync(path.join(DIR, 'working'), String(Date.now())) } catch (_) {}
  }, 60000).unref()
}

// アプリ(APK)の「止める」では bot もいっしょに止める(STOP_BOTS_ON_EXIT=1)
process.on('SIGTERM', () => {
  if (process.env.STOP_BOTS_ON_EXIT === '1') for (const name of runningPids().keys()) stopBot(name)
  // (Java 版サーバーは別のプロセスなので、ワールドを保存して止まるのを待ってから終わる)
  const js = require.cache[require.resolve('./javaserver-api')]
  if (js && js.exports.running()) js.exports.shutdown(30000).finally(() => process.exit(0))
  else process.exit(0)
})
