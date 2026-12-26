'use strict'
// ============================================================
// モブ(動物・敵)
//   種類は MOB_TYPES に書く。プラグインからも api.registerMob(名前, 決まり) で足せる。
//   決まり(def):
//     id: 'minecraft:pig'(Minecraft のエンティティの名前。アドオンのエンティティも書ける)
//     name: 'ブタ'(倒されたときの文などに使う)
//     health: 10・speed: 1 tick に進むブロック数・hostile: 敵か
//     damage: 殴る強さ・ranged: 遠くから撃つ(スケルトン)・explode: 近くで爆発する(クリーパー)
//     burns: 昼の日なたで燃える・drops: [[アイテム名, 最小, 最大], ...]
//     spawn: 'day'(昼の草の上) / 'night'(夜) / 'never'(自然には出ない)
//     height: 当たりの高さ・onTick(mob): 毎 tick 呼ぶ(プラグイン用)
// ============================================================

// 全部のモブ(mob-data.js。値は Java 版)。考え方と動き方は mob-ai.js
const { MOBS } = require('./mob-data')
const HOSTILE_KINDS = new Set(['melee', 'ranged', 'creeper', 'spider', 'slime'])
const MOB_TYPES = {}
for (const [k, d] of Object.entries(MOBS)) {
  const hostile = !!(d.hostile || HOSTILE_KINDS.has(d.kind))
  const spawnKind = d.spawn ? { grass: 'day', night: 'night', water: 'water', water_hostile: 'water_hostile', cave: 'cave' }[d.spawn[0]] : 'never'
  MOB_TYPES[k] = { id: 'minecraft:' + k, ...d, hostile, spawn: spawnKind, weight: d.spawn ? d.spawn[1] : 0, damage: d.damage, burns: !!d.burns, drops: d.drops || [] }
}

// 通り抜けられるブロック(この上に立てない・この中を歩ける)
const PASSABLE = /^(air|cave_air|void_air|water|flowing_water|short_grass|tall_grass|fern|large_fern|dead_bush|seagrass|snow_layer|vine|torch|wall_torch|.*_flower|dandelion|poppy|blue_orchid|allium|azure_bluet|.*_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sweet_berry_bush|.*_sapling|.*_carpet|rail|.*_rail|redstone_wire|lever|.*_button|.*_pressure_plate|ladder|sugar_cane|wheat|carrots|potatoes|beetroot)$/

// (ワールド全体で、自然に出る数の上限。Java 版の 1 人分: 敵 70・動物 10・水 5+魚 20・コウモリ 15。config.mobCap で倍率を変えられる)
const MAX_NATURAL = { hostile: 70, passive: 10, water: 25, ambient: 15 }
const { AI, DIFF } = require('./mob-ai')

class Mob {
  constructor(game, type, def, pos) {
    this.game = game
    this.type = type
    this.def = def
    this.id = game.entityId()
    this.pos = { x: pos.x, y: pos.y, z: pos.z }
    this.yaw = Math.random() * 360
    this.health = def.health
    this.alive = true
    this.target = null // 歩いて行く先 {x,z}
    this.chasing = null // 追いかけているプレイヤー
    this.knock = { x: 0, z: 0 }
    this.vy = 0
    this.cool = 0
    this.fuse = 0
    this.sent = { x: pos.x, y: pos.y, z: pos.z, yaw: this.yaw }
    this.natural = false
    this.born = game.tickCount
    this.vel = { x: 0, y: 0, z: 0 }
    this.headYaw = this.yaw
    this.pitch = 0
    // (スライム・マグマキューブ: 大きさ 1・2・4。体力・強さ・当たり判定が変わる)
    if (def.kind === 'slime') {
      const size = pos.size || [1, 2, 4][Math.floor(Math.random() * 3)]
      this.size = size
      this.def = { ...def, width: 0.52 * size, height: 0.52 * size, health: size * size, damage: def.id === 'minecraft:magma_cube' ? size * 2 : size === 1 ? 0 : size === 2 ? 2 : 4 }
      this.health = this.def.health
    }
    if (pos.baby) this.baby = -24000
  }

  get name() { return this.def.name || this.type }

  addPacket() {
    return {
      unique_id: this.id, runtime_id: this.id, entity_type: this.def.id,
      position: { ...this.pos }, velocity: { x: 0, y: 0, z: 0 },
      pitch: 0, yaw: this.yaw, head_yaw: this.yaw, body_yaw: this.yaw,
      attributes: [{ name: 'minecraft:health', min: 0, value: this.health, max: this.def.health }],
      // (legacy_type も種類の番号(long = 7)にする。0 のままだと本物の Minecraft が「Type の値がちがう」と切る)
      metadata: [{ key: 'flags', type: 'long', legacy_type: 7, value: { breathing: true, has_collision: true, affected_by_gravity: this.def.kind !== 'flyer', can_climb: !!this.def.climbs, baby: this.baby < 0, sheared: !!this.sheared, can_fly: this.def.kind === 'flyer', swimmer: this.def.kind === 'swimmer' } },
        // (当たり判定の大きさ。送らないと大きさ 0 になり、本物の Minecraft で殴れない)
        { key: 'boundingbox_width', type: 'float', legacy_type: 3, value: this.def.width || 0.6 },
        { key: 'boundingbox_height', type: 'float', legacy_type: 3, value: this.def.height || 1.8 },
        { key: 'scale', type: 'float', legacy_type: 3, value: this.baby < 0 ? 0.5 : 1 },
        ...(this.size ? [{ key: 'variant', type: 'int', legacy_type: 2, value: this.size }] : []),
        { key: 'health', type: 'int', legacy_type: 2, value: Math.max(1, Math.ceil(this.health)) }],
      properties: { ints: [], floats: [] }, links: [], passenger_of_block: null
    }
  }
}

class MobManager {
  constructor(game) {
    this.game = game
    this.types = { ...MOB_TYPES }
    this.mobs = new Map() // runtime id → Mob
    this.ai = new AI(this)
  }

  register(type, def) {
    type = String(type).toLowerCase().replace(/^minecraft:/, '')
    if (!/^[a-z0-9_:.-]{1,64}$/.test(type)) throw new Error('モブの名前は英数字で: ' + type)
    const base = this.types[type] || {}
    this.types[type] = { health: 10, speed: 0.08, spawn: 'never', drops: [], height: 1.8, ...base, ...def, id: def.id || base.id || 'minecraft:' + type }
    return this.types[type]
  }

  // (番号は BigInt で持っている。Number で探すと見つからず、殴っても当たらなかった)
  get(id) { try { return this.mobs.get(BigInt(id)) } catch (_) { return undefined } }

  spawn(type, pos, { natural = false } = {}) {
    type = String(type).toLowerCase().replace(/^minecraft:/, '')
    const def = this.types[type]
    if (!def) throw new Error('モブ ' + type + ' はありません')
    const g = this.game
    const mob = new Mob(g, type, def, pos)
    mob.natural = natural
    if (g.plugins && !g.plugins.fire('mobSpawn', mob)) return null
    this.mobs.set(mob.id, mob)
    g.broadcast('add_entity', mob.addPacket())
    if (g.scripts) { const e = g.scripts.mc.wrapEntity(mob); g.scripts.fire('after', 'entitySpawn', { entity: e, cause: 'Spawned' }); g.scripts.fire('after', 'entityLoad', { entity: e }) }
    return mob
  }

  remove(mob) {
    if (!this.mobs.has(mob.id)) return
    const S = this.game.scripts
    if (S) S.fire('before', 'entityRemove', { removedEntity: S.mc.wrapEntity(mob) })
    this.mobs.delete(mob.id)
    if (S) S.fire('after', 'entityRemove', { removedEntityId: String(mob.id), typeId: mob.def.id })
    mob.alive = false
    this.game.broadcast('remove_entity', { entity_id_self: mob.id })
  }

  // 入ってきた人に、今いるモブを全部見せる
  showAll(player) {
    for (const m of this.mobs.values()) player.send('add_entity', m.addPacket())
    this.showCrystals(player)
  }

  // ---- ブロックの調べ ----
  passable(x, y, z) {
    const r = this.game.registry
    return PASSABLE.test(r.blockName(this.game.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))))
  }

  // (x,z) で y の近くの立てる高さ(足もと)。見つからなければ null
  groundNear(x, y, z, up = 1, down = 4) {
    const fy = Math.floor(y)
    for (let yy = fy + up; yy >= fy - down; yy--) {
      if (!this.passable(x, yy - 1, z) && this.passable(x, yy, z) && this.passable(x, yy + 1, z)) return yy
    }
    return null
  }

  // 空の下か(上に光をさえぎるブロックがない)
  underSky(pos) {
    for (let y = Math.floor(pos.y) + 2; y < Math.floor(pos.y) + 40; y++) if (!this.passable(pos.x, y, pos.z)) return false
    return true
  }

  isNight() { const t = this.game.world.time % 24000; return t >= 13000 && t <= 23000 }

  // ---- 毎 tick ----
  tick() {
    const g = this.game
    if (g.config.mobs === false || process.env.MCSERVER_NO_MOBS === '1') {
      if (this.mobs.size) for (const m of [...this.mobs.values()]) this.remove(m)
      return
    }
    if (g.tickCount % 100 === 0) this.naturalSpawn()
    if (g.config.difficulty === 'peaceful' && g.tickCount % 20 === 0) for (const m of [...this.mobs.values()]) if (m.def.hostile) this.remove(m)
    for (const m of [...this.mobs.values()]) {
      try { this.tickMob(m) } catch (e) { g.log('⚠️ モブ ' + m.type + ' のエラー: ' + e.message); this.remove(m) }
    }
    try { this.tickArrows() } catch (e) { g.log('⚠️ 矢のエラー: ' + e.message); this.arrows?.clear() }
  }

  players() { return [...this.game.players.values()].filter(p => p.alive && p.spawned) }

  nearestPlayer(m, range) {
    let best = null, bd = range * range
    for (const p of this.players()) {
      if (p.gamemode === 'creative' || p.gamemode === 'spectator') continue
      if (p.alive === false || (p.safeUntil && Date.now() < p.safeUntil)) continue // (起き上がってすぐの 5 秒は狙わない)
      const dx = p.pos.x - m.pos.x, dy = p.pos.y - m.pos.y, dz = p.pos.z - m.pos.z
      const d = dx * dx + dy * dy + dz * dz
      if (d < bd) { bd = d; best = p }
    }
    return best
  }

  tickMob(m) {
    const g = this.game
    if (!m.alive) return
    if (m.deadAt) { if (g.tickCount - m.deadAt > 20) this.remove(m); return }
    m.def.onTick?.(m)
    // 消える(Java: 敵・水の生き物・コウモリは、128 マスより遠いとすぐ、32 マスより遠いと 800 tick に 1 回)
    if (m.natural && !m.persistent && (m.def.hostile || ['swimmer', 'flyer'].includes(m.def.kind)) && g.tickCount % 20 === 0) {
      let nearest = Infinity
      for (const p of this.players()) nearest = Math.min(nearest, (p.pos.x - m.pos.x) ** 2 + (p.pos.y - m.pos.y) ** 2 + (p.pos.z - m.pos.z) ** 2)
      if (nearest > 128 * 128) return this.remove(m)
      if (nearest > 32 * 32 && Math.random() < 20 / 800) return this.remove(m)
    }
    // (プレイヤーから遠いモブは動かさない。Java の「シミュレーション距離」)
    let near = false
    for (const p of this.players()) if (Math.abs(p.pos.x - m.pos.x) < 96 && Math.abs(p.pos.z - m.pos.z) < 96) { near = true; break }
    if (!near) return
    // 昼の日なたで燃える(ヘルメットなし・水の外)
    if (m.def.burns && g.tickCount % 20 === 0 && !this.isNight() && this.underSky(m.pos) && !m.inWater) this.hurt(m, 1, null, true)
    if (!m.alive || m.deadAt) return
    if (m.def.teleports && (m.inWater || m.teleportNow)) { m.teleportNow = false; this.teleportRandom(m) }
    this.ai.tick(m)
    if (!m.alive || m.deadAt) return
    this.sendMove(m)
  }

  // 動きを見せる(BDS と同じ: 2 tick ごとに、変わった値だけを move_entity_delta で送る。ticks: 2 で
  //  「2 tick かけてなめらかにつなぐ」と伝えるので、Minecraft が間を補って動かす。
  //  ジャンプ・ノックバックで速さが大きく変わったら set_entity_motion も送る(Minecraft がその先を予測して動かす))
  sendMove(m) {
    const g = this.game
    const v = m.vel || { x: 0, y: 0, z: 0 }
    const lv = m.sentVel || { x: 0, y: 0, z: 0 }
    if (Math.hypot(v.x - lv.x, v.y - lv.y, v.z - lv.z) > 0.12) {
      m.sentVel = { ...v }
      g.broadcast('set_entity_motion', { runtime_entity_id: m.id, velocity: { ...v }, tick: BigInt(g.tickCount) })
    } else if (Math.hypot(v.x, v.y, v.z) < 0.01) m.sentVel = { x: 0, y: 0, z: 0 }
    if ((g.tickCount + Number(m.id % 2n)) % 2 !== 0) return
    deltaMove(g, m.id, m, m.pos, { pitch: m.pitch, yaw: m.yaw, head: m.headYaw }, !!m.onGround)
  }

  // エンダーマン: 32 マス以内のどこかへ
  teleportRandom(m) {
    for (let i = 0; i < 16; i++) {
      const x = m.pos.x + (Math.random() - 0.5) * 64, z = m.pos.z + (Math.random() - 0.5) * 64
      const y = this.groundNear(x, m.pos.y, z, 16, 32)
      if (y == null || /water|lava/.test(this.game.registry.blockName(this.game.world.getBlock(Math.floor(x), y, Math.floor(z))))) continue
      this.game.broadcast('level_sound_event', { sound_id: 'Teleport', position: { ...m.pos }, extra_data: -1, entity_type: m.def.id, is_baby_mob: false, is_global: false, entity_unique_id: BigInt(m.id) })
      m.pos = { x: Math.floor(x) + 0.5, y, z: Math.floor(z) + 0.5 }
      m.path = null
      return true
    }
    return false
  }

  // ---- 攻撃 ----
  // 殴る(相手は人でもモブでもよい。人へのダメージは難しさで変わる: イージー 半分+1・ハード 1.5 倍)
  attack(m, t, amount) {
    if (!t) return
    if (t.gamemode !== undefined) {
      const diff = this.game.config.difficulty
      if (diff === 'peaceful') return
      if (diff === 'easy') amount = Math.min(amount / 2 + 1, amount)
      if (diff === 'hard') amount = amount * 1.5
      this.hitPlayer(m, t, Math.round(amount * 2) / 2, m.def.knock || 0)
    } else this.hurt(t, amount, m)
  }

  swing(m) { this.game.broadcast('animate', { action_id: 'swing_arm', runtime_entity_id: m.id, data: 0, swing_source: 'none' }) }
  fuseSound(m) { this.game.broadcast('level_sound_event', { sound_id: 'Fuse', position: { ...m.pos }, extra_data: -1, entity_type: m.def.id, is_baby_mob: false, is_global: false, entity_unique_id: BigInt(m.id) }) }

  // ---- 飛ぶ物(矢・雪玉・火の玉など) ----
  // spec: { proj: 'arrow' など, damage, explode(爆発の強さ), bow(弓: 速さ 1.6・ぶれは難しさで変わる) }
  shoot(m, t, spec) {
    const g = this.game
    const kind = spec.proj || 'arrow'
    const eye = (m.def.height || 1.8) * 0.85
    const from = { x: m.pos.x, y: m.pos.y + eye, z: m.pos.z }
    const to = { x: t.pos.x, y: t.pos.y + ((t.def?.height) || 1.8) * 0.6, z: t.pos.z }
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
    const dist = Math.hypot(dx, dz) || 1
    const gravity = /arrow|snowball|potion|spit|egg/.test(kind) ? 0.05 : 0
    const speed = kind === 'arrow' ? 1.6 : /fireball|skull|bullet/.test(kind) ? 0.6 : 1.2
    const inacc = spec.bow ? (14 - DIFF[g.config.difficulty] * 4) : 6
    const n = Math.max(1, dist / speed)
    const spread = () => (Math.random() - 0.5) * 0.0075 * inacc * speed * 2
    const v = { x: dx / n + spread(), y: dy / n + gravity * n * 0.5 + (gravity ? dist * 0.2 / n * 0.2 : 0) + spread(), z: dz / n + spread() }
    if (kind === 'evocation_fang') { // (牙は足もとから出る: すぐ当てる)
      g.broadcast('level_sound_event', { sound_id: 'Fang', position: { ...t.pos }, extra_data: -1, entity_type: '', is_baby_mob: false, is_global: false, entity_unique_id: -1n })
      return this.attack(m, t, spec.damage || 6)
    }
    const a = { id: g.entityId(), pos: from, v, owner: m, born: g.tickCount, damage: spec.damage ?? 2, gravity, kind, explode: spec.explode || 0, bow: !!spec.bow }
    this.arrows = this.arrows || new Map()
    this.arrows.set(a.id, a)
    const yaw = Math.atan2(-v.x, v.z) * 180 / Math.PI
    g.broadcast('add_entity', { unique_id: a.id, runtime_id: a.id, entity_type: 'minecraft:' + kind, position: { ...from }, velocity: { ...v }, pitch: 0, yaw, head_yaw: yaw, body_yaw: yaw,
      attributes: [], metadata: [{ key: 'flags', type: 'long', legacy_type: 7, value: { has_collision: true, affected_by_gravity: gravity > 0 } },
        { key: 'owner_eid', type: 'long', legacy_type: 7, value: BigInt(m.id) }],
      properties: { ints: [], floats: [] }, links: [], passenger_of_block: null })
    if (spec.bow) g.broadcast('level_sound_event', { sound_id: 'Bow', position: { ...m.pos }, extra_data: -1, entity_type: m.def.id, is_baby_mob: false, is_global: false, entity_unique_id: BigInt(m.id) })
  }
  shootArrow(m, p) { return this.shoot(m, p, { proj: 'arrow', damage: 2, bow: true }) }

  tickArrows() {
    if (!this.arrows || !this.arrows.size) return
    const g = this.game
    for (const a of [...this.arrows.values()]) {
      const steps = 4
      let hit = null, stuck = false
      for (let i = 0; i < steps && !hit && !stuck; i++) {
        a.pos.x += a.v.x / steps; a.pos.y += a.v.y / steps; a.pos.z += a.v.z / steps
        if (!this.passable(a.pos.x, a.pos.y, a.pos.z)) { stuck = true; break }
        for (const p of this.players()) {
          if (!p.alive || p.gamemode === 'creative' || p.gamemode === 'spectator') continue
          if (Math.abs(p.pos.x - a.pos.x) < 0.4 && Math.abs(p.pos.z - a.pos.z) < 0.4 && a.pos.y > p.pos.y - 0.1 && a.pos.y < p.pos.y + 1.9) { hit = p; break }
        }
        if (!hit) for (const m of this.mobs.values()) {
          if (m === a.owner || !m.alive || m.deadAt) continue
          const hw = (m.def.width || 0.6) / 2 + 0.1
          if (Math.abs(m.pos.x - a.pos.x) < hw && Math.abs(m.pos.z - a.pos.z) < hw && a.pos.y > m.pos.y - 0.1 && a.pos.y < m.pos.y + (m.def.height || 1.8)) { hit = m; break }
        }
      }
      a.v.y -= a.gravity; a.v.x *= 0.99; a.v.y *= 0.99; a.v.z *= 0.99
      if (hit) {
        // (矢のダメージ: Java は 速さ × 2 を切り上げ。少しふれる)
        const dmg = a.bow ? Math.ceil(Math.hypot(a.v.x, a.v.y, a.v.z) * 2) + Math.floor(Math.random() * 2) : a.damage
        if (dmg > 0) this.attack(a.owner, hit, dmg)
        if (hit.gamemode === undefined && a.owner?.alive && !hit.deadAt && hit.def && !hit.def.hostile && !hit.target) hit.target = a.owner // (撃たれたら覚える)
      }
      if (a.explode && (hit || stuck)) this.explodeAt(a.pos, a.explode, a.owner)
      if (hit || stuck || g.tickCount - a.born > 100) {
        this.arrows.delete(a.id)
        g.broadcast('remove_entity', { entity_id_self: a.id })
      }
    }
  }

  hitPlayer(m, p, amount, knock = 0) {
    if (!p.alive) return
    const now = Date.now()
    if (now - (p.hurtAt || 0) < 450) return // (無敵時間 10 tick)
    p.hurtAt = now
    p.damage(amount, 'は ' + (m?.name || '何か') + ' に倒された', { name: m?.name })
    require('./food').exhaust(p, 0.1)
    if (!m?.pos) return
    // (ノックバック: Java は 0.4。ゴーレムなどは強い)
    const dx = p.pos.x - m.pos.x, dz = p.pos.z - m.pos.z
    const len = Math.hypot(dx, dz) || 1
    const k = 0.4 + knock * 0.5
    p.send('set_entity_motion', { runtime_entity_id: p.id, velocity: { x: (dx / len) * k, y: Math.min(0.4 + knock * 0.2, 0.6), z: (dz / len) * k }, tick: 0n })
  }

  explode(m) {
    this.explodeAt({ ...m.pos }, 3, m)
    this.game.plugins?.fire('mobExplode', m, { ...m.pos })
    this.remove(m)
  }

  // ---- エンドクリスタル(置く・殴ると爆発・爆発で連鎖) ----
  crystalPacket(c) {
    return { unique_id: c.id, runtime_id: c.id, entity_type: 'minecraft:ender_crystal', position: { ...c.pos }, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, head_yaw: 0, body_yaw: 0, attributes: [], metadata: [{ key: 'flags', type: 'long', legacy_type: 7, value: { has_collision: true, affected_by_gravity: false, fire_immune: true } }], properties: { ints: [], floats: [] }, links: [], passenger_of_block: null }
  }
  spawnCrystal(pos) {
    this.crystals = this.crystals || new Map()
    const c = { id: this.game.entityId(), pos: { x: pos.x, y: pos.y, z: pos.z } }
    this.crystals.set(c.id, c)
    this.game.broadcast('add_entity', this.crystalPacket(c))
    return c
  }
  detonateCrystal(id, by) {
    if (!this.crystals) return
    let c; try { c = this.crystals.get(BigInt(id)) } catch (_) { return }
    if (!c) return
    this.crystals.delete(c.id)
    this.game.broadcast('remove_entity', { entity_id_self: c.id })
    this.explodeAt({ ...c.pos }, 6, by)
  }
  showCrystals(player) {
    if (!this.crystals) return
    for (const c of this.crystals.values()) player.send('add_entity', this.crystalPacket(c))
  }

  // 爆発(Java: 強さ×2 マスまで。ダメージ = ((1-距離/(強さ×2))² + (1-距離/(強さ×2))) / 2 × 7 × 強さ×2 + 1)
  //  (ブロックは壊さない。人のワールドを壊さないため。プラグインの mobExplode で壊すこともできる)
  explodeAt(pos, power, by) {
    const g = this.game
    g.broadcast('level_event', { event: 'particle_explosion', position: { x: pos.x, y: pos.y + 1, z: pos.z }, data: 0 })
    g.broadcast('level_sound_event', { sound_id: 'Explode', position: pos, extra_data: -1, entity_type: '', is_baby_mob: false, is_global: false, entity_unique_id: -1n })
    const r = power * 2
    const hitOne = (e, isPlayer) => {
      const d = Math.hypot(e.pos.x - pos.x, e.pos.y + 0.9 - pos.y, e.pos.z - pos.z)
      if (d >= r) return
      const impact = 1 - d / r
      const dmg = Math.floor((impact * impact + impact) / 2 * 7 * r + 1)
      if (isPlayer) { if (e.gamemode === 'creative' || e.gamemode === 'spectator') return; e.hurtAt = 0; this.attack(by, e, dmg) }
      else if (e !== by) this.hurt(e, dmg, by)
    }
    for (const p of this.players()) hitOne(p, true)
    for (const e of [...this.mobs.values()]) if (e.alive && !e.deadAt) hitOne(e, false)
    // 近くのエンドクリスタルを連鎖で爆発させる(クリスタル PvP のコンボ)
    if (this.crystals) for (const c of [...this.crystals.values()]) {
      const d = Math.hypot(c.pos.x - pos.x, c.pos.y - pos.y, c.pos.z - pos.z)
      if (d < r && this.crystals.has(c.id)) { this.crystals.delete(c.id); this.game.broadcast('remove_entity', { entity_id_self: c.id }); setTimeout(() => this.explodeAt({ ...c.pos }, 6, by), 0) }
    }
  }

  // プレイヤーなどに殴られた
  hurt(m, amount, attacker = null, quiet = false) {
    const g = this.game
    if (!m.alive || m.deadAt) return
    if (g.plugins && !g.plugins.fire('mobHurt', m, amount, attacker)) return
    const S = g.scripts
    const src = { cause: attacker ? 'entityAttack' : quiet ? 'fireTick' : 'none', damagingEntity: attacker?.pos ? S?.mc.wrapEntity(attacker) : undefined }
    if (S?.has('before', 'entityHurt')) { const ev = S.fire('before', 'entityHurt', { hurtEntity: S.mc.wrapEntity(m), damage: amount, damageSource: src, cancel: false }); if (ev.cancel) return; amount = ev.damage }
    m.health -= amount
    if (S) S.fire('after', 'entityHurt', { hurtEntity: S.mc.wrapEntity(m), damage: amount, damageSource: src })
    g.broadcast('entity_event', { runtime_entity_id: m.id, event_id: 'hurt_animation', data: 0 })
    if (!quiet) g.broadcast('level_sound_event', { sound_id: 'Hurt', position: { ...m.pos }, extra_data: -1, entity_type: m.def.id, is_baby_mob: false, is_global: false, entity_unique_id: BigInt(m.id) })
    // (Java: 殴られた動物・村人は 100 tick 逃げる。ノックバック 0.4・上へ 0.4)
    m.panicUntil = g.tickCount + 100
    m.panicFrom = attacker?.pos ? { ...attacker.pos } : null
    if (attacker?.pos) {
      const dx = m.pos.x - attacker.pos.x, dz = m.pos.z - attacker.pos.z
      const len = Math.hypot(dx, dz) || 1
      if (m.vel && m.def.knock === undefined) { m.vel.x = m.vel.x / 2 + (dx / len) * 0.4; m.vel.z = m.vel.z / 2 + (dz / len) * 0.4; if (m.onGround) m.vel.y = Math.min(0.4, m.vel.y / 2 + 0.4) }
      // (反撃: 敵・中立・ゴーレムは殴った相手を狙う。ゾンビピグリンは仲間もいっしょに怒る)
      if (attacker !== m && (m.def.hostile || ['neutral', 'golem'].includes(m.def.kind) || m.def.neutral)) {
        m.target = attacker; m.angry = true
        if (m.def.group) for (const o of this.mobs.values()) if (o.type === m.type && o !== m && (o.pos.x - m.pos.x) ** 2 + (o.pos.z - m.pos.z) ** 2 < 32 * 32) { o.target = attacker; o.angry = true }
      }
      if (m.def.teleports && Math.random() < 0.5) m.teleportNow = true
    }
    if (m.health <= 0) this.die(m, attacker)
  }

  die(m, killer) {
    const g = this.game
    m.deadAt = g.tickCount
    // (スライム: 小さいスライムに分かれる)
    if (m.def.split && m.size > 1) {
      const n = 2 + Math.floor(Math.random() * 3)
      for (let i = 0; i < n; i++) try { this.spawn(m.type, { x: m.pos.x + (Math.random() - 0.5) * m.size / 2, y: m.pos.y + 0.5, z: m.pos.z + (Math.random() - 0.5) * m.size / 2, size: m.size / 2 }, { natural: m.natural }) } catch (_) {}
    }
    if (m.baby < 0) m.def = { ...m.def, drops: [], loot: [] } // (子どもは何も落とさない)
    if (m.size && m.size > 1 && m.def.kind === 'slime' && m.def.id === 'minecraft:slime') m.def = { ...m.def, drops: [] } // (スライムボールは小さいのだけ)
    g.broadcast('entity_event', { runtime_entity_id: m.id, event_id: 'death_animation', data: 0 })
    g.plugins?.fire('mobDeath', m, killer)
    if (g.scripts) g.scripts.fire('after', 'entityDie', { deadEntity: g.scripts.mc.wrapEntity(m), damageSource: { cause: killer ? 'entityAttack' : 'none', damagingEntity: killer?.pos ? g.scripts.mc.wrapEntity(killer) : undefined } })
    const { makeItem } = require('./inventory')
    // (アドオンの loot_tables: プールごとに、重みで1つ選ぶ)
    for (const pool of m.def.loot || []) {
      const rolls = typeof pool.rolls === 'object' ? pool.rolls.min + Math.floor(Math.random() * (pool.rolls.max - pool.rolls.min + 1)) : (pool.rolls || 1)
      const entries = (pool.entries || []).filter(e => e.type === 'item' || e.type === 'empty')
      const total = entries.reduce((s, e) => s + (e.weight || 1), 0)
      for (let r = 0; r < rolls && total > 0; r++) {
        let x = Math.random() * total, pick = entries[0]
        for (const e of entries) { x -= e.weight || 1; if (x <= 0) { pick = e; break } }
        if (!pick || pick.type !== 'item') continue
        const sc = (pick.functions || []).find(fn => fn.function === 'set_count')?.count
        const n = typeof sc === 'object' ? sc.min + Math.floor(Math.random() * (sc.max - sc.min + 1)) : (sc || 1)
        const item = makeItem(g.registry, String(pick.name).replace(/^minecraft:/, ''), n)
        if (item) g.dropItem(item, { x: m.pos.x, y: m.pos.y + 0.5, z: m.pos.z })
      }
    }
    for (const [name, min, max] of m.def.drops || []) {
      const n = min + Math.floor(Math.random() * (max - min + 1))
      if (n <= 0) continue
      const item = makeItem(g.registry, name, n)
      if (item) g.dropItem(item, { x: m.pos.x, y: m.pos.y + 0.5, z: m.pos.z }, { x: (Math.random() - 0.5) * 0.2, y: 0.2, z: (Math.random() - 0.5) * 0.2 })
    }
  }

  // ---- 動物とのやりとり ----
  // 右クリック(使う): 食べ物で子どもを作る・子どもを早く大きくする・バケツで牛乳・ハサミで毛を刈る
  interact(m, player) {
    const g = this.game
    const held = player.inventory?.held()
    if (!held || !m.alive || m.deadAt) return false
    const d = m.def
    const use = n => { if (player.gamemode === 'creative') return; held.count -= n; if (held.count <= 0) player.inventory.inv[player.inventory.selected] = null }
    const give = name => { const it = require('./inventory').makeItem(g.registry, name, 1); if (!it) return; if (!player.inventory.add?.(it)) g.dropItem(it, player.pos) }
    if (d.foods && d.foods.includes(held.name) && d.kind !== 'flyer') {
      if (m.baby < 0) { use(1); m.baby = Math.min(0, m.baby + Math.floor(-m.baby * 0.1)); this.loveParticles(m); player.sendInventory?.(); return true }
      if (!m.loveTicks && !m.breedCool && !['mule', 'skeleton_horse', 'zombie_horse'].includes(m.type)) { use(1); m.loveTicks = 600; this.loveParticles(m); player.sendInventory?.(); return true }
      return false
    }
    if ((m.type === 'cow' || m.type === 'mooshroom') && held.name === 'bucket' && !(m.baby < 0)) { use(1); give('milk_bucket'); player.sendInventory?.(); return true }
    if (m.type === 'mooshroom' && held.name === 'bowl' && !(m.baby < 0)) { use(1); give('mushroom_stew'); player.sendInventory?.(); return true }
    if (m.type === 'sheep' && held.name === 'shears' && !m.sheared && !(m.baby < 0)) {
      m.sheared = true; this.updateFlags(m)
      const n = 1 + Math.floor(Math.random() * 3)
      const it = require('./inventory').makeItem(g.registry, 'white_wool', n)
      if (it) g.dropItem(it, { x: m.pos.x, y: m.pos.y + 1, z: m.pos.z })
      return true
    }
    return false
  }

  loveParticles(m) { this.game.broadcast('entity_event', { runtime_entity_id: m.id, event_id: 'love_particles', data: 0 }) }

  // 子どもを作る(Java: 恋の時間 600 tick・3 マス以内に 60 tick → 子ども。親は 6000 tick 休む)
  breed(a, b) {
    a.loveTicks = b.loveTicks = 0
    a.breedCool = b.breedCool = 6000
    a.breedTimer = b.breedTimer = 0
    const baby = this.spawn(a.type, { x: (a.pos.x + b.pos.x) / 2, y: Math.max(a.pos.y, b.pos.y), z: (a.pos.z + b.pos.z) / 2, baby: true })
    if (baby) { baby.persistent = true; this.loveParticles(baby) }
    // (経験値 1〜7: まだ経験値のしくみが無いので出さない)
  }

  // 子どもが大きくなった
  grow(m) { m.baby = 0; this.updateFlags(m) }

  updateFlags(m) {
    const p = m.addPacket()
    this.game.broadcast('set_entity_data', { runtime_entity_id: m.id, metadata: p.metadata, properties: { ints: [], floats: [] }, tick: BigInt(this.game.tickCount) })
  }

  // ヒツジ: 草を食べる(足もとの草 → なくなる、下の草ブロック → 土)。毛が生える
  eatGrass(m) {
    const g = this.game, w = g.world
    const x = Math.floor(m.pos.x), y = Math.floor(m.pos.y), z = Math.floor(m.pos.z)
    const here = g.registry.blockName(w.getBlock(x, y, z)), below = g.registry.blockName(w.getBlock(x, y - 1, z))
    let ate = false
    if (/^(short_grass|tall_grass|fern)$/.test(here)) { g.setBlock ? g.setBlock(x, y, z, g.registry.AIR) : w.setBlock(x, y, z, g.registry.AIR); ate = true }
    else if (below === 'grass_block') { const dirt = g.registry.block('dirt'); g.setBlock ? g.setBlock(x, y - 1, z, dirt) : w.setBlock(x, y - 1, z, dirt); ate = true }
    if (!ate) return
    g.broadcast('entity_event', { runtime_entity_id: m.id, event_id: 'eat_grass_animation', data: 0 })
    if (m.sheared) { m.sheared = false; this.updateFlags(m) }
    if (m.baby < 0) m.baby = Math.min(0, m.baby + 1200)
  }

  // 足もとに物を落とす(ニワトリの卵など)
  dropAt(m, name) {
    const it = require('./inventory').makeItem(this.game.registry, name, 1)
    if (it) this.game.dropItem(it, { x: m.pos.x, y: m.pos.y + 0.3, z: m.pos.z })
    this.game.broadcast('level_sound_event', { sound_id: 'Plop', position: { ...m.pos }, extra_data: -1, entity_type: m.def.id, is_baby_mob: false, is_global: false, entity_unique_id: BigInt(m.id) })
  }

  // ---- 自然に出る ----
  // Java 版のように: 人のまわり 24〜64 マスに、種類ごとの上限まで
  //   敵: 夜の空の下か、地下の暗い所・動物: 昼の草の上・水の生き物: 水の中・コウモリ: 地下の暗い所
  naturalSpawn() {
    const g = this.game
    const scale = Number(g.config.mobCap ?? 1)
    const caps = Object.fromEntries(Object.entries(MAX_NATURAL).map(([k, v]) => [k, Math.round(v * scale)]))
    const night = this.isNight()
    const peaceful = g.config.difficulty === 'peaceful'
    const groupOf = d => d.spawn === 'water' ? 'water' : d.spawn === 'cave' ? 'ambient' : d.hostile ? 'hostile' : 'passive'
    const counts = { hostile: 0, passive: 0, water: 0, ambient: 0 }
    for (const m of this.mobs.values()) if (m.natural) counts[groupOf(m.def)]++
    const kinds = Object.entries(this.types).filter(([, d]) => d.spawn && d.spawn !== 'never' && d.weight > 0)
    const pickWeighted = list => { const total = list.reduce((s, [, d]) => s + d.weight, 0); let r = Math.random() * total; for (const e of list) { r -= e[1].weight; if (r <= 0) return e } return list[0] }
    for (const p of this.players()) {
      for (let tries = 0; tries < 4; tries++) {
        const ang = Math.random() * Math.PI * 2, dist = 24 + Math.random() * 40
        const x = Math.floor(p.pos.x + Math.cos(ang) * dist) + 0.5, z = Math.floor(p.pos.z + Math.sin(ang) * dist) + 0.5
        const cx = Math.floor(x) >> 4, cz = Math.floor(z) >> 4
        if (!p.loaded?.has(cx + ',' + cz)) continue
        // (場所を決める: 地面か水の中か、地下か)
        const yUnder = Math.floor(p.pos.y + (Math.random() - 0.5) * 30)
        const y = this.groundNear(x, Math.random() < 0.5 ? yUnder : p.pos.y, z, 16, 24)
        if (y == null) continue
        const here = g.registry.blockName(g.world.getBlock(Math.floor(x), y, Math.floor(z)))
        const below = g.registry.blockName(g.world.getBlock(Math.floor(x), y - 1, Math.floor(z)))
        const inWater = /water/.test(here)
        const sky = this.underSky({ x, y, z })
        let want
        if (inWater) want = Math.random() < 0.15 && !peaceful && night ? 'water_hostile' : 'water'
        else if (!sky) want = Math.random() < 0.3 ? 'cave' : 'night' // (地下はいつも暗い)
        else if (night) want = 'night'
        else want = 'day'
        if (want === 'night' && peaceful) continue
        if (want === 'day' && !/^(grass_block|grass|snow_layer|snow|sand|podzol|mycelium)$/.test(below)) continue
        if (!inWater && /water|lava|leaves|glass|ice/.test(below)) continue
        const list = kinds.filter(([, d]) => d.spawn === want)
        if (!list.length) continue
        const [type, d] = pickWeighted(list)
        const group = groupOf(d)
        if (counts[group] >= caps[group]) continue
        // (Java は 24 マスより近くには出さない)
        if (Math.hypot(p.pos.x - x, p.pos.y - y, p.pos.z - z) < 24) continue
        const n = want === 'day' ? 2 + Math.floor(Math.random() * 3) : want === 'water' ? 1 + Math.floor(Math.random() * 4) : want === 'cave' ? 1 + Math.floor(Math.random() * 2) : 1
        for (let i = 0; i < n && counts[group] < caps[group]; i++) {
          const pos = { x: x + (Math.random() - 0.5) * 3, y: y + (inWater ? Math.random() : 0), z: z + (Math.random() - 0.5) * 3 }
          if (want === 'day' && Math.random() < 0.05) pos.baby = true
          const mob = this.spawn(type, pos, { natural: true })
          if (mob) { counts[group]++; if (group === 'passive') mob.persistent = true }
        }
      }
    }
  }
}

// 動きの差分を送る(モブ・落ちているアイテムで共通)。obj.sent に前に送った値を覚える
const rotByte = a => Math.round((((a % 360) + 360) % 360) * 256 / 360) & 255
function deltaMove(g, id, obj, pos, rot, onGround, ticks = 2) {
  const s = obj.sent || (obj.sent = {})
  const full = !s.fullAt || g.tickCount - s.fullAt > 100 // (5 秒に 1 回は全部送ってずれを直す)
  const p = { runtime_entity_id: id, on_ground: onGround, force_move: false, force_move_local_entity: false, force_completion: false, ticks: BigInt(ticks) }
  let any = false
  for (const k of ['x', 'y', 'z']) if (full || Math.abs((s[k] ?? NaN) - pos[k]) > 0.0005 || isNaN(s[k] ?? NaN)) { p[k] = pos[k]; s[k] = pos[k]; any = true }
  if (rot) {
    const r = { rot_x: rotByte(rot.pitch || 0), rot_y: rotByte(rot.yaw || 0), rot_z: rotByte(rot.head ?? rot.yaw ?? 0) }
    for (const k of ['rot_x', 'rot_y', 'rot_z']) if (full || s[k] !== r[k]) { p[k] = r[k]; s[k] = r[k]; any = true }
  }
  if (s.onGround !== onGround) { s.onGround = onGround; any = true }
  if (!any) return false
  if (full) s.fullAt = g.tickCount
  g.broadcast('move_entity_delta', p)
  return true
}

// プラグインに見せるモブ
function mobApi(game, m) {
  return {
    get id() { return m.id },
    get type() { return m.type },
    get name() { return m.name },
    get pos() { return { ...m.pos } },
    get health() { return m.health },
    get alive() { return m.alive && !m.deadAt },
    teleport: (x, y, z) => { m.pos = { x: Number(x), y: Number(y), z: Number(z) } },
    damage: n => game.mobs.hurt(m, Number(n) || 0, null),
    remove: () => game.mobs.remove(m),
    isMob: true
  }
}

module.exports = { MobManager, MOB_TYPES, mobApi, deltaMove }
