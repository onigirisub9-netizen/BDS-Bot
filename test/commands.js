// コマンドの整理(2026-11): セレクタ・座標の読み方・やることの列
const assert = require('assert')
const selector = require('../src/core/selector')
const { parseXyz, splitArgs } = require('../src/core/commands')
const { Todo } = require('../src/core/todo')

const ok = (name, fn) => { fn(); console.log('✅ ' + name) }
console.log = (log => (...a) => { if (String(a[0]).startsWith('✅')) log(...a) })(console.log)

const bot = {
  username: 'Bot', pos: { x: 0, y: 64, z: 0 },
  online: new Set(['Bot', 'Steve', 'Alex', 'Far Away']),
  entities: new Map([
    ['1', { id: '1', type: 'player', name: 'Steve', pos: { x: 3, y: 64, z: 0 } }],
    ['2', { id: '2', type: 'player', name: 'Alex', pos: { x: 30, y: 64, z: 0 } }],
    ['3', { id: '3', type: 'mob', name: 'zombie', pos: { x: 5, y: 64, z: 0 } }]
  ]),
  say: () => {}
}

ok('名前・空白のある名前(見えていなくてもオンラインなら)', () => {
  assert.deepStrictEqual(selector.resolve(bot, 'steve').map(e => e.name), ['Steve'])
  assert.deepStrictEqual(selector.resolve(bot, '"Far Away"').map(e => e.name), ['Far Away'])
  assert.deepStrictEqual(selector.resolve(bot, 'Far_Away', { onlyVisible: true }), [])
})
ok('@a @p @e @s と条件', () => {
  assert.deepStrictEqual(selector.resolve(bot, '@a').map(e => e.name).sort(), ['Alex', 'Far Away', 'Steve'])
  assert.deepStrictEqual(selector.resolve(bot, '@p').map(e => e.name), ['Steve'])
  assert.deepStrictEqual(selector.resolve(bot, '@a[r=10]').map(e => e.name), ['Steve'])
  assert.deepStrictEqual(selector.resolve(bot, '@e[type=minecraft:zombie]').map(e => e.name), ['zombie'])
  assert.deepStrictEqual(selector.resolve(bot, '@e[type=!player,distance=..10]').map(e => e.name), ['zombie'])
  assert.deepStrictEqual(selector.resolve(bot, '@a[name=!Steve,limit=1]').map(e => e.name), ['Alex'])
  assert.ok(selector.resolve(bot, '@s')[0].self)
  assert.deepStrictEqual(selector.resolve(bot, '@e[type=zombie]', { players: true }), [])
})
ok('座標(x y z・~ は bot の位置から・小数)', () => {
  assert.deepStrictEqual(parseXyz(['10', '64', '-5.5'], bot.pos), { x: 10, y: 64, z: -5.5 })
  assert.deepStrictEqual(parseXyz(['~', '~1', '~-3'], bot.pos), { x: 0, y: 65, z: -3 })
  assert.strictEqual(parseXyz(['10', '64'], bot.pos), null)
  assert.strictEqual(parseXyz(['Steve'], bot.pos), null)
})
ok('"…" でくくった文は1つ', () => {
  assert.deepStrictEqual(splitArgs('tell "Far Away" hello world'), ['tell', 'Far Away', 'hello', 'world'])
})
ok('やることは順番に1つずつ・!stop で全部消える', () => {
  const todo = new Todo(bot)
  const done = []
  let n = 0
  todo.add({ label: 'A', start: () => done.push('startA'), step: () => ++n >= 2, end: () => done.push('endA') })
  todo.add({ label: 'B', start: () => done.push('startB'), step: () => false, end: () => done.push('endB') })
  todo.add({ label: 'C', start: () => done.push('startC') })
  todo.tick(); todo.tick(); todo.tick()
  assert.deepStrictEqual(done, ['startA', 'endA', 'startB'])
  assert.deepStrictEqual(todo.labels(), ['▶ B', '1. C'])
  const r = todo.clear()
  assert.deepStrictEqual(r, { current: 'B', cleared: 1 })
  assert.ok(!todo.busy())
  assert.deepStrictEqual(done, ['startA', 'endA', 'startB', 'endB'])
})
ok('移動(!go・!come)は新しい行き先が前の行き先に代わる(ほかのやることは残す)', () => {
  const todo = new Todo(bot)
  const done = []
  const move = l => ({ label: l, move: true, start: () => done.push('start' + l), step: () => false, end: () => done.push('end' + l) })
  todo.add(move('A'))                     // 行けない所へ向かい続ける(終わらない)
  todo.tick()
  todo.add({ label: 'P', start: () => done.push('startP'), step: () => false, end: () => done.push('endP') })
  todo.add(move('B'))                     // 行き先を変える: A をやめて B をすぐ始める
  assert.deepStrictEqual(done, ['startA', 'endA'])
  assert.deepStrictEqual(todo.labels(), ['1. B', '2. P'])
  todo.tick()
  assert.deepStrictEqual(todo.labels(), ['▶ B', '1. P'])
  todo.add(move('C'))
  todo.tick()
  assert.deepStrictEqual(done, ['startA', 'endA', 'startB', 'endB', 'startC'])
  // 移動でないことの最中は割り込まない。並んでいた移動だけ新しいのに代わる
  todo.clear()
  todo.add({ label: 'P', start: () => {}, step: () => false })
  todo.tick()
  todo.add(move('D')); todo.add(move('E'))
  assert.deepStrictEqual(todo.labels(), ['▶ P', '1. E'])
})
ok('!help で一覧を言う', () => {
  const { Commands, HELP } = require('../src/core/commands')
  const said = []
  const c = new Commands({ ...bot, say: m => said.push(m) })
  assert.strictEqual(c.handle('Steve', '!help'), true)
  assert.ok(said[0].includes('!help') && HELP.every(h => said[0].includes(h)))
})
console.log('✅ コマンドの整理 OK')
