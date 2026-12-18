// 瀕死(体力7)でスケルトンに狙われたとき、戦わずに隠れて生き残れるか調べる(テスト用のワールドで使うこと)
//   CONSOLE_FIFO=サーバーの console.fifo PORT=19140 node test/emergency.js [秒数=60] [場所=box|dig]
//
// box: 空の上(x=1000,z=1000,y=200)のガラスの台(掘れない)に置く → ブロックで囲って隠れれば合格
// dig: 台の上に土を4段積んでおく(掘れる) → 穴を掘ってこもれば合格
// どちらも、死なず、🆘 のあとで矢に当たらなければ合格。
// 注意: ワールドに台を作り、Mob を出す。人が遊んでいるワールドでは使わないこと。
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const seconds = Number(process.argv[2] || 60)
const mode = process.argv[3] || 'box'
const FIFO = process.env.CONSOLE_FIFO
if (!FIFO) {
  console.log('CONSOLE_FIFO にサーバーのコンソール(console.fifo)を指定してください')
  process.exit(2)
}
const root = path.join(__dirname, '..')
const consoleCommand = cmd => fs.appendFileSync(FIFO, cmd + '\n')
const X = 1000
const Y = 200
const Z = 1000
const top = mode === 'dig' ? Y + 4 : Y // 立つ高さ

const env = { ...process.env, BOT_NAME: 'TestA', OWNER: '-', TEAM: 'TestA', TEAM_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'emergency-team-')), DEBUG: '1' }
fs.rmSync(path.join(root, 'state-TestA.json'), { force: true })
consoleCommand(`tickingarea add circle ${X} ${Y} ${Z} 2 bot_emergency_test`)
const child = spawn(process.execPath, ['bot.js'], { cwd: root, env })
const logFile = path.join(os.tmpdir(), 'emergency-TestA.log')
const log = fs.createWriteStream(logFile)
const out = { spawned: false, prepared: 0, sos: false, hidden: false, died: false, hurtAfter: 0, lines: [] }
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
    if (out.prepared <= 0) continue
    if (/🆘/.test(line)) out.sos = true
    if (/🧱 ここは掘れない|🕳️/.test(line)) out.hidden = true
    if (/☠️/.test(line)) out.died = true
    if (/💔/.test(line) && out.sos && out.hidden) out.hurtAfter++
  }
}
child.stdout.on('data', onData)
child.stderr.on('data', onData)

const started = Date.now()
const timer = setInterval(() => {
  if (out.spawned && !out.prepared) {
    out.prepared = -1
    // チャンクが読み込まれてから台を作り、台ができてから連れて行く
    // (読み込みが間に合わないと台ができないので、少しあけて2回作る)
    const build = () => {
      consoleCommand('time set 6000')
      consoleCommand(`fill ${X - 8} ${Y - 1} ${Z - 8} ${X + 8} ${Y + 6} ${Z + 8} air`)
      consoleCommand(`fill ${X - 8} ${Y - 1} ${Z - 8} ${X + 8} ${Y - 1} ${Z + 8} glass`)
      if (mode === 'dig') consoleCommand(`fill ${X - 3} ${Y} ${Z - 3} ${X + 3} ${Y + 3} ${Z + 3} dirt`)
      consoleCommand(`kill @e[type=skeleton,x=${X},y=${Y},z=${Z},r=30]`)
    }
    setTimeout(build, 3000)
    setTimeout(() => {
      build()
      setTimeout(() => {
        consoleCommand(`tp TestA ${X} ${top} ${Z}`)
        consoleCommand('clear TestA')
        consoleCommand('give TestA stone_sword')
        consoleCommand('give TestA stone_pickaxe')
        consoleCommand('give TestA cobblestone 32')
        consoleCommand('effect TestA instant_health 1 10')
        setTimeout(() => {
          out.prepared = Date.now() // 体力を減らすとすぐ 🆘 が出るので、その前から見る
          consoleCommand('damage TestA 13')
          consoleCommand(`summon skeleton ${X} ${Y} ${Z + 7}`)
          setTimeout(() => {
            consoleCommand(`replaceitem entity @e[type=skeleton,x=${X},y=${Y},z=${Z + 7},r=3] slot.armor.head 0 leather_helmet`)
            console.log(`🏹 体力7にして、スケルトンを出した(${mode === 'box' ? 'ガラスの台: 掘れない' : '土の台: 掘れる'})`)
          }, 500)
        }, 4000)
      }, 3000)
    }, 6000)
  }
  if (Date.now() - started > seconds * 1000) finish()
}, 1000)

function finish() {
  if (finished) return
  finished = true
  clearInterval(timer)
  consoleCommand(`kill @e[type=skeleton,x=${X},y=${Y},z=${Z},r=40]`)
  // 空の上に残したまま終わると、次に入ったときに落ちて死ぬので、スポーン地点に戻しておく
  consoleCommand('kill TestA')
  consoleCommand(`fill ${X - 8} ${Y - 1} ${Z - 8} ${X + 8} ${Y + 6} ${Z + 8} air`)
  consoleCommand('effect TestA instant_health 1 10')
  consoleCommand('tickingarea remove bot_emergency_test')
  child.kill('SIGINT')
  setTimeout(() => {
    child.kill('SIGKILL')
    fs.rmSync(path.join(root, 'state-TestA.json'), { force: true })
    fs.rmSync(env.TEAM_DIR, { recursive: true, force: true })
    const ok = out.prepared > 0 && out.sos && out.hidden && !out.died && out.hurtAfter === 0
    console.log(`${out.sos ? '✅ 🆘 避難した' : '❌ 避難しなかった'}  ${out.hidden ? '✅ 隠れた' : '❌ 隠れられなかった'}  ${out.died ? '❌ 死んだ' : '✅ 生きている'}  隠れたあとの被害 ${out.hurtAfter} 回`)
    if (!ok) console.log('   最後のログ:\n' + out.lines.slice(-10).map(l => '   | ' + l).join('\n') + `\n   (全部: ${logFile})`)
    console.log(ok ? '✅ 合格' : '❌ 不合格')
    process.exit(ok ? 0 : 1)
  }, 3000)
}

process.on('SIGINT', finish)
