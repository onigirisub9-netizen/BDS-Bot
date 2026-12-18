// ============================================================
// 物理演算 (1tick = 50ms)
//
// プレイヤーと同じ動きをするように、ブロックとの当たり判定、
// 段差の自動登り、重力、ジャンプ、水中を再現する。
// ============================================================

const WIDTH = 0.6
const HEIGHT = 1.8
const STEP_HEIGHT = 0.5625 // 統合版のプレイヤーが自動で登れる段差(Java は 0.6)

const GRAVITY = 0.08
const AIR_DRAG = 0.98

const GROUND_FRICTION = 0.546 // 0.6(ブロックの滑りやすさ) * 0.91
// ブロックの滑りやすさ(ふつうは 0.6)。氷の上は加速が小さく、止まりにくい
const SLIPPERINESS = { ice: 0.98, packed_ice: 0.98, frosted_ice: 0.98, blue_ice: 0.989, slime: 0.8 }
const AIR_FRICTION = 0.91
const WATER_FRICTION = 0.8

const WALK_ACCEL = 0.1
const SPRINT_ACCEL = 0.13
const AIR_ACCEL = 0.02
const AIR_SPRINT_ACCEL = 0.026
const WATER_ACCEL = 0.02

const JUMP_VELOCITY = 0.42
const SPRINT_JUMP_BOOST = 0.2

// 登れるブロック(はしご・ツタ)。中にいる間は、横も下もゆっくりで、壁に当たるかジャンプで上がる
const CLIMBABLE = /^(ladder|vine|scaffolding|weeping_vines|twisting_vines|cave_vines(_body_with_berries|_head_with_berries)?)$/
const CLIMB_SPEED = 0.15
const CLIMB_UP = 0.2
// 上に乗ると遅くなるブロック(Java・統合版と同じ: 横の速さに掛ける / ジャンプの高さに掛ける)
const SPEED_FACTOR = { soul_sand: 0.4, honey_block: 0.4 }
const JUMP_FACTOR = { honey_block: 0.5 }
// 中に入ると動きが鈍るブロック(横・縦・横に掛けて、そのあと止まる)
const STUCK = { web: [0.25, 0.05, 0.25], sweet_berry_bush: [0.8, 0.75, 0.8] }

function createBody(pos) {
  return {
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    onGround: false,
    inWater: false,
    collidedHorizontally: false,
    fallDistance: 0
  }
}

function playerBox(pos) {
  const r = WIDTH / 2
  return [pos.x - r, pos.y, pos.z - r, pos.x + r, pos.y + HEIGHT, pos.z + r]
}

// 「接している」とみなす誤差。
// サーバーの座標は float なので 0.99999988 のように少しめり込んで届く。
// (前は 1e-3 で、階段のふちで 0.001 未満しか重なっていないブロックの上に「立っている」ことになり、
//  サーバーからは浮いているように見えた(Boar で確かめた)。Java は 1e-7)
const EPSILON = 1e-5
const SIDE_EPSILON = 5e-3

// 箱同士の重なり具合から、指定軸で動ける量を削る
function clip(axis, amount, box, blocks) {
  const [a1, a2] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1]

  for (const b of blocks) {
    // 他の2軸で重なっていなければ無関係(横に動くとき、もう一方の横の向きで少しだけめり込んでいる壁も、重なっていないとみなす。
    // 壁ぞいに歩くとき、めり込んだ壁の隣のブロックに引っかからないように)
    const e1 = axis !== 1 && a1 !== 1 ? SIDE_EPSILON : EPSILON
    const e2 = axis !== 1 && a2 !== 1 ? SIDE_EPSILON : EPSILON
    if (b[3 + a1] <= box[a1] + e1 || b[a1] >= box[3 + a1] - e1) continue
    if (b[3 + a2] <= box[a2] + e2 || b[a2] >= box[3 + a2] - e2) continue

    // 横は、少しめり込んでいる壁も「前にある」とみなす(サーバーの位置は float なので、壁ぎわの位置が 0.0002 ほどめり込んで届き、
    // その壁を無視して通り抜け、毎回戻されていた。座標が大きいほど float の誤差が大きい)
    const tol = axis === 1 ? EPSILON : SIDE_EPSILON
    if (amount > 0 && b[axis] >= box[3 + axis] - tol) {
      amount = Math.min(amount, Math.max(0, b[axis] - box[3 + axis]))
    } else if (amount < 0 && b[3 + axis] <= box[axis] + tol) {
      amount = Math.max(amount, Math.min(0, b[3 + axis] - box[axis]))
    }
  }

  return amount
}

// ブロックに埋まっているか
function isInsideBlock(world, pos) {
  const box = playerBox(pos)
  const blocks = world.collisionBoxes(box[0], box[1], box[2], box[3], box[4], box[5])

  return blocks.some(b =>
    b[0] < box[3] - EPSILON && b[3] > box[0] + EPSILON &&
    b[1] < box[4] - EPSILON && b[4] > box[1] + EPSILON &&
    b[2] < box[5] - EPSILON && b[5] > box[2] + EPSILON
  )
}

// 埋まっていたら、上の空いている場所に出す。出られたら true
// (形が分からず1マスとみなしているブロック(サーバー独自の飾りなど)に埋まって見えるだけなら、動かない。
function unstuck(world, body) {
  if (!world.isLoaded(body.pos.x, body.pos.z)) return false
  if (!isInsideBlock(world, body.pos)) return false
  for (const dy of [0, 1]) {
    if (world.getBlock(body.pos.x, body.pos.y + dy + 0.01, body.pos.z)?.guessed) return false
  }

  const x = body.pos.x
  const z = body.pos.z

  for (let y = Math.floor(body.pos.y); y < Math.floor(body.pos.y) + 16; y++) {
    if (!isInsideBlock(world, { x, y, z })) {
      body.pos.y = y
      body.vel = { x: 0, y: 0, z: 0 }
      return true
    }
  }

  return false
}

function offsetBox(box, axis, amount) {
  box[axis] += amount
  box[3 + axis] += amount
}

// 当たり判定つきで動かす。実際に動いた量を返す
function move(world, pos, dx, dy, dz) {
  const box = playerBox(pos)
  const blocks = world.collisionBoxes(
    Math.min(box[0], box[0] + dx), Math.min(box[1], box[1] + dy), Math.min(box[2], box[2] + dz),
    Math.max(box[3], box[3] + dx), Math.max(box[4], box[4] + dy), Math.max(box[5], box[5] + dz)
  )

  const y = clip(1, dy, box, blocks)
  offsetBox(box, 1, y)

  const x = clip(0, dx, box, blocks)
  offsetBox(box, 0, x)

  const z = clip(2, dz, box, blocks)
  offsetBox(box, 2, z)

  return { x, y, z, box }
}

// 体の箱を横に (dx, dz) だけ伸ばした形で、上へ dy 動ける量
function moveUpStretched(world, pos, dx, dz, dy) {
  const box = playerBox(pos)
  if (dx < 0) box[0] += dx; else box[3] += dx
  if (dz < 0) box[2] += dz; else box[5] += dz
  const blocks = world.collisionBoxes(box[0], box[1], box[2], box[3], box[4] + dy, box[5])
  return clip(1, dy, box, blocks)
}

// ============================================================
// STEP
// ============================================================

// controls: { forward, back, left, right, jump, sprint, sneak }
// yaw: 向き(度)
// 足もとが水の中か。流れて薄くなった水は、水面(高さ (8-深さ)/9)より下だけを水とみなす
// (薄い水の上を「泳いで」浮いていると、サーバーのアンチチートに飛んでいると見られて蹴られた)
// 水のブロック(コンブ・海草はいつも水の中にある。前は水と思わず、海の中で沈んではサーバーに戻されていた)
const WATERY = /water|bubble_column|kelp|seagrass/
function waterTop(world, pos) {
  const y = pos.y + 0.1
  const feet = world.getBlock(pos.x, y, pos.z)
  if (!feet || !WATERY.test(feet.name)) return -Infinity
  const base = Math.floor(y)
  const above = world.getBlock(pos.x, y + 1, pos.z)
  if (above && WATERY.test(above.name)) return base + 2 // 少なくとも2マス(深い)
  const depth = feet.depth || 0
  if (depth === 0 || depth >= 8) return base + 1
  return base + (8 - depth) / 9
}

// ==========================================================
// 水の流れ(バニラと同じ: 流れている水は、体を流れの向きに押す)
// まわりの水の高さの差から、その水の流れの向きを出す(高い方から低い方・落ちる先へ)
// ==========================================================
const WATER_PUSH = 0.014
const isWaterBlock = block => !!block && WATERY.test(block.name)
const waterHeight = block => (8 - ((block.depth || 0) >= 8 ? 0 : (block.depth || 0))) / 9

function waterFlow(world, bx, by, bz) {
  const own = world.getBlock(bx, by, bz)
  if (!isWaterBlock(own) || own.name === 'bubble_column') return null
  const ownH = waterHeight(own)
  let fx = 0
  let fz = 0
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const n = world.getBlock(bx + dx, by, bz + dz)
    let d
    if (isWaterBlock(n)) {
      d = ownH - waterHeight(n)
    } else if (n && n.boxes.length === 0) {
      // 隣が空いていて、その下が水: そちらへ流れ落ちる
      const below = world.getBlock(bx + dx, by - 1, bz + dz)
      if (!isWaterBlock(below)) continue
      d = ownH - (waterHeight(below) - 8 / 9)
    } else {
      continue
    }
    fx += dx * d
    fz += dz * d
  }
  const length = Math.hypot(fx, fz)
  return length > 1e-6 ? { x: fx / length, z: fz / length } : null
}

// 体が触れている水の流れを足して、向きをそろえ(長さ1)、速さに足す
function pushByWater(world, body) {
  const minX = Math.floor(body.pos.x - WIDTH / 2 + 0.001)
  const maxX = Math.floor(body.pos.x + WIDTH / 2 - 0.001)
  const minZ = Math.floor(body.pos.z - WIDTH / 2 + 0.001)
  const maxZ = Math.floor(body.pos.z + WIDTH / 2 - 0.001)
  const minY = Math.floor(body.pos.y + 0.001)
  const maxY = Math.floor(body.pos.y + HEIGHT - 0.001)
  let fx = 0
  let fz = 0
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        const flow = waterFlow(world, x, y, z)
        if (flow) { fx += flow.x; fz += flow.z }
      }
    }
  }
  const length = Math.hypot(fx, fz)
  if (length < 1e-6) return
  body.vel.x += fx / length * WATER_PUSH
  body.vel.z += fz / length * WATER_PUSH
}

// 水かさを body に入れる。shallowWater = 足もとの水が 0.4 より浅い(バニラでは、地面にいればふつうにジャンプする)
function updateWater(world, body) {
  const top = waterTop(world, body.pos)
  body.inWater = top > body.pos.y + 0.1
  body.shallowWater = body.inWater && top - body.pos.y <= 0.4
  // 頭(目の高さ)まで水の中か。沈んでいないなら、泳いで上がる必要はない
  // (目が水面すれすれ(0.25 以内)でも沈んでいるとみなして、上へ泳ぐ。すれすれで泳いでいると、ときどき目が沈んで溺れ死んでいた)
  body.headInWater = body.inWater && waterTop(world, { x: body.pos.x, y: body.pos.y + 1.52 - 0.25, z: body.pos.z }) > body.pos.y + 1.62 - 0.25
}

// 足もとのブロック(その中、なければ 0.5 下)の決まり。table に名前があればその値
function blockFactor(world, pos, table) {
  const own = world.getBlock(pos.x, pos.y, pos.z)?.name
  if (own && table[own] !== undefined) return table[own]
  if (own && WATERY.test(own)) return 1
  return table[world.getBlock(pos.x, pos.y - 0.5000001, pos.z)?.name] ?? 1
}

// 体が触れている「動きが鈍るブロック」の掛け算(なければ null)
function stuckIn(world, pos) {
  const r = WIDTH / 2 - 0.001
  for (let x = Math.floor(pos.x - r); x <= Math.floor(pos.x + r); x++) {
    for (let y = Math.floor(pos.y + 0.001); y <= Math.floor(pos.y + HEIGHT - 0.001); y++) {
      for (let z = Math.floor(pos.z - r); z <= Math.floor(pos.z + r); z++) {
        const m = STUCK[world.getBlock(x, y, z)?.name]
        if (m) return m
      }
    }
  }
  return null
}

const onClimbable = (world, pos) => CLIMBABLE.test(world.getBlock(pos.x, pos.y + 0.001, pos.z)?.name || '')

// しゃがんでいる間は、ふちから落ちないように横の動きを削る(Java・統合版と同じ: 0.05 ずつ)
function backOffFromEdge(world, pos, v) {
  const empty = (dx, dz) => {
    const b = playerBox(pos)
    return world.collisionBoxes(b[0] + dx, b[1] - STEP_HEIGHT, b[2] + dz, b[3] + dx, b[1], b[5] + dz)
      .every(c => c[4] < b[1] - STEP_HEIGHT + EPSILON || c[0] >= b[3] + dx || c[3] <= b[0] + dx || c[2] >= b[5] + dz || c[5] <= b[2] + dz)
  }
  const shrink = a => a < 0.05 && a >= -0.05 ? 0 : a > 0 ? a - 0.05 : a + 0.05
  let { x, z } = v
  while (x !== 0 && empty(x, 0)) x = shrink(x)
  while (z !== 0 && empty(0, z)) z = shrink(z)
  while (x !== 0 && z !== 0 && empty(x, z)) { x = shrink(x); z = shrink(z) }
  v.x = x
  v.z = z
}

function step(world, body, controls, yaw) {
  updateWater(world, body)
  if (body.inWater) pushByWater(world, body)

  // ==========================================================
  // 入力 → 加速
  // ==========================================================

  // (moveForward / moveStrafe: スティックのような途中の値。自作サーバーが本物の Minecraft の入力(move_vector)で動きを計算し直すときに使う)
  let forward = controls.moveForward ?? ((controls.forward ? 1 : 0) - (controls.back ? 1 : 0))
  let strafe = controls.moveStrafe ?? ((controls.right ? 1 : 0) - (controls.left ? 1 : 0))

  if (controls.sneak) {
    forward *= 0.3
    strafe *= 0.3
  }

  const length = Math.hypot(forward, strafe)
  if (length > 1) {
    forward /= length
    strafe /= length
  }
  // 入力は 0.98 倍してから使う(Java・統合版と同じ。Boar に毎 tick 位置を直されていた)
  forward *= 0.98
  strafe *= 0.98

  const sprinting = controls.sprint && forward > 0 && !controls.sneak
  // 地面の上は、サーバーから届いた歩く速さ(minecraft:movement。走っていれば 0.13、ふつう 0.1)で加速する
  // (統合版と同じ。自分で走りを判断していて、サーバーが 0.13 のまま歩いたときに毎 tick 位置を直された)
  // 足もと(0.5 下)のブロックの滑りやすさで、加速(速さ × 0.216 / 滑りやすさ³)と摩擦(滑りやすさ × 0.91)が変わる
  // (Java・統合版と同じ。ふつうの地面(0.6)では今までと同じ。氷の上で走ると毎 tick 位置を直されていた)
  const slip = body.onGround ? (SLIPPERINESS[world.getBlock(body.pos.x, body.pos.y - 0.5000001, body.pos.z)?.name] ?? 0.6) : 0.6
  let accel
  if (body.inWater) accel = WATER_ACCEL
  else if (body.onGround) accel = (body.speed ?? (sprinting ? SPRINT_ACCEL : WALK_ACCEL)) * (0.21600002 / (slip * slip * slip))
  else accel = sprinting ? AIR_SPRINT_ACCEL : AIR_ACCEL

  const rad = yaw * Math.PI / 180
  const fx = -Math.sin(rad)
  const fz = Math.cos(rad)

  // 右方向 = 前方を時計回りに90度
  const rx = -fz
  const rz = fx

  body.vel.x += (fx * forward + rx * strafe) * accel
  body.vel.z += (fz * forward + rz * strafe) * accel

  // ==========================================================
  // ジャンプ / 泳ぐ
  // ==========================================================

  if (controls.jump) {
    if (body.inWater && !(body.shallowWater && body.onGround)) {
      body.vel.y += 0.04
    } else if (body.onGround) {
      body.vel.y = JUMP_VELOCITY * blockFactor(world, body.pos, JUMP_FACTOR)

      if (sprinting) {
        body.vel.x += fx * SPRINT_JUMP_BOOST
        body.vel.z += fz * SPRINT_JUMP_BOOST
      }
    }
  }

  // ==========================================================
  // 移動(当たり判定)
  // ==========================================================

  // はしご・ツタの中: 横と落ちる速さをおさえる。しゃがんでいれば下がらない(足場(scaffolding)は除く)
  const climbing = !body.inWater && onClimbable(world, body.pos)
  if (climbing) {
    body.vel.x = Math.max(-CLIMB_SPEED, Math.min(CLIMB_SPEED, body.vel.x))
    body.vel.z = Math.max(-CLIMB_SPEED, Math.min(CLIMB_SPEED, body.vel.z))
    body.vel.y = Math.max(-CLIMB_SPEED, body.vel.y)
    if (body.vel.y < 0 && controls.sneak && world.getBlock(body.pos.x, body.pos.y + 0.001, body.pos.z)?.name !== 'scaffolding') body.vel.y = 0
    body.fallDistance = 0
  }

  const wasOnGround = body.onGround
  const want = { ...body.vel }
  const stuck = stuckIn(world, body.pos)
  if (stuck) {
    want.x *= stuck[0]
    want.y *= stuck[1]
    want.z *= stuck[2]
  }
  if (controls.sneak && wasOnGround && want.y <= 0) backOffFromEdge(world, body.pos, want)

  let moved = move(world, body.pos, want.x, want.y, want.z)

  // 段差を自動で登る(ハーフブロックや階段)
  const blockedHorizontally =
    Math.abs(moved.x - want.x) > 1e-6 || Math.abs(moved.z - want.z) > 1e-6

  // (統合版(Boar の Collider.collide)と同じ手順: 「段の高さまで上がりながら進む」と「体の箱を進む向きに伸ばして
  //  上がれる高さを調べ、そこから進む」の、横に遠くまで進める方を選んで、最後に下ろす)
  const landed = Math.abs(moved.y - want.y) > 1e-6 && want.y < 0
  if (blockedHorizontally && (landed || wasOnGround) && !body.inWater) {
    const h2 = v => v.x * v.x + v.z * v.z
    let best = move(world, body.pos, want.x, STEP_HEIGHT, want.z)
    const upY = moveUpStretched(world, body.pos, want.x, want.z, STEP_HEIGHT)
    if (upY < STEP_HEIGHT) {
      const side = move(world, { x: body.pos.x, y: body.pos.y + upY, z: body.pos.z }, want.x, 0, want.z)
      const alt = { x: side.x, y: upY + side.y, z: side.z }
      if (h2(alt) > h2(best)) best = alt
    }
    if (h2(best) > h2(moved) + 1e-9) {
      const down = move(world, { x: body.pos.x + best.x, y: body.pos.y + best.y, z: body.pos.z + best.z }, 0, -best.y, 0)
      moved = { x: best.x, y: best.y + down.y, z: best.z }
    }
  }

  body.pos.x += moved.x
  body.pos.y += moved.y
  body.pos.z += moved.z

  body.collidedHorizontally =
    Math.abs(moved.x - want.x) > 1e-6 || Math.abs(moved.z - want.z) > 1e-6

  body.onGround = want.y < 0 && moved.y > want.y + 1e-6

  if (stuck) body.vel = { x: 0, y: 0, z: 0 }
  if (Math.abs(moved.x - want.x) > 1e-6) body.vel.x = 0
  if (Math.abs(moved.z - want.z) > 1e-6) body.vel.z = 0
  if (Math.abs(moved.y - want.y) > 1e-6) {
    // スライムに落ちると跳ね返る(しゃがんでいなければ)
    const bounce = body.onGround && want.y < 0 && !controls.sneak && world.getBlock(body.pos.x, body.pos.y - 0.2, body.pos.z)?.name === 'slime'
    body.vel.y = bounce ? -want.y : 0
  }
  // ソウルサンド・ハチミツの上は遅い
  const speedFactor = blockFactor(world, body.pos, SPEED_FACTOR)
  body.vel.x *= speedFactor
  body.vel.z *= speedFactor
  // はしご・ツタで壁に当たっているかジャンプしていれば登る
  if (climbing && (body.collidedHorizontally || controls.jump)) body.vel.y = CLIMB_UP

  // 落下距離(着地でリセット)
  if (body.onGround || body.inWater || climbing) body.fallDistance = 0
  else if (moved.y < 0) body.fallDistance -= moved.y

  // ==========================================================
  // 重力と摩擦
  // ==========================================================

  if (body.inWater) {
    // Java 版のサーバー(Geyser の向こう、body.javaRules)は、水の中の重力が 0.005(Java 1.13 から。泳いでいる(走っている)間は 0)。
    // 統合版は 0.02 を掛ける前に引く。(Geyser のサーバーで、水面で毎 tick 0.011 ずつ沈んでいるとみなされ、戻されていた)
    if (body.javaRules) body.vel.y = body.vel.y * WATER_FRICTION - (controls.sprint && body.headInWater ? 0 : 0.005)
    else body.vel.y = (body.vel.y - 0.02) * WATER_FRICTION
    body.vel.x *= WATER_FRICTION
    body.vel.z *= WATER_FRICTION
    // 水の中で壁にぶつかり、0.6上が空いていれば、岸へ上がれるように上へ押す(バニラと同じ)
    if (body.collidedHorizontally) {
      const up = move(world, body.pos, want.x, body.vel.y + 0.6, want.z)
      if (Math.abs(up.y - (body.vel.y + 0.6)) < 1e-6) body.vel.y = 0.3
    }
  } else {
    body.vel.y = (body.vel.y - GRAVITY) * AIR_DRAG

    // 摩擦は、この tick の初めに地面にいたかで決める(Java・統合版と同じ。跳んだ tick は地面の摩擦、着地した tick は空気の摩擦)
    // (前は動いたあとで決めていて、跳んだ tick に地面の摩擦がかからず、走りジャンプの空中で速すぎて、毎回 0.7 ほど戻されていた)
    const friction = wasOnGround ? (slip === 0.6 ? GROUND_FRICTION : slip * 0.91) : AIR_FRICTION
    body.vel.x *= friction
    body.vel.z *= friction
  }

  if (Math.abs(body.vel.x) < 0.003) body.vel.x = 0
  if (Math.abs(body.vel.z) < 0.003) body.vel.z = 0

  return body
}

// エリトラで滑空する1tick(Java版の式)。rocket = 花火で加速中か
function glide(world, body, yaw, pitch, rocket) {
  const yr = yaw * Math.PI / 180
  const pr = pitch * Math.PI / 180
  const look = { x: -Math.sin(yr) * Math.cos(pr), y: -Math.sin(pr), z: Math.cos(yr) * Math.cos(pr) }
  const v = body.vel

  // 花火: 見ている向きに加速
  if (rocket) {
    v.x += look.x * 0.1 + (look.x * 1.5 - v.x) * 0.5
    v.y += look.y * 0.1 + (look.y * 1.5 - v.y) * 0.5
    v.z += look.z * 0.1 + (look.z * 1.5 - v.z) * 0.5
  }

  const hLook = Math.hypot(look.x, look.z)
  const hVel = Math.hypot(v.x, v.z)
  let f = Math.cos(pr)
  f = f * f
  v.y += -0.08 + f * 0.06
  if (v.y < 0 && hLook > 0) {
    const lift = v.y * -0.1 * f
    v.x += look.x * lift / hLook
    v.y += lift
    v.z += look.z * lift / hLook
  }
  if (pr < 0 && hLook > 0) {
    const climb = hVel * -Math.sin(pr) * 0.04
    v.x += -look.x * climb / hLook
    v.y += climb * 3.2
    v.z += -look.z * climb / hLook
  }
  if (hLook > 0) {
    v.x += (look.x / hLook * hVel - v.x) * 0.1
    v.z += (look.z / hLook * hVel - v.z) * 0.1
  }
  v.x *= 0.99
  v.y *= 0.98
  v.z *= 0.99

  const want = { ...v }
  const moved = move(world, body.pos, want.x, want.y, want.z)
  body.pos.x += moved.x
  body.pos.y += moved.y
  body.pos.z += moved.z
  body.collidedHorizontally = Math.abs(moved.x - want.x) > 1e-6 || Math.abs(moved.z - want.z) > 1e-6
  body.onGround = want.y < 0 && moved.y > want.y + 1e-6
  if (body.collidedHorizontally) { v.x *= 0.3; v.z *= 0.3 }
  if (Math.abs(moved.y - want.y) > 1e-6) v.y = 0
  body.fallDistance = 0 // 滑空中は落下ダメージにならない(着地の速さで決まるが、ゆっくり降りる)
  updateWater(world, body)
  return body
}

module.exports = { WATERY, createBody, step, glide, unstuck, waterFlow, move, onClimbable, CLIMBABLE, WIDTH, HEIGHT }
