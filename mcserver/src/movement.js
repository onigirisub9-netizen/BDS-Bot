'use strict'
// ============================================================
// 動きの見張り(BDS の「サーバーが決める動き・巻き戻しあり」= server-auth-with-rewind と同じしくみ)
//
//  Minecraft は自分の動きを先に予測して動かし、毎 tick その入力(player_auth_input: スティック・走る・ジャンプ・しゃがむ)と
//  結果の位置を送ってくる。サーバーは同じ入力で、同じ物理(bot 用に本物の BDS で確かめた src/core/physics.js)で動きを計算し直し、
//  届いた位置と比べる。
//  BDS と同じ決まり(server.properties と同じ名前の設定):
//    player-movement-distance-threshold   ずれがこの距離(0.3 マス)を超えた tick で点数を 1 足す
//    player-movement-duration-threshold   ずれがこの時間(500ms)以上続き、
//    player-movement-score-threshold      点数が 20 以上になったら、
//    correct-player-movement              正しい位置へ戻す(correct_player_move_prediction。Minecraft はその tick に戻って入力をやり直す)
//  ずれが小さいとき(0.03 以下)はサーバーの計算を届いた位置に合わせる(小数の誤差)。それより大きく、0.3 以下のときは、
//  1 tick に 0.02 マスずつだけ寄せる(計算の小さなちがいは消えるが、少しずつ速く動くずるは積み重なって見つかる)。
//
//  形が正しく分からないブロック(柵・壁・ドア・ベッド・雪の層など)の近く、飛んでいる・滑空・乗り物・クリエイティブ・
//  瞬間移動やリスポーンの直後・近くのブロックが変わった直後は、見張らずに届いた位置を使う(まちがって引き戻さないため)。
// ============================================================
const path = require('path')
const physics = require(path.join(__dirname, '../../src/core/physics'))
const { World: BotWorld } = require(path.join(__dirname, '../../src/core/world'))

const EYE = 1.62
const SNAP = 0.03, PULL = 0.02
// 形が正しく分からないブロック(当たり判定のデータが向き・つながりで変わる物、ない物)
const UNSURE = /(fence|_wall$|^wall$|pane|iron_bars|door|gate|bed$|snow_layer|^snow$|chest|anvil|cauldron|hopper|lantern|bell|flower_pot|candle|skull|_head$|chain|lectern|grindstone|piston|dripleaf|scaffolding|web$|powder_snow|honey|bubble_column|lava|portal|_rod$|amethyst_cluster|_bud$|dripstone|sea_pickle|turtle_egg|cake|farmland|dirt_path|grass_path|mud$|bamboo|azalea|campfire|composter|conduit|daylight|stonecutter|enchanting|brewing|repeater|comparator|frame|banner|sign|chorus|cactus|sweet_berry|hanging|vault|trial_spawner|crafter|decorated_pot|shulker|barrier|moving_block|piston_arm|end_portal_frame|carpet|pressure_plate|rail|trapdoor|ladder|vine)/

let shared = null
function botWorld() {
  if (shared) return shared
  require(path.join(__dirname, '../../src/core/protocol-ext'))
  const mcData = require('minecraft-data')
  let data = null
  for (const v of ['bedrock_1.26.70', 'bedrock_1.26.60']) { try { data = mcData(v); if (data?.blockStates) break } catch (_) {} }
  shared = new BotWorld(data)
  return shared
}

// 自作サーバーのワールドを、物理の計算が読む形(getBlock → { name, boxes })にする
function adapter(game) {
  if (game._moveWorld) return game._moveWorld
  const bw = botWorld()
  const reg = () => game.registry
  const guessed = new Map()
  const a = {
    getBlock(x, y, z) {
      const h = game.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))
      const e = bw.palette.get(h)
      if (e) return e
      let g = guessed.get(h)
      if (!g) {
        const name = reg().blockName(h)
        const passable = /(^|_)(air|grass|fern|flower|sapling|torch|sign|banner|button|vine|vines|lichen|rail|fire|bush|shrub|petals|leaf_litter|dandelion|poppy|tulip|mushroom|roots|sprouts|water)($|_)/.test(name)
        g = { name, boxes: passable ? [] : /_slab$/.test(name) && !/double/.test(name) ? [[0, 0, 0, 1, 0.5, 1]] : [[0, 0, 0, 1, 1, 1]], unsure: !passable && !/_double_slab$|_bricks?$|^polished_|^chiseled_|_pillar$|^calcite$/.test(name) }
        guessed.set(h, g)
      }
      return g
    },
    isLoaded() { return true }
  }
  a.collisionBoxes = BotWorld.prototype.collisionBoxes.bind(a)
  a.stairBoxes = BotWorld.prototype.stairBoxes.bind(a)
  // 近くのブロックが変わった tick を覚える(柱のぼり・足もとを壊された、など)
  const changes = (game._moveChanges = new Map())
  const set = game.world.setBlock.bind(game.world)
  game.world.setBlock = (x, y, z, hash) => {
    const ok = set(x, y, z, hash)
    if (ok) changes.set((x >> 2) + ',' + (y >> 2) + ',' + (z >> 2), game.tickCount)
    return ok
  }
  return (game._moveWorld = a)
}

function cfg(game) {
  const c = game.config || {}
  return {
    on: c.correctPlayerMovement !== false,
    score: c.playerMovementScoreThreshold ?? 20,
    dist: c.playerMovementDistanceThreshold ?? 0.3,
    ms: c.playerMovementDurationThresholdMs ?? 500
  }
}

class MoveCheck {
  constructor(player) {
    this.p = player
    this.body = null
    this.score = 0
    this.badSince = 0
    this.grace = 20
    this.flying = false
    this.gliding = false
    this.corrections = 0
  }

  // 見張らずに、届いた位置・速さに合わせる
  resync(feet, vel) {
    this.body = physics.createBody({ ...feet })
    if (vel) this.body.vel = { x: vel.x, y: vel.y, z: vel.z }
    this.body.onGround = !!this.p.onGround
    this.score = 0
    this.badSince = 0
  }

  // サーバーが送った瞬間移動・リスポーン
  onTeleport(feet) { this.resync(feet); this.grace = Math.max(this.grace, 10) }
  // サーバーが送った速さ(ノックバック・爆発)。計算にも同じ速さを入れる(ノックバックを無視するずるが見つかる)
  onMotion(v) { if (this.body) this.body.vel = { x: v.x, y: v.y, z: v.z }; this.score = Math.max(0, this.score - 5) }

  near(pos, fn) {
    const w = adapter(this.p.game)
    for (let x = Math.floor(pos.x - 1.3); x <= Math.floor(pos.x + 1.3); x++)
      for (let y = Math.floor(pos.y - 1); y <= Math.floor(pos.y + 2.8); y++)
        for (let z = Math.floor(pos.z - 1.3); z <= Math.floor(pos.z + 1.3); z++) if (fn(w.getBlock(x, y, z), x, y, z)) return true
    return false
  }

  exempt(flags, feet) {
    const p = this.p
    if (flags.start_flying) this.flying = true
    if (flags.stop_flying) this.flying = false
    if (flags.start_gliding) this.gliding = true
    if (flags.stop_gliding) this.gliding = false
    if (!cfg(p.game).on) return 'off'
    if (!p.alive || p.gamemode === 'creative' || p.gamemode === 'spectator') return 'mode'
    if (this.flying || this.gliding || flags.start_swimming || flags.swimming || p.riding || p.mayFly) return 'fly'
    if (this.grace > 0) { this.grace--; return 'grace' }
    if (!this.body) return 'init'
    const g = p.game, changes = g._moveChanges
    if (changes?.size) {
      for (const pos of [feet, this.body.pos]) {
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          const t = changes.get(((Math.floor(pos.x) >> 2) + dx) + ',' + ((Math.floor(pos.y) >> 2) + dy) + ',' + ((Math.floor(pos.z) >> 2) + dz))
          if (t !== undefined && g.tickCount - t < 20) return 'changed'
        }
      }
      if (changes.size > 4096) for (const [k, t] of changes) if (g.tickCount - t > 40) changes.delete(k)
    }
    const unsure = b => b && (b.unsure || UNSURE.test(b.name))
    if (this.near(feet, unsure) || this.near(this.body.pos, unsure)) return 'block'
    return null
  }

  // 1 tick 分の入力を調べる。戻すべきなら、戻した位置(足もと)を返す
  check(pk, flags, feet) {
    const why = this.exempt(flags, feet)
    if (why) { this.resync(feet, pk.delta); return null }
    const c = cfg(this.p.game)
    const raw = (pk.raw_move_vector && (pk.raw_move_vector.x || pk.raw_move_vector.z)) ? pk.raw_move_vector : pk.move_vector || { x: 0, z: 0 }
    const sneak = !!(flags.sneaking || flags.sneak_down)
    let mvx = raw.x || 0, mvz = raw.z || 0
    // (しゃがみの 0.3 倍がもう掛かっている値なら、掛け直さない)
    const already = sneak && Math.hypot(mvx, mvz) <= 0.31 && Math.hypot(mvx, mvz) > 0
    const controls = {
      moveForward: already ? mvz / 0.3 : mvz,
      moveStrafe: -(already ? mvx / 0.3 : mvx), // (move_vector の x は左が +。物理は右が +)
      sprint: !!flags.sprinting,
      sneak,
      jump: !!(flags.jumping || flags.start_jumping || flags.jump_down || flags.auto_jumping_in_water)
    }
    const b = this.body
    physics.step(adapter(this.p.game), b, controls, pk.yaw)
    const err = Math.hypot(b.pos.x - feet.x, b.pos.y - feet.y, b.pos.z - feet.z)
    if (err <= SNAP) {
      b.pos = { ...feet }
      if (pk.delta && Math.hypot(pk.delta.x - b.vel.x, pk.delta.y - b.vel.y, pk.delta.z - b.vel.z) < 0.05) b.vel = { x: pk.delta.x, y: pk.delta.y, z: pk.delta.z }
    }
    if (err <= c.dist) {
      if (err > SNAP) for (const k of ['x', 'y', 'z']) b.pos[k] += Math.max(-PULL, Math.min(PULL, feet[k] - b.pos[k]))
      this.score = Math.max(0, this.score - 1)
      this.badSince = 0
      return null
    }
    this.score++
    if (process.env.MCSERVER_MOVE_DEBUG && this.score === 1) {
      const f = v => ['x', 'y', 'z'].map(k => v[k].toFixed(3)).join(',')
      const w = adapter(this.p.game)
      const at = (q, dy) => w.getBlock(q.x, q.y + dy, q.z)?.name
      this.p.game.log('[move] ' + this.p.name + ' ずれ ' + err.toFixed(3) + ' 計算=' + f(b.pos) + ' 届いた=' + f(feet) + ' 速さ計算=' + f(b.vel) + ' 届いた速さ=' + (pk.delta ? f(pk.delta) : '-') + ' 地面=' + b.onGround + ' 印=' + Object.keys(flags).filter(k => flags[k]).join('+') + ' mv=' + JSON.stringify(pk.move_vector) + ' 足もと=' + at(feet, -0.2) + '/' + at(feet, 0.1) + '/' + at(feet, 1.1))
    }
    const now = Date.now()
    if (!this.badSince) this.badSince = now
    if (this.score >= c.score && now - this.badSince >= c.ms) {
      this.score = 0
      this.badSince = 0
      this.corrections++
      this.p.send('correct_player_move_prediction', {
        prediction_type: 'player', position: { x: b.pos.x, y: b.pos.y + EYE, z: b.pos.z }, delta: { ...b.vel },
        rotation: { x: pk.pitch, z: pk.yaw }, angular_velocity: undefined, on_ground: !!b.onGround, tick: BigInt(pk.tick ?? 0)
      })
      if (process.env.MCSERVER_MOVE_DEBUG || this.corrections % 20 === 1) this.p.game.log('🛡️ ' + this.p.name + ' の動きを戻しました(ずれ ' + err.toFixed(2) + ' マス)')
      return { ...b.pos }
    }
    // (戻すまでの間は、ほかの人にはサーバーの計算の位置を見せる)
    return { ...b.pos, pending: true }
  }
}

module.exports = { MoveCheck }
