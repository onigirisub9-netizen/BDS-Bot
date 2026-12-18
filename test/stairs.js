// 階段の角の当たり判定(Java の StairBlock.getStairsShape と同じになるか)
const assert = require('assert')
const { World } = require('../src/core/world')

// 段の向き → 当たり判定(土台 + 段の半分)。統合版のデータと同じ形
const STRAIGHT = {
  east: [[0, 0, 0, 1, 0.5, 1], [0.5, 0.5, 0, 1, 1, 1]],
  west: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0, 0.5, 1, 1]],
  south: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0.5, 1, 1, 1]],
  north: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0, 1, 1, 0.5]]
}
const stair = facing => ({ name: 'oak_stairs', boxes: STRAIGHT[facing] })

function shape(blocks) {
  const fake = { getBlock: (x, y, z) => blocks[`${x},${z}`] || null }
  const boxes = World.prototype.stairBoxes.call(fake, 0, 0, 0, blocks['0,0'])
  // 段の部分(上半分)を、4つの 1/4 のどれが埋まっているかで表す
  const filled = new Set()
  for (const [x0, y0, z0, x1, , z1] of boxes) {
    if (y0 < 0.5) continue
    for (const [qx, qz, name] of [[0.25, 0.25, 'NW'], [0.75, 0.25, 'NE'], [0.25, 0.75, 'SW'], [0.75, 0.75, 'SE']]) {
      if (qx > x0 && qx < x1 && qz > z0 && qz < z1) filled.add(name)
    }
  }
  return [...filled].sort().join(',')
}

let ok = 0
const check = (label, blocks, want) => {
  const got = shape(blocks)
  assert.strictEqual(got, want, `${label}: ${got}(期待 ${want})`)
  ok++
}

// 真っすぐ(北向き = 段は北側)
check('真っすぐ', { '0,0': stair('north') }, 'NE,NW')
// 外角: 北向きの前(北)に西向き → 段は北西の 1/4(OUTER_LEFT)
check('外角', { '0,0': stair('north'), '0,-1': stair('west') }, 'NW')
// 外角: 北向きの前(北)に東向き → 北東の 1/4(OUTER_RIGHT)
check('外角(右)', { '0,0': stair('north'), '0,-1': stair('east') }, 'NE')
// 内角: 北向きの後ろ(南)に西向き → 北の半分 + 南西(INNER_LEFT)
check('内角', { '0,0': stair('north'), '0,1': stair('west') }, 'NE,NW,SW')
// 内角: 北向きの後ろ(南)に東向き → 北の半分 + 南東(INNER_RIGHT)
check('内角(右)', { '0,0': stair('north'), '0,1': stair('east') }, 'NE,NW,SE')
// 同じ向きの隣はつながらない
check('同じ向き', { '0,0': stair('north'), '0,-1': stair('north') }, 'NE,NW')
// 東向きの前(東)に北向き → 北東の 1/4
check('外角(東向き)', { '0,0': stair('east'), '1,0': stair('north') }, 'NE')

console.log(`✅ 階段の角 ${ok} 通り OK`)
