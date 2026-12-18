// カメラ・照準の計算: どっちを向くか(yaw)・上下(pitch)・角度の正規化(wrapDegrees)
//   node test/aim.js
// Minecraft の向きの決まり: yaw 0 = 南(+z)、-90 = 東(+x)、±180 = 北(-z)、+90 = 西(-x)。
// pitch は上を向くとマイナス(-90 = 真上)、下はプラス(+90 = 真下)。
const assert = require('assert')
const { Skills, yawTo, wrapDegrees } = require('../src/core/skills')

const near = (a, b, eps, msg) => assert.ok(Math.abs(wrapDegrees(a - b)) < (eps || 1e-6), `${msg}: ${a} ≒ ${b} ではない`)

// ---- yaw(真上から見た向き)----
const o = { x: 0, y: 0, z: 0 }
near(yawTo(o, { x: 0, y: 0, z: 1 }), 0, 1e-6, '南(+z)は 0')
near(yawTo(o, { x: 1, y: 0, z: 0 }), -90, 1e-6, '東(+x)は -90')
near(yawTo(o, { x: -1, y: 0, z: 0 }), 90, 1e-6, '西(-x)は +90')
near(yawTo(o, { x: 0, y: 0, z: -1 }), 180, 1e-6, '北(-z)は ±180')
near(yawTo(o, { x: 1, y: 0, z: 1 }), -45, 1e-6, '南東は -45')

// ---- wrapDegrees: いつも [-180, 180) に収める ----
assert.strictEqual(wrapDegrees(0), 0)
assert.strictEqual(wrapDegrees(190), -170)
assert.strictEqual(wrapDegrees(-190), 170)
assert.strictEqual(wrapDegrees(540), 180 - 360) // 540 → -180
assert.strictEqual(wrapDegrees(360), 0)
assert.ok(wrapDegrees(179.9) > 0 && wrapDegrees(180) === -180, '180 は -180 側')
// 回る向きの差がいちばん近い側になる(350° と 10° の差は 20°、340° ではない)
assert.strictEqual(Math.abs(wrapDegrees(350 - 10)), 20, '近い側の差は 20°')

// ---- aimAt: 狙いの yaw/pitch を計算し、今と送った向きが両方そろって初めて true ----
const bot = {
  pos: { x: 0, y: 0, z: 0 },
  eyePos() { return { x: 0, y: 1.62, z: 0 } },
  yaw: 0, pitch: 0, sentYaw: 0, sentPitch: 0,
  wantYaw: 0, wantPitch: 0
}
const s = new Skills(bot)

// 目の高さ(y=1.62)より上の点 → 上を向く(pitch マイナス)
s.aimAt({ x: 0, y: 5, z: 2 })
assert.ok(bot.wantPitch < 0, '上の点を狙うと pitch はマイナス(上向き)')
near(bot.wantYaw, 0, 1e-6, '真南の上なら yaw 0')

// 下の点 → 下を向く(pitch プラス)
s.aimAt({ x: 0, y: -5, z: 2 })
assert.ok(bot.wantPitch > 0, '下の点を狙うと pitch はプラス(下向き)')

// 東の点 → yaw -90
s.aimAt({ x: 5, y: 1.62, z: 0 })
near(bot.wantYaw, -90, 1e-6, '東の点なら yaw -90')
near(bot.wantPitch, 0, 1e-6, '同じ高さなら pitch 0')

// まだ向いていなければ false。今の向きだけ合わせても、送った向きが違えば false
bot.yaw = 0; bot.pitch = 0; bot.sentYaw = 0; bot.sentPitch = 0
assert.strictEqual(s.aimAt({ x: 5, y: 1.62, z: 0 }), false, '向く前は false')
bot.yaw = bot.wantYaw; bot.pitch = bot.wantPitch
assert.strictEqual(s.aimAt({ x: 5, y: 1.62, z: 0 }), false, '今の向きだけ合っても、送った向きが違えば false')
bot.sentYaw = bot.wantYaw; bot.sentPitch = bot.wantPitch
assert.strictEqual(s.aimAt({ x: 5, y: 1.62, z: 0 }), true, '今も送った向きもそろえば true')

console.log('✅ カメラ・照準 OK')
