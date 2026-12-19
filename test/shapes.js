// 形の計算(shapes.js)の試験
const assert = require('assert')
const s = require('../src/core/shapes')
const build = (args, yaw = 0) => s.buildBlocks(s.parseShape(args), { x: 0.5, y: 64, z: 0.5 }, yaw)
const n = args => build(args).blocks.length

assert.strictEqual(n(['wall', 'stone', '5', '3']), 15)
assert.strictEqual(n(['floor', 'stone', '4', '6']), 24)
assert.strictEqual(n(['cube', 'stone', '3', '3', '3']), 27)
assert.strictEqual(n(['cube', 'stone', '3', '3', '3', 'hollow']), 26)
assert.strictEqual(n(['line', 'stone']), 8)
assert.ok(n(['sphere', 'glass', '5', 'hollow']) < n(['sphere', 'glass', '5']))
assert.ok(n(['dome', 'glass', '5']) < n(['sphere', 'glass', '5']))
// 同じ座標を2回置かない
const sp = build(['sphere', 'stone', '6']).blocks
assert.strictEqual(new Set(sp.map(b => b.x + ',' + b.y + ',' + b.z)).size, sp.length)
// 球は足元より下に埋まらない(いちばん下が足元の高さ)
assert.strictEqual(Math.min(...sp.map(b => b.y)), 64)
// 向き: 南(yaw 0)なら +z へ、西(yaw 90)なら -x へ伸びる
assert.deepStrictEqual(build(['line', 'stone', '3'], 0).blocks.map(b => [b.x, b.z]), [[0, 2], [0, 3], [0, 4]])
assert.deepStrictEqual(build(['line', 'stone', '3'], 90).blocks.map(b => [b.x, b.z]), [[-2, 0], [-3, 0], [-4, 0]])
// 日本語の形の名前
assert.strictEqual(s.parseShape(['球', 'glass', '3']).shape, 'sphere')
// まちがった入力
assert.ok(s.parseShape(['star', 'stone']).error)
assert.ok(s.parseShape(['wall', 'stone;say']).error)
assert.ok(s.parseShape(['wall', 'stone', '1', '2', '3']).error)
assert.ok(s.parseShape(['wall', 'stone', 'abc']).error)
// 大きすぎる形はすぐ断る(何百万個も数えない)
const t = Date.now()
assert.ok(build(['sphere', 'stone', '64']).error)
assert.ok(Date.now() - t < 1000)
// 混ぜる: 割合どおりに近く・同じ場所はいつも同じ
const mixed = build(['floor', 'stone,glass*3', '10', '10']).blocks
const glassN = mixed.filter(b => b.name === 'glass').length
assert.ok(glassN > 55 && glassN < 95, 'glass ' + glassN)
assert.deepStrictEqual(build(['floor', 'stone,glass*3', '10', '10']).blocks, mixed)
assert.ok(s.parseShape(['wall', 'stone,,glass']).error)
assert.ok(s.parseShape(['wall', 'stone*x']).error)
// 並べる: x3 で3つ・間を1マス空けて右へ
assert.strictEqual(n(['wall', 'stone', '2', '2', 'x3']), 12)
const arr = build(['line', 'stone', '1', 'x3']).blocks.map(b => b.x).sort((a, b) => a - b)
assert.deepStrictEqual(arr, [-4, -2, 0])
assert.strictEqual(new Set(build(['wall', 'stone', '1', '1', 'x3up']).blocks.map(b => b.y)).size, 3)
// ミラー: 壁は左にも・球は後ろにも
assert.strictEqual(n(['wall', 'stone', '3', '2', 'mirror']), 12)
const msp = build(['sphere', 'stone', '2', 'mirror']).blocks
assert.ok(Math.min(...msp.map(b => b.z)) < 0 && Math.max(...msp.map(b => b.z)) > 0)
// 並べた合計も上限を見る
assert.ok(build(['cube', 'stone', '10', '10', '10', 'x16']).error)
console.log('✅ 形でまとめて建てる(!shape): 直線・壁・床・直方体・球・ドーム・向き・まちがった入力・大きすぎる形')
