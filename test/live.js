// 本物のサーバーで、ボットが生活を始められるか調べる(サーバーを先に起動しておく)
//   HOST=127.0.0.1 PORT=19132 node test/live.js [秒数=300] [人数=2]
//
// テスト用のボット(TestA, TestB ...)を入れて、決めた時間だけ動かし、
// 「接続 → 木を切る → 作業台・木のつるはし → 石を掘る → 石のつるはし」
// のどこまで進んだかと、切断・死亡・サーバーからの警告を数える。
// ログだけでなく、ボットが team/名前.json に書く「サーバーから届いた持ち物」でも、
// 石のつるはしと丸石を本当に持っているかを確かめる。
// 全員が石のつるはしまで作れて、警告も切断もなければ合格。
//
// CONSOLE_FIFO=サーバーのコンソール(console.fifo)を渡すと、仲間どうしの受け渡しも調べる:
// TestB にだけパンを持たせ(give TestB bread 32)、TestA は食べ物が欲しいことにして(TEAM_TEST_NEED)、
// TestB が届けると決めたら TestA のそばへテレポートさせ(tp)、渡して TestA が拾うかを見る。
// COOP_DISTANCE=120 などにすると、tp はせず、最初に TestB を TestA から 120 ブロック離れた地面に移し
// (spreadplayers)、ふつうの地形を自分で歩いて届けられるかを見る。
//
// LONG=1 にすると、全員が石のつるはしまで作れても、決めた時間いっぱい動かす(長く動かしたときの切断・メモリを見る)。
//
// 注意: ボットは木を切り、石を掘り、近くのプレイヤーと動物を攻撃する。
// 人が遊んでいるワールドではなく、テスト用のワールドで使うこと。
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const seconds = Number(process.argv[2] || 300)
const count = Number(process.argv[3] || 2)
const root = path.join(__dirname, '..')
const names = Array.from({ length: count }, (_, i) => 'Test' + String.fromCharCode(65 + i))
// 様子のファイルは一時フォルダに書かせる(いつもの team/ を汚さない)
const teamDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'live-team-'))

const FIFO = process.env.CONSOLE_FIFO
// (人数が多いと、ほかの仲間どうしの受け渡しも起きるので、2人のとき(か COOP=1)だけ調べる)
const coop = !!FIFO && count >= 2 && (count === 2 || !!process.env.COOP)
const consoleCommand = cmd => fs.appendFileSync(FIFO, cmd + '\n')
let gaveBread = false
const walkDistance = Number(process.env.COOP_DISTANCE || 0)

const STEPS = [
  ['接続', /Minecraft: Bedrock/],
  ['木', /クラフト: \w+_planks/],
  ['木のつるはし', /クラフト: wooden_pickaxe/],
  ['石のつるはし', /クラフト: stone_pickaxe/]
]
const PROBLEMS = [
  ['遅れ', /処理が遅れた/], // 合格・不合格には使わない(重さの目安)
  ['警告', /packet_violation_warning/],
  ['切断', /🔌 切断/],
  ['死亡', /☠️/],
  ['避難', /🆘/], // 合格・不合格には使わない
  ['エラー', /TypeError|ReferenceError|RangeError|Unhandled/]
]

let finished = false
const results = names.map(name => ({ name, reached: -1, problems: {}, version: '', lines: [] }))
// start-bots.sh と同じく、3秒ずつずらして入る(一度に入ると、重いサーバーでは接続がタイムアウトする)
const children = []
names.forEach((name, i) => setTimeout(() => { if (!finished) children.push(start(name, i)) }, i * 3000))
function start(name, i) {
  const r = results[i]
  const child = spawn(process.execPath, ['bot.js'], {
    cwd: root,
    // OWNER を誰もいない名前にして、ほかの人のコマンドで動かないようにする
    // テスト用の名前どうしを仲間にする(お互いを攻撃せず、様子を伝え合う)
    // 受け渡しを調べるときは、TestA がずっと食べ物を欲しがるようにする
    env: { ...process.env, BOT_LANG_FIXED: 'ja', BOT_NAME: name, OWNER: '-', TEAM: names.join(','), TEAM_DIR: teamDir, DEBUG_PACKETS: 'packet_violation_warning', ...(coop && i === 0 ? { TEAM_TEST_NEED: 'food:6' } : {}) }
  })
  // 全部のログはファイルにも残す(不合格のときに原因を調べる)
  r.logFile = path.join(require('os').tmpdir(), `live-${name}.log`)
  const log = fs.createWriteStream(r.logFile)
  let buf = ''
  const onData = data => {
    log.write(data)
    buf += data
    const lines = buf.split('\n')
    buf = lines.pop()
    for (const line of lines) {
      if (finished) return // 止めるときのログは数えない
      r.lines.push(line)
      if (r.lines.length > 30) r.lines.shift()
      const v = /バージョン (\S+) で接続します/.exec(line)
      if (v) r.version = v[1]
      STEPS.forEach(([, re], step) => { if (re.test(line) && step > r.reached) r.reached = step })
      // 受け渡し: 入ったら TestB にパンを渡す。TestB が TestA に届けに行くか
      if (coop && name === names[1] && !gaveBread && /Minecraft: Bedrock/.test(line)) {
        gaveBread = true
        // 夜は届けに行かないので、昼にする(ワールドの時刻が変わる。テスト用のワールドで使うこと)
        setTimeout(() => {
          consoleCommand(`give ${names[1]} bread 32`)
          consoleCommand('time set day')
          // 遠くから歩いて届ける: TestA から離れた地面へ移す
          const a = statusOf(names[0])
          if (walkDistance && a) consoleCommand(`spreadplayers ${Math.round(a.pos.x + walkDistance)} ${Math.round(a.pos.z)} 0 4 ${names[1]}`)
        }, 5000)
      }
      // 受け渡しは TestA への分だけ見る(人数が多いと、ほかの仲間への受け渡しも起きる)
      if (new RegExp(`🤝 ${names[0]} に(\\S+)を届ける`).test(line) && !r.delivered) {
        r.delivered = line.replace(/^.*🤝 /, '')
        // 遠くまで歩くのは別の問題(地形しだいで時間がかかる)なので、近くまで連れて行って、渡すところと拾うところを調べる
        if (coop && !walkDistance && name === names[1]) consoleCommand(`tp ${names[1]} ${names[0]}`)
      }
      if (new RegExp(`🎁 ${names[0]} に渡した: \\S+ x\\d`).test(line)) r.handed = true
      if (new RegExp(`🤝 ${names[0]} への\\S+: ✅ 届いた`).test(line)) r.confirmed = true
      for (const [label, re] of PROBLEMS) if (re.test(line)) r.problems[label] = (r.problems[label] || 0) + 1
      const death = /☠️ 死因: death\.([\w.]+)(?: %entity\.(\w+)\.name)?/.exec(line)
      if (death) (r.causes = r.causes || []).push(death[2] ? `${death[2]}(${death[1].replace(/^attack\./, '')})` : death[1])
    }
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  return child
}

console.log(`🧪 ${names.join(', ')} を ${seconds} 秒動かします${coop ? '(受け渡しも調べる)' : ''}(${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 19132})`)
const last = STEPS.length - 1
// 受け渡しは、TestA の持ち物(ファイル)に食べ物が入るまで待つ
function statusOf(name) { try { return JSON.parse(fs.readFileSync(path.join(teamDir, name + '.json'), 'utf8')) } catch (_) { return null } }
const foodOf = name => statusOf(name)?.items?.food || 0
const allDone = () => results.every(r => r.reached === last) && (!coop || (results[1].confirmed && foodOf(names[0]) > 0))
const started = Date.now()
// 使っているメモリ(MB)の最初と最大を覚える(長く動かしたときに増え続けていないか)
const mem = {}
const timer = setInterval(() => {
  for (const name of names) {
    const st = statusOf(name)
    if (!st?.mem) continue
    const m = mem[name] || (mem[name] = { first: st.mem, max: 0, at: Date.now() })
    m.max = Math.max(m.max, st.mem)
    m.last = st.mem
  }
  if (!process.env.LONG && allDone() || Date.now() - started > seconds * 1000) finish()
}, 1000)

function finish() {
  if (finished) return
  finished = true
  clearInterval(timer)
  // 持ち物のファイルが書き変わるのを待ってから止める
  setTimeout(stop, 6000)
}

function stop() {
  // サーバーから届いた持ち物(ボットが5秒ごとに書くファイル)
  for (const r of results) {
    try { r.status = JSON.parse(fs.readFileSync(path.join(teamDir, r.name + '.json'), 'utf8')) } catch (_) { r.status = null }
  }
  for (const child of children) child.kill('SIGINT')
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL')
    // テスト用ボットの記録は消す
    for (const name of names) fs.rmSync(path.join(root, `state-${name}.json`), { force: true })
    fs.rmSync(teamDir, { recursive: true, force: true })
    let ok = true
    for (const r of results) {
      const problems = Object.entries(r.problems).map(([k, n]) => `${k}${n}回`).join(' ')
      const st = r.status
      const fresh = st && Date.now() - st.time < 15000
      const hasPickaxe = !!st?.tools?.includes('stone_pickaxe')
      // 前から持っていた(同じワールドで2回目)ときは、作るログが出なくても合格
      if (hasPickaxe && fresh) r.reached = last
      const hasStone = (st?.items?.stone || 0) > 0
      const passed = r.reached === last && fresh && hasPickaxe && !r.problems['警告'] && !r.problems['切断'] && !r.problems['エラー']
      if (!passed) ok = false
      const inv = st ? `持ち物: ${(st.tools || []).join(' ') || '道具なし'} / 丸石${st.items?.stone || 0} 木材${st.items?.planks || 0}${fresh ? '' : '(古い)'}` : '持ち物: 不明'
      const m = mem[r.name]
      const memo = m ? ` メモリ ${m.first}→${m.last}MB(最大${m.max})` : ''
      console.log(`${passed ? '✅' : '❌'} ${r.name} (${r.version || '?'}): ${r.reached >= 0 ? STEPS[r.reached][0] : '接続できない'}まで  ${inv}${hasStone ? '' : '(丸石なし)'} ${problems}${memo}`)
      if (!passed) console.log('   最後のログ:\n' + r.lines.slice(-8).map(l => '   | ' + l).join('\n') + `\n   (全部: ${r.logFile})`)
    }
    if (coop) {
      const [a, b] = results
      const food = a.status?.items?.food || 0
      const passed = !!b.delivered && b.handed && b.confirmed && food > 0
      if (!passed) ok = false
      console.log(`${passed ? '✅' : '❌'} 受け渡し${walkDistance ? `(${walkDistance}ブロック歩く)` : ''}: ${b.delivered ? `${b.name} が「${b.delivered}」` : '届けに行かなかった'}${b.handed ? ' → 渡した' : ''}${b.confirmed ? ' → 届いたのを確かめた' : ''} / ${a.name} の食べ物 ${food} 個`)
    }
    // 生き残り: 死因ごとの数。MAX_DEATHS を決めると、それより多く死んだら不合格
    const causes = {}
    for (const r of results) for (const c of r.causes || []) causes[c] = (causes[c] || 0) + 1
    const deaths = Object.values(causes).reduce((a, b) => a + b, 0)
    const maxDeaths = process.env.MAX_DEATHS !== undefined ? Number(process.env.MAX_DEATHS) : null
    const alive = maxDeaths === null || deaths <= maxDeaths
    if (!alive) ok = false
    console.log(`${alive ? '✅' : '❌'} 死亡 ${deaths}回${maxDeaths === null ? '' : `(${maxDeaths}回まで)`}  ${Object.entries(causes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(' / ')}`)
    console.log(ok ? `✅ 合格(${Math.round((Date.now() - started) / 1000)} 秒)` : '❌ 不合格')
    process.exit(ok ? 0 : 1)
  }, 3000)
}

process.on('SIGINT', finish)
