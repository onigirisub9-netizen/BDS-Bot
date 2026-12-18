// 穴を跳んで越える道(pathfinder の parkourJumps)
const assert = require('assert')
const { Pathfinder } = require('../src/core/pathfinder')
const blocks = new Map()
const world = {
  getBlock: (x, y, z) => { const n = blocks.get(`${x},${y},${z}`) || 'air'; return { name: n, boxes: n === 'air' ? [] : [[0, 0, 0, 1, 1, 1]] } },
  isSolid: (x, y, z) => !!blocks.get(`${x},${y},${z}`),
  isDangerous: () => false
}
const fill = (x1, x2, y = 63) => { for (let x = x1; x <= x2; x++) blocks.set(`${x},${y},0`, 'stone') }
const route = (pf, to) => pf.find({ x: 0.5, y: 64, z: 0.5 }, { x: to + 0.5, y: 64, z: 0.5 }, { range: 0.5 })
const jumps = r => r.path.filter(n => n.parkour).map(n => n.parkour.gap)

fill(0, 3); fill(7, 10)
const pf = new Pathfinder(world)
assert.deepStrictEqual(jumps(route(pf, 10)), [3], '3マスの穴を1回で跳ぶ')
assert.strictEqual(route(pf, 10).complete, true)
pf.parkour = false
assert.strictEqual(route(pf, 10).complete, false, '跳ばない設定なら道はない')
pf.parkour = true
blocks.set('5,63,0', 'stone')
assert.deepStrictEqual(jumps(route(pf, 10)), [1, 1], '1マスの穴を2回')
// 助走できない(踏み切りの後ろが穴)と、2マス以上は跳ばない
blocks.clear(); fill(0, 0); fill(3, 3)
assert.deepStrictEqual(jumps(route(pf, 3)), [], '助走なしで2マスは跳ばない')
// 4マスの穴は跳ばない
blocks.clear(); fill(0, 3); fill(8, 10)
assert.strictEqual(route(pf, 10).complete, false, '4マスは届かない')
console.log('✅ 穴を跳んで越える道 OK')
