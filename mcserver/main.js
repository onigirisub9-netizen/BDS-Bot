// ============================================================
// 自作の Bedrock サーバー(BDS を使わない)
//   起動: node mcserver            (設定は <データのフォルダ>/mcserver.json。なければ作る)
//         node mcserver --port 19133 --gamemode creative --world test --flat
//   止める: Ctrl+C か、ゲームの中で OP が /stop
//   データのフォルダ: MCSERVER_DATA(なければ bot のデータのフォルダの下の mcserver-data/)
// ============================================================

const fs = require('fs')
const path = require('path')
const { Game, DEFAULTS } = require('./src/server')

const dataRoot = process.env.MCSERVER_DATA || path.join(require('../src/paths').DATA_ROOT, 'mcserver-data')
fs.mkdirSync(dataRoot, { recursive: true })
const configFile = path.join(dataRoot, 'mcserver.json')

function loadConfig() {
  let config = {}
  if (fs.existsSync(configFile)) {
    // (壊れた設定を黙って既定に戻すと、許可リストや「Xbox だけ」が外れてしまう。起動しない)
    try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')) } catch (e) {
      console.error('❌ 設定 ' + configFile + ' が読めないので起動しません: ' + e.message)
      process.exit(1)
    }
  }
  const bad = require('./src/config').checkConfig(config)
  if (bad) {
    console.error('❌ 設定 ' + configFile + ' がおかしいので起動しません: ' + bad)
    process.exit(1)
  }
  config = { ...DEFAULTS, ...config }
  // コマンドラインで上書き(保存はしない)。管理画面からスレッドで動かすときは、親の引数を読まない
  const argv = require('worker_threads').isMainThread ? process.argv.slice(2) : []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) { console.log('⚠️ ' + a + ' のあとに値がないので使いません'); return undefined }
      i++
      return v
    }
    const num = v => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined)
    const set = (k, v) => { if (v !== undefined) config[k] = v }
    if (a === '--port') set('port', num(next()))
    else if (a === '--gamemode') set('gamemode', next())
    else if (a === '--world') set('world', next())
    else if (a === '--name') set('name', next())
    else if (a === '--seed') set('seed', num(next()))
    else if (a === '--flat') config.worldType = 'flat'
    else if (a === '--no-lan') config.lan = false
    else if (a === '--no-raknet') config.raknet = false
    else if (a === '--no-java') config.java = false
    else if (a === '--java-port') set('javaPort', num(next()))
    else if (a === '--op') { const v = next(); if (v) config.ops = [...config.ops, v] }
    else if (a === '--offline-ops') config.offlineOps = true
    else if (a === '--view') set('viewDistance', num(next()))
  }
  return config
}

function writeAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp'
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}
if (!fs.existsSync(configFile)) writeAtomic(configFile, JSON.stringify(DEFAULTS, null, 2))
const config = loadConfig()
const game = new Game(config, dataRoot)
console.log('📁 データ: ' + dataRoot)
game.on('config', change => {
  // (/op・/deop: 保存してある一覧に、その1人の追加・削除だけを当てはめる。管理画面で変えたほかの名前を消さない)
  try {
    const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    const ops = Array.isArray(saved.ops) ? saved.ops.filter(o => typeof o === 'string') : []
    if (change?.op && !ops.some(o => o.toLowerCase() === change.op.toLowerCase())) ops.push(change.op)
    saved.ops = change?.deop ? ops.filter(o => o.toLowerCase() !== change.deop.toLowerCase()) : ops
    if (typeof change?.mobs === 'boolean') saved.mobs = change.mobs // (/mobs on|off)
    writeAtomic(configFile, JSON.stringify(saved, null, 2))
  } catch (e) { console.log('⚠️ OP の一覧を保存できませんでした: ' + e.message) }
})
game.on('stopped', () => setTimeout(() => process.exit(0), 200))
game.start().catch(e => { console.error('❌ 起動できませんでした: ' + (e.stack || e)); process.exit(1) })

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (stopping || !game.world) process.exit(1) // (2回目・まだ起動しきっていないときは、すぐ終わる)
    stopping = true
    game.stop()
    setTimeout(() => process.exit(1), 15000).unref()
  })
}

// 管理画面が読む状態(2秒ごと)
const statusFile = path.join(dataRoot, 'status.json')
const writeStatus = () => {
  try { writeAtomic(statusFile, JSON.stringify({ ...game.status(), pid: process.pid, run: process.env.MCSERVER_RUN || '', at: Date.now() })) } catch (_) {}
}
// (起動の知らせは start() の中ですぐ出ることがあるので、待たずに2秒ごとに書く。動き始める前は書かない)
setInterval(() => { if (game.timer) writeStatus() }, 2000).unref()
game.on('stopped', () => { try { fs.unlinkSync(statusFile) } catch (_) {} })

// 画面から打ったコマンド(stop・save と、ゲームの中と同じコマンド。OP と同じに扱う)
if (process.stdin.isTTY || process.env.MCSERVER_STDIN) {
  const { runCommand, consoleSender } = require('./src/commands')
  require('readline').createInterface({ input: process.stdin }).on('line', line => {
    line = line.trim().replace(/^\//, '')
    if (line === 'stop') return game.world ? game.stop() : process.exit(0) // (起動しきる前でも止まる)
    if (!line || !game.world) return
    runCommand(consoleSender(game), line)
  })
}
