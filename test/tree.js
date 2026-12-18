// 自然の木と、人が置いた丸太の見分け(survival.js の isTreeLog と bot.js の notePlaced)
const assert = require('assert')
const { Survival } = require('../src/core/survival')
const { notePlaced } = require('../src/core/placed')

function makeWorld() {
  const blocks = new Map()
  const world = {
    getBlock: (x, y, z) => ({ name: blocks.get(`${x},${y},${z}`) || 'air' }),
    set(x, y, z, name, watched = false) {
      const before = blocks.get(`${x},${y},${z}`) || 'air'
      blocks.set(`${x},${y},${z}`, name)
      if (watched) notePlaced(world, x, y, z, before, name)
    }
  }
  for (let x = -6; x <= 12; x++) for (let z = -6; z <= 6; z++) world.set(x, 63, z, 'grass_block')
  return world
}
const isTree = (world, p) => Survival.prototype.isTreeLog.call({ world, treeCache: new Map() }, p)
// 自然の木: 幹4本、てっぺんのまわりに葉
function tree(world, x, z, watched = false) {
  for (let y = 64; y <= 67; y++) world.set(x, y, z, 'oak_log', watched)
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) world.set(x + dx, 67, z + dz, 'oak_leaves', watched)
  world.set(x, 68, z, 'oak_leaves', watched)
}

const w = makeWorld()
tree(w, 0, 0)
assert.strictEqual(isTree(w, { x: 0, y: 64, z: 0 }), true, '自然の木')
// 木のそばの地面に置いた丸太(2マス離れている): 前は木とみなして切っていた
w.set(2, 64, 0, 'oak_log', true)
assert.strictEqual(isTree(w, { x: 2, y: 64, z: 0 }), false, '木のそばに置いた丸太')
// 開けた所に置いた丸太
w.set(8, 64, 0, 'oak_log', true)
assert.strictEqual(isTree(w, { x: 8, y: 64, z: 0 }), false, '地面に置いた丸太')
// 葉の真下に、人が置いた丸太(葉にくっついていても、置いたのを見ていれば切らない)
w.set(1, 66, 0, 'oak_log', true)
w.set(1, 65, 0, 'oak_log', true)
w.set(1, 64, 0, 'oak_log', true)
assert.strictEqual(isTree(w, { x: 1, y: 64, z: 0 }), false, '葉の下に積んだ丸太')
// 苗木が育った木(丸太と葉がまとめて現れる)は自然の木
tree(w, 10, 4, true)
assert.strictEqual(isTree(w, { x: 10, y: 64, z: 4 }), true, '苗木が育った木')
console.log('✅ 自然の木と置いた丸太の見分け OK')
