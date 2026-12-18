// 穴の底から出て、離れた仲間に物を届けられるか調べる(テスト用のワールドで使うこと)
//   CONSOLE_FIFO=サーバーの console.fifo PORT=19140 node test/pit.js [秒数=240] [深さ=3] [距離=30] [ブロック=0]
//
// 平らなワールド(level-type=FLAT、地面は y=-61)で、(0,0) のまわりに土の台を積み、
// まん中に深さ「深さ」の穴をあける。TestA を穴の底に入れてパンを持たせ、
// 「距離」ブロック先の TestB が食べ物を欲しがる(TEAM_TEST_NEED)。
// TestA が自分で穴から出て、歩いて届け、TestB が拾えば合格。
// 距離を8より小さくすると、TestB は台の上(穴のふちより上)に立つ(穴から上へ登らないと届けられない)。
// ブロック=16 などにすると、TestA に土も持たせる(柱を立てて登れる)。
//
// 注意: ワールドの地形・時刻・持ち物をコマンドで書き換える。人が遊んでいるワールドでは使わないこと。
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const seconds = Number(process.argv[2] || 240)
const depth = Number(process.argv[3] || 3)
const distance = Number(process.argv[4] || 30)
const blocks = Number(process.argv[5] || 0)
const FIFO = process.env.CONSOLE_FIFO
if (!FIFO) {
  console.log('CONSOLE_FIFO にサーバーのコンソール(console.fifo)を指定してください')
  process.exit(2)
}
const root = path.join(__dirname, '..')
const names = ['TestA', 'TestB']
const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-team-'))
const consoleCommand = cmd => fs.appendFileSync(FIFO, cmd + '\n')

const GROUND = -60 // 平らなワールドで立つ高さ
const top = GROUND + depth // 台の上に立つ高さ
const onTop = distance < 8 // TestB を台の上に置く
const bPos = onTop ? `${distance} ${top} 0` : `${distance} ${GROUND} 0`

let finished = false
let prepared = false
const started = Date.now()
const state = names.map(name => ({ name, spawned: false, corrections: 0, lastCorrection: null, logFile: path.join(os.tmpdir(), `pit-${name}.log`), lines: [] }))
const out = { delivered: false, handed: false, leftPit: 0 }

const children = names.map((name, i) => {
  const s = state[i]
  const env = { ...process.env, BOT_NAME: name, OWNER: '-', TEAM: names.join(','), TEAM_DIR: teamDir, DEBUG: '1' }
  if (name === 'TestB') env.TEAM_TEST_NEED = 'food:6'
  const child = spawn(process.execPath, ['bot.js'], { cwd: root, env })
  const log = fs.createWriteStream(s.logFile)
  let buf = ''
  const onData = data => {
    log.write(data)
    buf += data
    const lines = buf.split('\n')
    buf = lines.pop()
    for (const line of lines) {
      if (finished) return
      s.lines.push(line)
      if (s.lines.length > 30) s.lines.shift()
      if (/Minecraft: Bedrock/.test(line)) s.spawned = true
      if (/\[debug\] 補正/.test(line)) s.corrections++
      if (name === 'TestA' && /🤝 (\S+) に(\S+)を届ける/.test(line)) out.delivered = true
      if (name === 'TestA' && /🎁 \S+ に渡した: \S+ x\d/.test(line)) out.handed = true
      if (name === 'TestA' && /🤝 TestB への食べ物: ✅ 届いた/.test(line)) out.confirmed = true
      if (name === 'TestA') {
        const m = /\[debug\] pos=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(line)
        if (m && prepared > 0 && !out.leftPit && (Number(m[2]) >= top - 0.1 || Math.hypot(Number(m[1]), Number(m[3])) > 9)) out.leftPit = Math.round((Date.now() - prepared) / 1000)
      }
    }
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  return child
})

console.log(`🧪 深さ${depth}の穴から ${distance} ブロック先へ届ける(${blocks ? `土${blocks}個あり` : 'ブロックなし'}、${seconds} 秒まで)`)

function prepare() {
  const r = 8
  const cmds = [
    'time set day',
    'gamerule dodaylightcycle false',
    'gamerule domobspawning false',
    // 台と穴(高さ GROUND .. top-1 を土で埋めて、まん中 3x3 をくり抜く)
    `fill ${-r} ${GROUND} ${-r} ${r} ${top - 1} ${r} dirt`,
    `fill -1 ${GROUND} -1 1 ${top - 1} 1 air`,
    // 届け先のあたりはふつうの地面にする(前のテストの残りを消す)
    ...(onTop ? [] : [`fill ${distance - 3} ${GROUND} -3 ${distance + 3} ${GROUND + 3} 3 air`]),
    `clear TestA`, `clear TestB`,
    `tp TestA 0 ${GROUND} 0`,
    `tp TestB ${bPos}`,
    `give TestA bread 32`
  ]
  if (blocks) cmds.push(`give TestA dirt ${blocks}`)
  for (const c of cmds) consoleCommand(c)
  prepared = Date.now()
  console.log('⛏️ 穴を作って TestA を入れた')
}

const foodOf = name => { try { return JSON.parse(fs.readFileSync(path.join(teamDir, name + '.json'), 'utf8')).items.food || 0 } catch (_) { return 0 } }

const timer = setInterval(() => {
  if (!prepared && state.every(s => s.spawned)) {
    // チャンクが届くのを少し待ってから
    prepared = -1
    setTimeout(() => { // tp 先のチャンクを先に読み込ませる
      consoleCommand(`tp TestA 0 ${top + 2} 0`)
      consoleCommand(`tp TestB ${distance} ${GROUND + 8} 0`)
      setTimeout(prepare, 4000)
    }, 6000)
  }
  if (prepared > 0 && out.confirmed && foodOf('TestB') > 0) finish()
  // 台の上に置いたときは、TestB が歩いて行かないよう、時々元の場所に戻す
  if (onTop && prepared > 0 && !out.handed && Math.floor((Date.now() - prepared) / 1000) % 5 === 0) consoleCommand(`tp TestB ${bPos}`)
  if (Date.now() - started > seconds * 1000) finish()
}, 1000)

function finish() {
  if (finished) return
  finished = true
  clearInterval(timer)
  setTimeout(stop, 6000)
}

function stop() {
  const food = foodOf('TestB')
  for (const c of children) c.kill('SIGINT')
  setTimeout(() => {
    for (const c of children) c.kill('SIGKILL')
    for (const name of names) fs.rmSync(path.join(root, `state-${name}.json`), { force: true })
    fs.rmSync(teamDir, { recursive: true, force: true })
    const a = state[0]
    const ok = out.handed && food > 0
    console.log(`${out.leftPit ? '✅' : '❌'} 穴から出た${out.leftPit ? `(${out.leftPit} 秒)` : '(出られなかった)'}  位置の補正 ${a.corrections} 回`)
    console.log(`${out.delivered ? '✅' : '❌'} 届けると決めた  ${out.handed ? '✅ 渡した' : '❌ 渡せなかった'}  TestB の食べ物 ${food} 個  ${out.confirmed ? '✅ 届いたのを TestA が確かめた' : '(届いたかの確認はまだ)'}`)
    if (!ok) console.log('   TestA の最後のログ:\n' + a.lines.slice(-10).map(l => '   | ' + l).join('\n') + `\n   (全部: ${a.logFile})`)
    console.log(ok ? `✅ 合格(${Math.round((Date.now() - prepared) / 1000)} 秒)` : '❌ 不合格')
    process.exit(ok ? 0 : 1)
  }, 3000)
}

process.on('SIGINT', finish)
