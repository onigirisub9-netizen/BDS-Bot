// 設置処理: ブロックのどの面を叩くか(faceToward)と、面の番号づけ(FACE_DIRS)の整合
//   node test/place.js
const assert = require('assert')
const { Skills, FACE_DIRS } = require('../src/core/skills')

// 偽の bot: 目の位置だけ返す
let eye = { x: 0, y: 0, z: 0 }
const s = new Skills({ eyePos: () => eye })
const faceFrom = where => { eye = where; return s.faceToward({ x: 0, y: 0, z: 0 }) }

// 面の番号: 0=下 1=上 2=北(-z) 3=南(+z) 4=西(-x) 5=東(+x)
// ブロックの中心は (0.5, 0.5, 0.5)。目のある側の面を叩く
assert.strictEqual(faceFrom({ x: 0.5, y: 5, z: 0.5 }), 1, '上から見たら上の面')
assert.strictEqual(faceFrom({ x: 0.5, y: -5, z: 0.5 }), 0, '下から見たら下の面')
assert.strictEqual(faceFrom({ x: 5, y: 0.5, z: 0.5 }), 5, '東から見たら東(+x)の面')
assert.strictEqual(faceFrom({ x: -5, y: 0.5, z: 0.5 }), 4, '西から見たら西(-x)の面')
assert.strictEqual(faceFrom({ x: 0.5, y: 0.5, z: 5 }), 3, '南から見たら南(+z)の面')
assert.strictEqual(faceFrom({ x: 0.5, y: 0.5, z: -5 }), 2, '北から見たら北(-z)の面')

// ななめ上(真上に近い)は上の面を優先する(y の差がいちばん大きいから)
assert.strictEqual(faceFrom({ x: 1.2, y: 5, z: 0.8 }), 1, 'ほぼ真上なら上の面')

// FACE_DIRS: 面の番号 → 向き。反対の面(番号を ^1)はちょうど逆向き
for (let f = 0; f < 6; f++) {
  const a = FACE_DIRS[f]
  const b = FACE_DIRS[f ^ 1]
  assert.ok(a[0] === -b[0] && a[1] === -b[1] && a[2] === -b[2], `面 ${f} と ${f ^ 1} は逆向きのはず`)
  // 各向きは長さ1(単位ベクトル)
  assert.strictEqual(Math.abs(a[0]) + Math.abs(a[1]) + Math.abs(a[2]), 1, `面 ${f} の向きは単位ベクトル`)
}

// 設置のしくみ: 置きたい所(target)の隣にある固いブロック(support)の、target 側の面を叩く。
// FACE_DIRS[face] = target から見た support の方向。support の target 側の面は face ^ 1 で、
// その面の向き(法線)は support から target への向き = target→support の逆。
for (let face = 0; face < 6; face++) {
  const [dx, dy, dz] = FACE_DIRS[face] // target → support の方向
  const supportFace = face ^ 1 // support の、target 側の面
  assert.ok(FACE_DIRS[supportFace][0] === -dx && FACE_DIRS[supportFace][1] === -dy && FACE_DIRS[supportFace][2] === -dz,
    'support の target 側の面は、target→support の逆向きのはず')
}

console.log('✅ 設置処理 OK')
