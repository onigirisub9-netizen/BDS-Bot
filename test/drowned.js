// 水の中のドラウンド(トライデント持ち)から離れられるか調べる(テスト用のワールドで使うこと)
//   CONSOLE_FIFO=サーバーの console.fifo PORT=19140 node test/drowned.js [秒数=90]
//
// 空の上(y=200)にガラスの台と水のプールを作り、TestA を台に置いて、プールにトライデントを持った
// ドラウンドを出す。TestA が水に入らず(追いかけず)、離れて、死ななければ合格。
// 注意: ワールドに台とプールを作り、Mob を出す。人が遊んでいるワールドでは使わないこと。
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const seconds = Number(process.argv[2] || 90)
const FIFO = process.env.CONSOLE_FIFO
if (!FIFO) {
  console.log('CONSOLE_FIFO にサーバーのコンソール(console.fifo)を指定してください')
  process.exit(2)
}
const root = path.join(__dirname, '..')
const consoleCommand = cmd => fs.appendFileSync(FIFO, cmd + '\n')
const Y = 200
const X = 1000 // 人のいない所
const Z = 1000

const env = { ...process.env, BOT_NAME: 'TestA', OWNER: '-', TEAM: 'TestA', TEAM_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'drowned-team-')), DEBUG: '1' }
const child = spawn(process.execPath, ['bot.js'], { cwd: root, env })
const logFile = path.join(os.tmpdir(), 'drowned-TestA.log')
const log = fs.createWriteStream(logFile)
const out = { spawned: false, prepared: 0, fled: false, wet: 0, died: false, hurt: 0, lines: [] }
let finished = false
let buf = ''
const onData = data => {
  log.write(data)
  buf += data
  const lines = buf.split('\n')
  buf = lines.pop()
  for (const line of lines) {
    if (finished) return
    out.lines.push(line)
    if (out.lines.length > 20) out.lines.shift()
    if (/Minecraft: Bedrock/.test(line)) out.spawned = true
    if (!out.prepared) continue
    if (/🔱/.test(line)) out.fled = true
    if (/water=true/.test(line)) out.wet++
    if (/☠️|💀/.test(line)) out.died = true
    if (/💔/.test(line)) out.hurt++
  }
}
child.stdout.on('data', onData)
child.stderr.on('data', onData)

const started = Date.now()
const timer = setInterval(() => {
  if (out.spawned && !out.prepared) {
    out.prepared = -1
    // その場所をずっと読み込んでおく(読み込まれていないとブロックを置けない)
    consoleCommand(`tickingarea add circle ${X} ${Y} ${Z} 2 bot_drowned_test`)
    const cmds = [
      'time set night',
      // ガラスの台(40x40)と、まん中から少し離れた所の水のプール(深さ2)
      `fill ${X - 20} ${Y - 1} ${Z - 20} ${X + 20} ${Y - 1} ${Z + 20} glass`, // ガラスの上には Mob がわかない
      `fill ${X + 4} ${Y - 3} ${Z - 4} ${X + 10} ${Y - 3} ${Z + 4} stone`,
      `fill ${X + 4} ${Y - 2} ${Z - 4} ${X + 10} ${Y - 1} ${Z + 4} water`,
      // 前からいる Mob を消す(台のまわりだけ)
      ...['drowned', 'zombie', 'skeleton', 'spider', 'creeper'].map(t => `kill @e[type=${t},x=${X},y=${Y},z=${Z},r=40]`),
      `clear TestA`,
      `give TestA stone_sword`
    ]
    setTimeout(() => {
      for (const c of cmds) consoleCommand(c)
      consoleCommand(`tp TestA ${X - 2} ${Y} ${Z}`)
      setTimeout(() => {
        consoleCommand(`tp TestA ${X - 2} ${Y} ${Z}`)
        const at = `${X + 7} ${Y - 2} ${Z}`
        consoleCommand(`summon drowned ${at}`)
        setTimeout(() => {
          const [ax, ay, az] = at.split(' ')
          consoleCommand(`replaceitem entity @e[type=drowned,x=${ax},y=${ay},z=${az},r=6] slot.weapon.mainhand 0 trident`)
          out.prepared = Date.now()
          console.log('🔱 プールにトライデントを持ったドラウンドを出した')
        }, 1000)
      }, 3000)
    }, 6000)
  }
  if (Date.now() - started > seconds * 1000) finish()
}, 1000)

function finish() {
  if (finished) return
  finished = true
  clearInterval(timer)
  consoleCommand(`kill @e[type=drowned,x=${X},y=${Y},z=${Z},r=60]`)
  consoleCommand('time set day')
  consoleCommand('tickingarea remove bot_drowned_test')
  child.kill('SIGINT')
  setTimeout(() => {
    child.kill('SIGKILL')
    fs.rmSync(path.join(root, 'state-TestA.json'), { force: true })
    fs.rmSync(env.TEAM_DIR, { recursive: true, force: true })
    const ok = out.prepared > 0 && !out.died && out.wet === 0
    console.log(`${out.fled ? '✅' : '❌'} ドラウンドから離れた  ${out.wet === 0 ? '✅ 水に入らなかった' : `❌ 水に入った(${out.wet}回)`}  ${out.died ? '❌ 死んだ' : '✅ 生きている'}(痛い思い ${out.hurt} 回)`)
    if (!ok) console.log('   最後のログ:\n' + out.lines.slice(-10).map(l => '   | ' + l).join('\n') + `\n   (全部: ${logFile})`)
    console.log(ok ? '✅ 合格' : '❌ 不合格')
    process.exit(ok ? 0 : 1)
  }, 3000)
}

process.on('SIGINT', finish)
