// アプリから動かす部分(src/app): チャット欄の命令・設定の保存・送る前の文・オウム返し・攻撃の判断・定期の仕事
// 偽物の bot を使う。設定は一時フォルダに書く
const os = require('os')
const fs = require('fs')
const path = require('path')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'app-test-'))
process.env.BOT_LANG_FIXED = 'ja'
const assert = require('assert')
const { createApp } = require('../src/app')
const { withTarget, normalizeSpec } = require('../src/app/targets')

const said = []
const commands = []
const logs = []
const fakeBot = {
  spawned: true, spawnedAt: Date.now() - 60000, client: {}, online: new Set(['Me', 'Alice', 'Bob', 'Mikan']),
  chat(m) { said.push(app.decorateChat(m)); app.afterChat(said[said.length - 1]) },
  runCommand(c) { commands.push(c) },
  commands: { handle: (sender, text) => text === '!状態' },
  rejoin(why) { logs.push('rejoin ' + why) }
}
const origLog = console.log
console.log = (...a) => logs.push(a.join(' '))
const app = createApp({ username: 'Tester', getBot: () => fakeBot, isSelf: n => n === 'Me', isOwner: n => n === 'Boss', team: ['Mikan'], owners: ['Boss'] })

let ok = 0
const check = (label, fn) => { fn(); ok++; origLog(`✅ ${label}`) }
const last = () => logs[logs.length - 1]

check('相手の名前の入れ方', () => {
  assert.strictEqual(withTarget('/w やあ', 'A B'), '/w "A B" やあ')
  assert.strictEqual(withTarget('me やあ', 'Bob'), '/me Bob やあ')
  assert.strictEqual(withTarget('/give {name} dirt', 'Bob'), '/give Bob dirt')
  assert.strictEqual(normalizeSpec('spawn'), '/spawn')
  assert.strictEqual(normalizeSpec('all /w hi'), 'all /w hi')
})
check('自由チャットはそのまま言う・{random} は自分と仲間以外の名前', () => {
  app.handle('こんにちは')
  app.handle('{random} やあ')
  assert.strictEqual(said[0], 'こんにちは')
  assert.match(said[1], /^(Alice|Bob) やあ$/)
})
check('!cmd /コマンド はコマンドを打つ', () => { app.handle('!cmd /spawn'); assert.strictEqual(commands.pop(), '/spawn') })
check('! のコマンドは持ち主が言ったのと同じ・知らないものは知らせる', () => {
  app.handle('!状態'); assert(!/わからない/.test(last()))
  app.handle('!なにか'); assert.match(last(), /わからないコマンド/)
})
check('suffix: オンで送る前に英数字が付き、設定がファイルに残る', () => {
  app.handle('!cmd suffix 5')
  assert.match(app.decorateChat('やあ'), /^やあ [a-z0-9]{5}$/)
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(process.env.BOT_DATA_DIR, 'suffix-Tester.json'))), { on: true, length: 5 })
  app.handle('!cmd suffix off')
  assert.strictEqual(app.decorateChat('やあ'), 'やあ')
})
check('attack: 半径の中のプレイヤー・敵だけ。持ち主・仲間・クリーパーは狙わない。オフなら決めない', () => {
  app.handle('!cmd attack on 8')
  const p = name => ({ name, type: 'player' })
  assert.strictEqual(app.wantsTarget(p('Alice'), 'player', 5), true)
  assert.strictEqual(app.wantsTarget(p('Boss'), 'player', 5), false)
  assert.strictEqual(app.wantsTarget(p('Mikan'), 'player', 5), false)
  assert.strictEqual(app.wantsTarget({ name: 'zombie' }, 'hostile', 5), true)
  assert.strictEqual(app.wantsTarget({ name: 'creeper' }, 'hostile', 5), undefined)
  assert.strictEqual(app.wantsTarget(p('Alice'), 'player', 20), undefined)
  assert.strictEqual(app.attackReach(7), true)
  app.handle('!cmd attack off')
  assert.strictEqual(app.wantsTarget(p('Alice'), 'player', 5), undefined)
})
check('echo: オンにして、Alice・仲間・自分の発言を流す(結果は最後に確かめる)', () => {
  app.handle('!cmd echo on')
  app.onIncoming('Alice', 'まねして')
  app.onIncoming('Mikan', '仲間の発言')
  app.onIncoming('Me', '自分の発言')
})
check('loop: 3秒より短いと断る・登録と一覧・stop で消える', () => {
  app.handle('!cmd loop 1 はやい'); assert.match(last(), /3秒から/)
  app.handle('!cmd loop 5 くり返し'); assert.match(last(), /1個/)
  app.handle('!cmd stop'); app.handle('!cmd loop'); assert.match(last(), /0個/)
})
check('auto / every: 登録すると、入ったときに打つ。clear で全部消える', () => {
  app.handle('!cmd auto spawn')
  app.handle('!cmd every 10 all /w やあ')
  assert.match(last(), /10分ごと all \/w やあ/)
  app.handle('!cmd clear')
  app.handle('!cmd auto'); assert.match(last(), /0個/)
  app.handle('!cmd every'); assert.match(last(), /0個/)
})
check('autochat: オフにすると bot が自分から話さない・オンで戻る', () => {
  app.handle('!cmd autochat off'); assert.strictEqual(app.allowSay(), false); assert.match(last(), /オフ/)
  app.handle('!cmd autochat on'); assert.strictEqual(app.allowSay(), true)
})
check('チャット オフ: 呼ばれたら体で反応する(向く・手をふる)。オンのとき・見えないとき・連続のとき・戦い中・部分一致ではしない', () => {
  const mr = require('../src/core/mention-reaction')
  const base = { chatOff: true, named: true, visible: true, busy: false, lastAt: 0, globalLastAt: 0, now: 100000 }
  assert.deepStrictEqual(mr.decide(base), { react: true, why: 'ok' })
  assert.strictEqual(mr.decide({ ...base, chatOff: false }).why, 'chat-on', 'チャットがオンなら、ふつうの返事に任せる')
  assert.strictEqual(mr.decide({ ...base, visible: false }).why, 'not-visible', '見えない人には反応しない')
  assert.strictEqual(mr.decide({ ...base, busy: true }).why, 'busy', '戦い・寝ている・死んでいるときは反応しない')
  assert.strictEqual(mr.decide({ ...base, named: false }).why, 'not-named')
  assert.strictEqual(mr.decide({ ...base, lastAt: 100000 - 5000 }).why, 'cooldown', '同じ人は15秒以内に反応しない')
  assert.strictEqual(mr.decide({ ...base, lastAt: 100000 - mr.COOLDOWN_MS }).react, true, '15秒たてばまた反応する')
  assert.strictEqual(mr.decide({ ...base, globalLastAt: 100000 - 2000 }).why, 'global-cooldown', '大勢が一度に呼んでも、全体で5秒に1回')
  assert.strictEqual(mr.decide({ ...base, globalLastAt: 100000 - mr.GLOBAL_COOLDOWN_MS }).react, true)
  assert.ok(mr.SWING_AT_MS.length === 2 && mr.SWING_AT_MS.every(ms => ms > 0 && ms < 2000), '手をふるのは2回・2秒以内')
  // 名前の当て方: 言葉として入っているときだけ(Alex を呼んだ文で Alexander は当てない)
  const hit = (m, n = ['Alex']) => mr.mentionsByName(m, n)
  assert.ok(hit('@Alex こんにちは') && hit('hey alex!') && hit('Alexさん') && hit('alex') && hit('(Alex)'))
  assert.ok(!hit('Alexander は?') && !hit('Alex_2 いる?') && !hit('xAlex') && !hit('いない'))
  assert.ok(hit('TestQ こんにちは', ['TestQ', null, 'ab']) && !hit('ab', ['ab']), '3文字未満の名前では当てない(bot.js の mentionsMe と同じ)')
  assert.ok(hit('äbc を呼んだ', ['ÄBC']) && hit('ÄBCさん', ['äbc']), 'ASCII 以外の名前も、大文字小文字を見ずに当てる')
  assert.ok(hit('a.b を呼んだ', ['a.b']) && !hit('axb', ['a.b']), '名前の記号は文字として扱う')
})
check('チャット オフ: 発言も /tell・/say なども全部止める・/login などは止めない', () => {
  const gate = require('../src/core/chat-gate')
  const off = { allowSay: () => false }, on = { allowSay: () => true }
  assert.strictEqual(gate.chatOff({}, off), true); assert.strictEqual(gate.chatOff({}, on), false); assert.strictEqual(gate.chatOff({ CHAT: '0' }, on), true)
  for (const c of ['/tell Steve hi', '/msg "A B" yo', '/w x y', '/say hello', '/me waves', 'tell Steve hi', '/tellraw @a {}', '/r ok'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  for (const c of ['/execute as @s run say hi', '/execute at @p run tell Steve yo', ' /say hi', '/ say hi', '/Say hi', '/WHISPER a b'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  assert.strictEqual(gate.isChatCommand('/execute as @s run tp ~ ~1 ~'), false)
  assert.strictEqual(gate.maskSecret('/login himitsu123'), '/login ***')
  assert.strictEqual(gate.maskSecret('/register a b'), '/register ***')
  assert.strictEqual(gate.maskSecret('こんにちは'), 'こんにちは')
  assert.strictEqual(gate.maskSecret('/register pass\npass'), '/register ***', '改行のあとが残った')
  for (const c of ['/minecraft:say hi', '/execute @a ~ ~ ~ say hi', '/execute as @s run / say hi', '/pc hi', '/mail send Steve hi'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  for (const c of ['/teammsg hi', '/tm hi', '/execute as @s at @s run execute at @p run say hi', '/execute @a ~ ~ ~ detect ~ ~-1 ~ stone 0 say hi'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  // 止めすぎない: /execute の中の引数(スコアの名前 say・m など)は発言ではない(Gemini・Codex の指摘)
  for (const c of ['/execute as @s run scoreboard players set @s say 1', '/execute as @s run scoreboard players add @s m 1', '/execute as @a[name="t m"] run tp @s ~ ~1 ~', '/execute @a ~ ~ ~ tp @s ~ ~1 ~'])
    assert.strictEqual(gate.isChatCommand(c), false, c)
  // 4回目のレビュー(Gemini・Codex): 名前が run・as のとき・深い入れ子・単引用符
  for (const c of ['/execute as run run say hi', '/execute as ~ ~ ~ say hi', "/execute if entity @e[nbt={Tags:['a\"b']}] run say hi", '/execute as @s run '.repeat(12) + 'say hi'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  assert.strictEqual(gate.isChatCommand('/t spawn'), false, '/t(Towny)を止めた')
  // 5回目のレビュー: 詰めた座標・単語の中の '・新しい書き方の引数を昔の書き方と間違えない
  for (const c of ['/execute @a ~~~ say hi', '/execute @a ~1~-1~ say hi', '/execute @a ~~~ detect ~~-1~ stone 0 say hi', "/execute as don't run say hi"])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  for (const c of ['/execute as @s run function say', '/execute as @s positioned as say run tp @s ~ ~1 ~'])
    assert.strictEqual(gate.isChatCommand(c), false, c)
  assert.strictEqual(gate.chatOff(undefined, { allowSay: () => true }), false)
  // 6回目のレビュー: 遅くならない・長い /login を漏らさない・セレクターの中の引用符・小数の座標
  const t0 = Date.now()
  gate.isChatCommand('/execute @a ' + '1'.repeat(60) + '! say hi'); gate.isChatCommand('/execute @a ' + '~1'.repeat(30) + 'x say hi')
  assert.ok(Date.now() - t0 < 2000, `座標の読み取りが遅い(${Date.now() - t0}ms。直す前は 60秒以上)`)
  assert.ok(!gate.maskSecret('/login secret' + ' '.repeat(25000)).includes('secret'), '長い /login で合言葉が出た')
  for (const c of ['/execute if entity @e[tag="["] run say hi', '/execute as @e[name="foo[ bar"] run say hi', '/execute @a .5 64 -.5 say hi'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  assert.strictEqual(gate.isChatCommand('/execute-custom ' + 'x'.repeat(30000)), false)
  // 7回目のレビュー(Codex): 長い座標・= のあとの空白・長い先頭の単語
  for (const c of ['/execute @a ' + '0'.repeat(64) + '1 ~ ~ say hi', '/execute as @e[name= "foo[ bar"] run say hi'])
    assert.strictEqual(gate.isChatCommand(c), true, c)
  const t1 = Date.now(); gate.maskSecret('a'.repeat(10000) + ' login'.repeat(1600)); assert.ok(Date.now() - t1 < 2000, `maskSecret が遅い(${Date.now() - t1}ms)`)
  assert.strictEqual(gate.isChatCommand('/execute if data storage demo:data foo."a[b" run say hi'), true)
  assert.strictEqual(gate.isChatCommand('/execute ' + 'x'.repeat(30000)), true)
  assert.strictEqual(gate.maskSecret('/execute as run run login secret'), '/execute as run run login ***')
  assert.strictEqual(gate.maskSecret('/execute run '.repeat(5000) + 'say hi').length > 0, true, '深い入れ子で落ちた')
  assert.strictEqual(gate.isChatCommand('/execute run '.repeat(5000) + 'say hi'), true)
  assert.strictEqual(gate.maskSecret('/unregister pw'), '/unregister ***')
  assert.strictEqual(gate.maskSecret('/execute as @s run login himitsu'), '/execute as @s run login ***')
  assert.strictEqual(gate.maskSecret('/time set day'), '/time set day')
  for (const c of ['/execute as @e[name="go run say hi"] run tp @s ~ ~1 ~', '/mail read', '/minecraft:time set day'])
    assert.strictEqual(gate.isChatCommand(c), false, c)
  for (const c of ['/login pass', '/server survival', '/spawn', '/register a a', '/warp x', '/time set day', '/tpa Steve', '/team list'])
    assert.strictEqual(gate.isChatCommand(c), false, c)
})
check('repeat: 1回目はすぐ打つ(残りは間をあけて。数は最後に確かめる)', () => {
  const before = commands.length
  app.handle('!cmd repeat 3 50ms /me やあ')
  assert.strictEqual(commands.length, before + 1)
})
check('\\!… はコマンドにせず、そのまま言う', () => {
  app.handle('\\!cmd /me そのまま')
  assert.strictEqual(said[said.length - 1], '!cmd /me そのまま')
})
check('入っていないときは送れない・!rejoin は入っていなくても使える', () => {
  fakeBot.spawned = false
  app.handle('やあ'); assert.match(last(), /まだサーバーに入っていない/)
  app.handle('!cmd scan'); assert.match(last(), /まだサーバーに入っていない/)
  app.handle('!rejoin'); assert(logs.includes('rejoin アプリから'))
  fakeBot.spawned = true
})

// オウム返しは 0.1 秒後に言うので、待ってから確かめる
setTimeout(() => {
  console.log = origLog
  // repeat 3 回は全部打った
  const meCount = commands.filter(c => c === '/me やあ').length
  assert.strictEqual(meCount, 3, `repeat の回数 ${meCount}`)
  // stop で途中で止まる
  console.log = (...a) => logs.push(a.join(' '))
  app.handle('!cmd repeat 100 50ms /me ずっと')
  app.handle('!cmd stop')
  console.log = origLog
  assert(logs.some(l => /続けて打つのをやめた/.test(l)))
  console.log('✅ repeat: 3回打った・stop で止まる')
  const echoed = said.filter(s => /まねして|仲間の発言|自分の発言/.test(s))
  assert.deepStrictEqual(echoed, ['まねして'])
  console.log('✅ echo: Alice の発言だけをまねた(仲間・自分はまねない)')
  console.log(`✅ アプリの部分 ${ok + 1} 件 OK`)
  process.exit(0)
}, 300)
