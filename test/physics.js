// 物理(はしご・ソウルサンド・ハチミツ・しゃがみ・クモの巣・スライム)が Java・統合版と同じ動きになるか
//   node test/physics.js
const assert = require('assert')
const { createBody, step } = require('../src/core/physics')

// blocks: "x,y,z" → 名前。床は y=-1 の石(floor=false でなし)
function fakeWorld(blocks, floor = true) {
  const shape = name => name === 'ladder' ? [[0, 0, 0.8125, 1, 1, 1]] // 南の壁に掛けたはしご
    : name === 'soul_sand' ? [[0, 0, 0, 1, 0.875, 1]]
      : name === 'honey_block' ? [[0.0625, 0, 0.0625, 0.9375, 0.9375, 0.9375]]
        : name === 'slab' ? [[0, 0, 0, 1, 0.5, 1]] // 下付きハーフブロック(高さ0.5)
          : /^(web|vine|sweet_berry_bush)$/.test(name) ? [] : [[0, 0, 0, 1, 1, 1]]
  const getBlock = (x, y, z) => {
    const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
    const name = blocks[k] || (floor && Math.floor(y) === -1 ? 'stone' : 'air')
    return { name, boxes: name === 'air' ? [] : shape(name) }
  }
  return {
    getBlock,
    collisionBoxes(x0, y0, z0, x1, y1, z1) {
      const out = []
      for (let x = Math.floor(x0); x <= Math.floor(x1); x++) {
        for (let y = Math.floor(y0) - 1; y <= Math.floor(y1); y++) {
          for (let z = Math.floor(z0); z <= Math.floor(z1); z++) {
            for (const b of getBlock(x, y, z).boxes) out.push([x + b[0], y + b[1], z + b[2], x + b[3], y + b[4], z + b[5]])
          }
        }
      }
      return out
    }
  }
}

function run(world, pos, controls, yaw, ticks) {
  const body = createBody(pos)
  body.onGround = true
  for (let i = 0; i < ticks; i++) step(world, body, controls, yaw)
  return body
}

let ok = 0
const check = (label, cond, info) => { assert.ok(cond, `${label}: ${info}`); ok++; console.log('✅', label, info) }

// ふつうに歩く(比べる元)
const walk = run(fakeWorld({}), { x: 0.5, y: 0, z: 0.5 }, { forward: true }, 0, 40)
const walkSpeed = walk.pos.z - 0.5

// ソウルサンドの上は遅い(床をソウルサンドにする)
const sand = {}
for (let z = 0; z < 20; z++) sand[`0,-1,${z}`] = 'soul_sand'
const slow = run(fakeWorld(sand), { x: 0.5, y: -0.125, z: 0.5 }, { forward: true }, 0, 40)
check('ソウルサンドの上は遅い', slow.pos.z - 0.5 < walkSpeed * 0.65, `${(slow.pos.z - 0.5).toFixed(2)} < ${(walkSpeed * 0.65).toFixed(2)}(ふつう ${walkSpeed.toFixed(2)})`)

// ハチミツの上ではジャンプが低い
const honey = { '0,-1,0': 'honey_block' }
const hj = createBody({ x: 0.5, y: -0.0625, z: 0.5 }); hj.onGround = true
let top = 0
for (let i = 0; i < 20; i++) { step(fakeWorld(honey), hj, { jump: i === 0 }, 0); top = Math.max(top, hj.pos.y + 0.0625) }
check('ハチミツの上のジャンプは低い', top < 0.5, `高さ ${top.toFixed(2)}(ふつうは 1.25)`)

// はしご: 壁(はしごの奥)へ向かって歩くと登る
const ladder = {}
for (let y = 0; y < 6; y++) { ladder[`0,${y},0`] = 'ladder'; ladder[`0,${y},1`] = 'stone' }
const up = run(fakeWorld(ladder), { x: 0.5, y: 0, z: 0.5 }, { forward: true }, 0, 20)
check('はしごを登る', up.pos.y > 2 && up.pos.y < 2.6, `20 tick で y=${up.pos.y.toFixed(2)}(1秒に 2.35)`)

// はしごの上で何もしないと、ゆっくり下がる(落ちない)
const hang = createBody({ x: 0.5, y: 4, z: 0.5 })
let minVy = 0
for (let i = 0; i < 20; i++) { const y = hang.pos.y; step(fakeWorld(ladder), hang, {}, 0); minVy = Math.min(minVy, hang.pos.y - y) }
check('はしごはゆっくり下がる', minVy >= -0.16 && hang.fallDistance === 0, `一番速くて ${minVy.toFixed(3)}/tick`)

// しゃがめば止まる
const hold = run(fakeWorld(ladder), { x: 0.5, y: 3, z: 0.5 }, { sneak: true }, 0, 20)
hold.onGround = false
check('はしごでしゃがむと止まる', Math.abs(hold.pos.y - 3) < 0.2, `y=${hold.pos.y.toFixed(2)}`)

// しゃがんでいると、ふちから落ちない(床は z<1 だけ)
const ledge = fakeWorld({ '0,-1,0': 'stone' }, false)
const sneak = run(ledge, { x: 0.5, y: 0, z: 0.5 }, { forward: true, sneak: true }, 0, 60)
check('しゃがむとふちで止まる', sneak.pos.y > -0.01 && sneak.pos.z < 1.35, `z=${sneak.pos.z.toFixed(2)} y=${sneak.pos.y.toFixed(2)}`)
const fall = run(ledge, { x: 0.5, y: 0, z: 0.5 }, { forward: true }, 0, 60)
check('しゃがまなければ落ちる', fall.pos.y < -1, `y=${fall.pos.y.toFixed(2)}`)

// クモの巣の中はとても遅い
const web = {}
for (let z = 0; z < 6; z++) { web[`0,0,${z}`] = 'web'; web[`0,1,${z}`] = 'web' }
const inWeb = run(fakeWorld(web), { x: 0.5, y: 0, z: 0.5 }, { forward: true }, 0, 40)
check('クモの巣の中は遅い', inWeb.pos.z - 0.5 < walkSpeed * 0.3, `${(inWeb.pos.z - 0.5).toFixed(2)}`)

// スライムに落ちると跳ねる
const slime = { '0,-1,0': 'slime' }
const drop = createBody({ x: 0.5, y: 5, z: 0.5 })
let landed = false
let bounced = 0
for (let i = 0; i < 40; i++) { step(fakeWorld(slime), drop, {}, 0); if (drop.vel.y > 0.2) bounced = Math.max(bounced, drop.vel.y); landed ||= drop.pos.y < 0.1 }
check('スライムで跳ねる', landed && bounced > 0.3, `跳ね上がる速さ ${bounced.toFixed(2)}`)

// サーバーから届いた位置(float)で壁に 0.0002 めり込んでいても、壁を通り抜けない・壁ぞいには引っかからずに進める
const { move } = require('../src/core/physics')
const wall = {}
for (let z = 5100; z < 5110; z++) for (let y = 0; y < 3; y++) wall[`5032,${y},${z}`] = 'stone'
const ww = fakeWorld(wall)
const into = move(ww, { x: 5031.7002, y: 0, z: 5105.5 }, 0.4, 0, 0)
check('めり込んだ壁を通り抜けない', into.x === 0, `x へ ${into.x.toFixed(4)}`)
const along = move(ww, { x: 5031.7002, y: 0, z: 5105.5 }, 0, 0, 0.4)
check('めり込んだ壁ぞいに進める', Math.abs(along.z - 0.4) < 1e-9, `z へ ${along.z.toFixed(4)}`)

// ジャンプの高さ(平地): 統合版のプレイヤーは約 1.25 ブロック
const jumpBody = createBody({ x: 0.5, y: 0, z: 0.5 }); jumpBody.onGround = true
let jumpTop = 0
for (let i = 0; i < 20; i++) { step(fakeWorld({}), jumpBody, { jump: i === 0 }, 0); jumpTop = Math.max(jumpTop, jumpBody.pos.y) }
check('ジャンプの高さは約1.25', jumpTop > 1.1 && jumpTop < 1.35, `最高到達 ${jumpTop.toFixed(2)}`)

// ダッシュは歩きより速い
const dash = run(fakeWorld({}), { x: 0.5, y: 0, z: 0.5 }, { forward: true, sprint: true }, 0, 40)
check('ダッシュは歩きより速い', dash.pos.z - 0.5 > walkSpeed * 1.2, `ダッシュ ${(dash.pos.z - 0.5).toFixed(2)} > 歩き ${walkSpeed.toFixed(2)}`)

// ハーフブロックの段差は、ジャンプしなくても自動で登る(z=3 に slab を置き、登り切った瞬間を見る)
const stepWorld = fakeWorld({ '0,0,3': 'slab' })
const stepBody = createBody({ x: 0.5, y: 0, z: 0.5 }); stepBody.onGround = true
let climbedY = 0
for (let i = 0; i < 20; i++) { step(stepWorld, stepBody, { forward: true }, 0); if (stepBody.pos.z > 3 && stepBody.pos.z < 3.9) climbedY = Math.max(climbedY, stepBody.pos.y) }
check('ハーフブロックを自動で登る', climbedY > 0.45, `段の上で y=${climbedY.toFixed(2)}`)

// 落ちると、だんだん速くなり(重力)、落ちた距離(fallDistance)がたまる
const fallBody = createBody({ x: 0.5, y: 20, z: 0.5 })
step(fakeWorld({}), fallBody, {}, 0)
const firstDrop = 20 - fallBody.pos.y
for (let i = 0; i < 9; i++) step(fakeWorld({}), fallBody, {}, 0)
const laterVy = fallBody.vel.y
check('落ちるとだんだん速くなる', laterVy < -0.5 && -laterVy > firstDrop, `速さ ${(-laterVy).toFixed(2)}/tick > 最初 ${firstDrop.toFixed(2)}`)
check('落ちた距離がたまる', fallBody.fallDistance > 3, `fallDistance=${fallBody.fallDistance.toFixed(1)}`)

console.log(`✅ 物理 ${ok} 個 OK`)
