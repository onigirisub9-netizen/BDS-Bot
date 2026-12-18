// 戦いの計算: 攻撃のクールダウンと、相手の当たり判定(箱)までの間合い
//   node test/combat.js
const assert = require('assert')
const { javaCooldownMs, reachTo } = require('../src/core/combat')

// ---- クールダウン(Java 版の武器ごと。ms)----
assert.strictEqual(javaCooldownMs('mace'), 1667)
assert.strictEqual(javaCooldownMs('diamond_sword'), 625)
assert.strictEqual(javaCooldownMs('wooden_axe'), 1250)
assert.strictEqual(javaCooldownMs('stone_axe'), 1250)
assert.strictEqual(javaCooldownMs('iron_axe'), 1111)
assert.strictEqual(javaCooldownMs('diamond_axe'), 1000)
assert.strictEqual(javaCooldownMs('netherite_axe'), 1000)
assert.strictEqual(javaCooldownMs('trident'), 909)
assert.strictEqual(javaCooldownMs('diamond_pickaxe'), 833)
assert.strictEqual(javaCooldownMs('iron_shovel'), 1000)
assert.strictEqual(javaCooldownMs(''), 250) // 素手・その他
assert.strictEqual(javaCooldownMs('apple'), 250)
// 剣は斧より速く振れる(ためきる時間が短い)
assert.ok(javaCooldownMs('diamond_sword') < javaCooldownMs('diamond_axe'))

// ---- 間合い(目から当たり判定の箱までの最短距離)----
const eye = { x: 0, y: 1.62, z: 0 }
const player = { pos: { x: 0, y: 0, z: 3 }, width: 0.6, height: 1.8 }
// 正面 3m 先のプレイヤー: 箱の手前の面(z=3-0.3=2.7)まで。高さは目(1.62)が箱の中なので y 差 0
assert.ok(Math.abs(reachTo(eye, player) - 2.7) < 1e-9, '正面の相手は箱の手前まで ' + reachTo(eye, player))

// 中心までの距離より、箱までの距離の方が近い(幅のぶん)
const center = Math.hypot(0, 1.62 - 0, 3)
assert.ok(reachTo(eye, player) < center, '箱で測ると中心より近いはず')

// 真上・真横にずれた相手でも、箱の角で正しく測れる(負にならない・単調)
const near = reachTo(eye, { pos: { x: 0, y: 0, z: 2 }, width: 0.6, height: 1.8 })
const far = reachTo(eye, { pos: { x: 0, y: 0, z: 5 }, width: 0.6, height: 1.8 })
assert.ok(near < far && near > 0, '近い相手ほど間合いは小さいはず')

// 目が箱の中に入っている(重なっている)なら距離 0
const overlap = reachTo(eye, { pos: { x: 0, y: 1, z: 0 }, width: 2, height: 2 })
assert.strictEqual(overlap, 0, '重なっていれば間合いは 0')

// 大きい相手(高さ3・幅2)は、同じ中心でも箱が大きいぶん近い
const big = reachTo(eye, { pos: { x: 0, y: 0, z: 3 }, width: 2, height: 3 })
assert.ok(big < reachTo(eye, player), '大きい相手の方が箱まで近いはず')

console.log('✅ 戦いの計算 OK')
