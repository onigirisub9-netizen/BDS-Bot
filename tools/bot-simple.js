// ============================================================
// Bedrock PvP Bot
//
// /sdcard/bot.js (Java版 mineflayer) の動きを Bedrock 版に移植したもの。
// Bedrock には mineflayer のような高レベルAPIがないので、
// 移動・物理・攻撃パケットを自前で処理する。
//
// 前提: フラットワールド(地面の高さが一定)。
//       ワールドのブロック情報は読まないので、障害物は
//       「サーバーに押し戻された = 引っかかった」で判定する。
// ============================================================

const { createClient } = require('../src/core/bedrock-client')

// ============================================================
// 設定
// ============================================================

const HOST = '127.0.0.1'
const PORT = 19132
const USERNAME = 'PvPBot'
const VERSION = '1.26.51'

// 狙う相手
const TARGET_PLAYERS = true
const TARGET_HOSTILE_MOBS = true
const TARGET_ANIMALS = false // 牛・羊なども狙うなら true

// 狙わないプレイヤー名
const IGNORE_PLAYERS = []

const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray',
  'bogged', 'wither_skeleton', 'creeper', 'spider', 'cave_spider',
  'witch', 'slime', 'magma_cube', 'pillager', 'vindicator', 'evoker',
  'ravager', 'blaze', 'piglin_brute', 'phantom', 'breeze', 'silverfish',
  'endermite', 'enderman', 'zoglin', 'hoglin', 'guardian'
])

const ANIMALS = new Set([
  'cow', 'pig', 'sheep', 'chicken', 'horse', 'donkey', 'mule', 'rabbit',
  'goat', 'llama', 'mooshroom', 'cat', 'wolf', 'fox', 'panda', 'camel'
])

const SEARCH_RANGE = 32
const ATTACK_RANGE = 3.0
const ATTACK_COOLDOWN = 500 // Bedrock の無敵時間(10tick)に合わせる

// ============================================================
// 物理定数 (1tick = 50ms)
// ============================================================

const TICK_MS = 50
const EYE_HEIGHT = 1.62
const WALK_SPEED = 0.216
const SPRINT_SPEED = 0.281
const JUMP_VELOCITY = 0.42
const GRAVITY = 0.08
const AIR_DRAG = 0.98
const GROUND_FRICTION = 0.546
const AIR_FRICTION = 0.91

// ============================================================
// 状態
// ============================================================

const self = {
  runtimeId: null,
  pos: { x: 0, y: 0, z: 0 }, // 足元の座標
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  onGround: true,
  groundY: null
}

// runtimeId(文字列) -> { id, type, name, pos }
const entities = new Map()
// uniqueId(文字列) -> runtimeId(文字列)
const uniqueToRuntime = new Map()

let target = null

let spawned = false
let dead = false
let respawning = false
let respawnRequested = false

let tick = 0n

let hurtTicks = 0
let knockbackTicks = 0

let correctionTicks = 0 // サーバーに押し戻された回数(引っかかり判定)
let jumpLockTicks = 0
let obstacleJumpCooldown = 0

let strafeDirection = 'left'

let lastAttackTime = 0

let lastVelocitySignature = ''
let lastVelocityTime = 0

// AI が決める入力
const controls = {
  forward: false,
  left: false,
  right: false,
  jump: false,
  sprint: false
}

// ============================================================
// CLIENT
// ============================================================

const client = createClient({
  host: HOST,
  port: PORT,
  username: USERNAME,
  version: VERSION
})

// ============================================================
// STOP
// ============================================================

function stopMovement() {
  controls.forward = false
  controls.left = false
  controls.right = false
  controls.jump = false
  controls.sprint = false
}

// ============================================================
// RESET
// ============================================================

function resetCombatState() {
  target = null

  hurtTicks = 0
  knockbackTicks = 0

  correctionTicks = 0
  jumpLockTicks = 0
  obstacleJumpCooldown = 0

  lastAttackTime = 0

  strafeDirection = 'left'

  self.vel = { x: 0, y: 0, z: 0 }

  stopMovement()
}

// ============================================================
// DISTANCE
// ============================================================

function distanceTo(entity) {
  if (!entity) return Infinity

  const dx = entity.pos.x - self.pos.x
  const dy = entity.pos.y - self.pos.y
  const dz = entity.pos.z - self.pos.z

  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

// ============================================================
// ENTITY TRACKING
// ============================================================

function key(id) {
  return String(id)
}

function shortType(entityType) {
  return entityType.replace('minecraft:', '')
}

function isTargetable(entity) {
  if (entity.type === 'player') {
    return TARGET_PLAYERS && !IGNORE_PLAYERS.includes(entity.name)
  }

  const name = entity.name
  if (HOSTILE_MOBS.has(name)) return TARGET_HOSTILE_MOBS
  if (ANIMALS.has(name)) return TARGET_ANIMALS

  return false
}

client.on('add_player', packet => {
  const id = key(packet.runtime_id)

  entities.set(id, {
    id,
    type: 'player',
    name: packet.username,
    pos: { ...packet.position }
  })

  if (packet.unique_entity_id !== undefined) {
    uniqueToRuntime.set(key(packet.unique_entity_id), id)
  }
})

client.on('add_entity', packet => {
  const id = key(packet.runtime_id)

  entities.set(id, {
    id,
    type: 'mob',
    name: shortType(packet.entity_type),
    pos: { ...packet.position }
  })

  uniqueToRuntime.set(key(packet.unique_id), id)
})

client.on('remove_entity', packet => {
  const unique = key(packet.entity_id_self)
  const id = uniqueToRuntime.get(unique) || unique

  entities.delete(id)
  uniqueToRuntime.delete(unique)

  if (target && target.id === id) {
    console.log('👋 TARGET消滅:', target.name)
    target = null
  }
})

// プレイヤーの move_player は目の高さなので足元に直す
client.on('move_player', packet => {
  const id = key(packet.runtime_id)

  if (id === self.runtimeId) {
    onServerCorrection(packet.position.y - EYE_HEIGHT, packet)
    return
  }

  const entity = entities.get(id)
  if (!entity) return

  entity.pos = {
    x: packet.position.x,
    y: packet.position.y - (entity.type === 'player' ? EYE_HEIGHT : 0),
    z: packet.position.z
  }
})

// PowerNukkitX はプレイヤーもMobも主にこれで位置を送ってくる
client.on('move_entity', packet => {
  const entity = entities.get(key(packet.runtime_entity_id))
  if (!entity) return

  entity.pos = {
    x: packet.position.x,
    y: packet.position.y - (entity.type === 'player' ? EYE_HEIGHT : 0),
    z: packet.position.z
  }
})

client.on('move_entity_delta', packet => {
  const entity = entities.get(key(packet.runtime_entity_id))
  if (!entity) return

  const offset = entity.type === 'player' ? EYE_HEIGHT : 0

  if (packet.x !== undefined && packet.x !== null) entity.pos.x = packet.x
  if (packet.y !== undefined && packet.y !== null) entity.pos.y = packet.y - offset
  if (packet.z !== undefined && packet.z !== null) entity.pos.z = packet.z
})

// ============================================================
// SERVER CORRECTION
//
// サーバーに位置を戻された = 壁などに引っかかった。
// ============================================================

function onServerCorrection(feetY, packet) {
  self.pos = { x: packet.position.x, y: feetY, z: packet.position.z }
  self.vel = { x: 0, y: 0, z: 0 }

  if (packet.on_ground) {
    self.groundY = feetY
    self.onGround = true
  }

  if (packet.mode === 'teleport') {
    self.groundY = feetY
    correctionTicks = 0
    return
  }

  correctionTicks++
}

client.on('correct_player_move_prediction', packet => {
  onServerCorrection(packet.position.y - EYE_HEIGHT, {
    position: packet.position,
    on_ground: packet.on_ground,
    mode: 'reset'
  })
})

// ============================================================
// TARGET
// ============================================================

function lookAtTarget() {
  if (!target) return

  const dx = target.pos.x - self.pos.x
  const dz = target.pos.z - self.pos.z

  // 胴体あたりを見る
  const dy = (target.pos.y + 1.2) - (self.pos.y + EYE_HEIGHT)

  const horizontal = Math.sqrt(dx * dx + dz * dz)

  self.yaw = -Math.atan2(dx, dz) * 180 / Math.PI
  self.pitch = -Math.atan2(dy, horizontal) * 180 / Math.PI
}

function findTarget() {
  if (dead || respawning) return null

  let best = null
  let bestDistance = Infinity

  for (const entity of entities.values()) {
    if (entity.id === self.runtimeId) continue
    if (!isTargetable(entity)) continue

    const distance = distanceTo(entity)

    // 近い対象を選択
    if (distance <= SEARCH_RANGE && distance < bestDistance) {
      best = entity
      bestDistance = distance
    }
  }

  if (best) {
    console.log(
      '🎯 TARGET:',
      best.name,
      'type=' + best.type,
      'id=' + best.id,
      'distance=' + bestDistance.toFixed(2)
    )
  }

  return best
}

// ============================================================
// JUMP
// ============================================================

function doJump() {
  if (jumpLockTicks > 0) return
  if (!self.onGround) return

  controls.jump = true
  jumpLockTicks = 12
}

// ============================================================
// ARM SWING
// ============================================================

function swingRightArm() {
  client.queue('animate', {
    action_id: 'swing_arm',
    runtime_entity_id: BigInt(self.runtimeId),
    data: 0,
    has_swing_source: false
  })
}

// ============================================================
// ATTACK
// ============================================================

function attackTarget(entity) {
  if (!entity) return
  if (dead || respawning) return
  if (entity.id === self.runtimeId) return

  const now = Date.now()

  if (now - lastAttackTime < ATTACK_COOLDOWN) {
    return
  }

  const d = distanceTo(entity)

  if (d > ATTACK_RANGE) return

  lastAttackTime = now

  // 腕振り(攻撃より先に送るのがバニラの順番)
  swingRightArm()

  client.queue('inventory_transaction', {
    transaction: {
      legacy: { legacy_request_id: 0 },
      transaction_type: 'item_use_on_entity',
      actions: [],
      transaction_data: {
        entity_runtime_id: BigInt(entity.id),
        action_type: 'attack',
        hotbar_slot: 0,
        held_item: { network_id: 0 },
        player_pos: {
          x: self.pos.x,
          y: self.pos.y + EYE_HEIGHT,
          z: self.pos.z
        },
        click_pos: { x: 0, y: 0, z: 0 }
      }
    }
  })

  console.log(
    '⚔️ ATTACK + SWING:',
    entity.name,
    'distance=' + d.toFixed(2)
  )
}

// ============================================================
// KNOCKBACK
// ============================================================

client.on('set_entity_motion', packet => {
  if (key(packet.runtime_entity_id) !== self.runtimeId) return
  if (dead || respawning) return

  const { x, y, z } = packet.velocity

  // スポーン時などに来る速度0のpacketは無視
  if (Math.hypot(x, y, z) < 0.01) return

  const signature = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`
  const now = Date.now()

  // 同じpacketが2回届くので重複は無視
  if (
    signature === lastVelocitySignature &&
    now - lastVelocityTime < 100
  ) {
    return
  }

  lastVelocitySignature = signature
  lastVelocityTime = now

  console.log(
    '💥 SERVER KB:',
    'x=', x.toFixed(3),
    'y=', y.toFixed(3),
    'z=', z.toFixed(3)
  )

  self.vel = { x, y, z }
  self.onGround = false

  knockbackTicks = 6
  correctionTicks = 0
})

// ============================================================
// DAMAGE / DEATH
// ============================================================

client.on('entity_event', packet => {
  if (key(packet.runtime_entity_id) !== self.runtimeId) return

  if (packet.event_id === 'hurt_animation') {
    hurtTicks = 4
  }
})

function onHealth(health) {
  if (health > 0) return
  if (dead) return

  console.log('💀 Bot死亡 → リスポーン待機')

  dead = true
  respawning = true

  resetCombatState()
}

client.on('set_health', packet => {
  onHealth(packet.health)
})

// PowerNukkitX は体力をこちらで送ってくる
client.on('update_attributes', packet => {
  if (key(packet.runtime_entity_id) !== self.runtimeId) return

  const health = packet.attributes.find(a => a.name === 'minecraft:health')
  if (health) onHealth(health.current)
})

// ============================================================
// RESPAWN
//
// state 0 = 死亡画面(サーバーがリスポーン地点を探している)
//           → 「リスポーン」ボタンを押す = state 2 を送る
// state 1 = サーバー準備完了 → 新しい位置で再開
// ============================================================

function pressRespawnButton(position) {
  client.queue('respawn', {
    position,
    state: 2,
    runtime_entity_id: BigInt(self.runtimeId)
  })

  client.queue('player_action', {
    runtime_entity_id: BigInt(self.runtimeId),
    action: 'respawn',
    position: { x: 0, y: 0, z: 0 },
    result_position: { x: 0, y: 0, z: 0 },
    face: -1
  })
}

client.on('respawn', packet => {
  if (packet.state === 0) {
    if (!dead) return
    if (respawnRequested) return // state 0 は2回届くことがある

    respawnRequested = true

    // 死亡画面で少し待ってからボタンを押す
    setTimeout(() => {
      console.log('🔄 リスポーンボタンを押す')
      pressRespawnButton(packet.position)
    }, 1000)
    return
  }

  if (packet.state !== 1) return

  // ログイン直後にも1回届く(この時は死亡していない)
  const wasDead = dead
  respawnRequested = false

  pressRespawnButton(packet.position)

  self.pos = {
    x: packet.position.x,
    y: packet.position.y - EYE_HEIGHT,
    z: packet.position.z
  }
  self.groundY = self.pos.y

  resetCombatState()

  dead = true
  respawning = true

  setTimeout(() => {
    dead = false
    respawning = false

    if (wasDead) {
      console.log('✅ Respawn完了 → AI再開')
    }
  }, 1000)
})

// ============================================================
// AI (1tickごと)
// ============================================================

function combatAI() {
  if (dead || respawning) return

  if (jumpLockTicks > 0) jumpLockTicks--
  if (obstacleJumpCooldown > 0) obstacleJumpCooldown--
  if (hurtTicks > 0) hurtTicks--
  if (knockbackTicks > 0) knockbackTicks--

  const inKB = knockbackTicks > 0

  // ==========================================================
  // TARGET
  // ==========================================================

  if (
    !target ||
    !entities.has(target.id) ||
    distanceTo(target) > SEARCH_RANGE + 8
  ) {
    target = findTarget()
  }

  if (!target) {
    stopMovement()
    return
  }

  lookAtTarget()

  const distance = distanceTo(target)

  // ==========================================================
  // 接近
  // ==========================================================

  if (distance > ATTACK_RANGE - 0.2) {
    controls.forward = true
    controls.sprint = true
    controls.left = false
    controls.right = false

    // 引っかかり脱出(サーバーに何度も押し戻された)
    if (
      !inKB &&
      hurtTicks <= 0 &&
      correctionTicks >= 3 &&
      obstacleJumpCooldown <= 0
    ) {
      doJump()

      strafeDirection = strafeDirection === 'left' ? 'right' : 'left'
      controls.left = strafeDirection === 'left'
      controls.right = strafeDirection === 'right'

      correctionTicks = 0
      obstacleJumpCooldown = 20
    }

    return
  }

  // ==========================================================
  // 近距離PvP
  // ==========================================================

  controls.forward = false
  controls.sprint = false
  controls.left = strafeDirection === 'left'
  controls.right = strafeDirection === 'right'

  if (Math.random() < 0.04) {
    strafeDirection = strafeDirection === 'left' ? 'right' : 'left'
  }

  // ジャンプ
  if (
    !inKB &&
    hurtTicks <= 0 &&
    jumpLockTicks <= 0 &&
    Math.random() < 0.025
  ) {
    doJump()
  }

  // 攻撃
  attackTarget(target)
}

// ============================================================
// PHYSICS
//
// 地面は groundY の平面とみなす(フラットワールド前提)。
// ============================================================

function physicsStep() {
  const yawRad = self.yaw * Math.PI / 180

  // 前方と右方向のベクトル
  const fx = -Math.sin(yawRad)
  const fz = Math.cos(yawRad)
  const rx = -fz
  const rz = fx

  let moveForward = controls.forward ? 1 : 0
  let moveRight = (controls.right ? 1 : 0) - (controls.left ? 1 : 0)

  const length = Math.hypot(moveForward, moveRight)
  if (length > 0) {
    moveForward /= length
    moveRight /= length
  }

  const inKB = knockbackTicks > 0
  const speed = controls.sprint && controls.forward ? SPRINT_SPEED : WALK_SPEED

  if (!inKB && self.onGround) {
    // 地上: 入力どおりの速度
    self.vel.x = (fx * moveForward + rx * moveRight) * speed
    self.vel.z = (fz * moveForward + rz * moveRight) * speed
  } else if (!inKB) {
    // 空中: 少しだけ操作できる
    self.vel.x += (fx * moveForward + rx * moveRight) * 0.02
    self.vel.z += (fz * moveForward + rz * moveRight) * 0.02
  }

  if (controls.jump && self.onGround) {
    self.vel.y = JUMP_VELOCITY
    self.onGround = false
  }
  controls.jump = false

  self.pos.x += self.vel.x
  self.pos.y += self.vel.y
  self.pos.z += self.vel.z

  self.vel.y = (self.vel.y - GRAVITY) * AIR_DRAG

  // 着地
  if (self.groundY !== null && self.pos.y <= self.groundY) {
    self.pos.y = self.groundY
    self.vel.y = 0
    self.onGround = true
  }

  // 摩擦(ノックバック中や空中の減速)
  const friction = self.onGround ? GROUND_FRICTION : AIR_FRICTION
  if (inKB || !self.onGround) {
    self.vel.x *= friction
    self.vel.z *= friction
  }

  return { moveForward, moveRight }
}

// ============================================================
// SEND INPUT
// ============================================================

function sendAuthInput({ moveForward, moveRight }) {
  const inputData = []

  if (controls.forward) inputData.push('up')
  if (controls.left) inputData.push('left')
  if (controls.right) inputData.push('right')
  if (controls.sprint && controls.forward) inputData.push('sprinting')
  if (self.vel.y > 0 && !self.onGround) inputData.push('jumping')

  const moveVector = { x: -moveRight, z: moveForward }

  client.queue('player_auth_input', {
    pitch: self.pitch,
    yaw: self.yaw,
    position: {
      x: self.pos.x,
      y: self.pos.y + EYE_HEIGHT,
      z: self.pos.z
    },
    move_vector: moveVector,
    head_yaw: self.yaw,
    input_data: inputData,
    input_mode: 'mouse',
    play_mode: 'normal',
    interaction_model: 'classic',
    interact_rotation: { x: self.pitch, z: self.yaw },
    tick: tick,
    delta: { ...self.vel },
    analogue_move_vector: moveVector,
    camera_orientation: {
      x: -Math.sin(self.yaw * Math.PI / 180),
      y: 0,
      z: Math.cos(self.yaw * Math.PI / 180)
    },
    raw_move_vector: moveVector
  })

  tick++
}

// ============================================================
// MAIN LOOP
// ============================================================

setInterval(() => {
  if (!spawned) return

  try {
    combatAI()
    const move = physicsStep()
    sendAuthInput(move)
  } catch (err) {
    console.log('⚠️ AI ERROR:', err.message)
  }
}, TICK_MS)

// ============================================================
// SPAWN
// ============================================================

client.on('start_game', packet => {
  self.runtimeId = key(packet.runtime_entity_id)

  self.pos = {
    x: packet.player_position.x,
    y: packet.player_position.y - EYE_HEIGHT,
    z: packet.player_position.z
  }
  self.groundY = self.pos.y

  tick = BigInt(packet.current_tick)
})

client.on('spawn', () => {
  spawned = true

  console.log('')
  console.log('======================================')
  console.log('🤖 Bedrock PvP Bot 起動')
  console.log('Minecraft: Bedrock ' + VERSION)
  console.log('Name: ' + USERNAME)
  console.log('Attack: inventory_transaction')
  console.log('Arm: SWING')
  console.log('Knockback: set_entity_motion')
  console.log('======================================')
  console.log('')
})

// ============================================================
// ERROR
// ============================================================

client.on('error', err => {
  console.log('❌ Bot error:', err.message)
})

client.on('kick', packet => {
  console.log('👢 Kicked:', packet.message || packet.reason)
  process.exit(1)
})

client.on('close', () => {
  console.log('🔌 切断されました')
  process.exit(1)
})

// ============================================================
// EXIT
// ============================================================

process.on('SIGINT', () => {
  console.log('🛑 Bot停止')

  try {
    client.disconnect()
  } catch (_) {}

  process.exit(0)
})
