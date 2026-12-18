'use strict'
// ============================================================
// モブの考え方と体の動き(Java 版のしくみに合わせる)
//   体の動き: 重力 0.08・空気抵抗 0.98・地面の摩擦 0.6×0.91・ジャンプ 0.42・水の中は 0.8
//   道探し: A*(8 方向・1 段上がる・3 段まで降りる・溶岩や火やサボテンは通らない)
//   行動(ゴール): 優先順位の高い物から。移動の行動は1つ、見る行動は1つ
//     敵: 相手を見つける(10 tick に 1 回、見えている人)→ 近づいて殴る / 弓を引いて撃つ / ふくらんで爆発する
//     動物: 殴られたら逃げる・好きな食べ物を持った人について来る・子どもを作る・親について行く・ぶらぶら歩く
//   値は Java 版(MeleeAttackGoal・RangedBowAttackGoal・SwellGoal・PanicGoal・TemptGoal・BreedGoal・RandomStrollGoal など)
// ============================================================
const GRAVITY = 0.08, DRAG = 0.98, GROUND_FRICTION = 0.6 * 0.91, AIR_FRICTION = 0.91, JUMP = 0.42
const DANGER = /^(lava|flowing_lava|fire|soul_fire|cactus|magma|sweet_berry_bush|powder_snow|campfire|soul_campfire|wither_rose)$/
const LIQUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/
const WATER = /^(water|flowing_water|bubble_column|kelp|seagrass|tall_seagrass)$/
const DIFF = { peaceful: 0, easy: 1, normal: 2, hard: 3 }

function rand(n) { return Math.floor(Math.random() * n) }
function wrapDeg(a) { a %= 360; if (a >= 180) a -= 360; if (a < -180) a += 360; return a }
function approach(cur, want, max) { const d = wrapDeg(want - cur); return cur + Math.max(-max, Math.min(max, d)) }

class World {
  constructor(mm) { this.mm = mm; this.g = mm.game }
  name(x, y, z) { return this.g.registry.blockName(this.g.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))) }
  solid(x, y, z) { const n = this.name(x, y, z); return !this.mm.passable(x, y, z) && !LIQUID.test(n) }
  water(x, y, z) { return WATER.test(this.name(x, y, z)) }
  danger(x, y, z) { return DANGER.test(this.name(x, y, z)) }
  // 箱(足もとの中心 x,y,z・幅 w・高さ h)が固いブロックに重なるか
  boxHits(x, y, z, w, h) {
    const r = w / 2 - 0.001
    for (let bx = Math.floor(x - r); bx <= Math.floor(x + r); bx++)
      for (let by = Math.floor(y + 0.001); by <= Math.floor(y + h - 0.001); by++)
        for (let bz = Math.floor(z - r); bz <= Math.floor(z + r); bz++) if (this.solid(bx, by, bz)) return true
    return false
  }
  // 目と目の間に固いブロックがないか(見えるか)
  sees(a, ah, b, bh) {
    const ax = a.x, ay = a.y + ah, az = a.z, bx = b.x, by = b.y + bh, bz = b.z
    const d = Math.hypot(bx - ax, by - ay, bz - az)
    const n = Math.ceil(d / 0.3)
    for (let i = 1; i < n; i++) { const t = i / n; if (this.solid(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)) return false }
    return true
  }
}

// ---- 道探し(A*)----
function findPath(w, m, to, maxNodes) {
  const h = Math.max(1, Math.ceil(m.def.height || 1.8))
  const start = { x: Math.floor(m.pos.x), y: Math.floor(m.pos.y + 0.01), z: Math.floor(m.pos.z) }
  const goal = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) }
  const key = (x, y, z) => x + '|' + y + '|' + z
  const free = (x, y, z) => { for (let i = 0; i < h; i++) { if (w.solid(x, y + i, z) || w.danger(x, y + i, z)) return false } return true }
  const stand = (x, y, z) => free(x, y, z) && (w.solid(x, y - 1, z) || (w.water(x, y, z) && !w.danger(x, y - 1, z))) && !w.danger(x, y - 1, z)
  const hdist = (a) => Math.hypot(a.x - goal.x, (a.y - goal.y) * 1.2, a.z - goal.z)
  const open = [{ ...start, g: 0, f: hdist(start), prev: null }]
  const seen = new Map([[key(start.x, start.y, start.z), open[0]]])
  let best = open[0], visited = 0
  while (open.length && visited++ < maxNodes) {
    let bi = 0
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i
    const cur = open.splice(bi, 1)[0]
    cur.closed = true
    if (hdist(cur) < hdist(best)) best = cur
    if (cur.x === goal.x && cur.z === goal.z && Math.abs(cur.y - goal.y) <= 1) { best = cur; break }
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue
      const diag = dx && dz
      if (diag && (!free(cur.x + dx, cur.y, cur.z) || !free(cur.x, cur.y, cur.z + dz))) continue
      // (同じ高さ → 1 段上 → 3 段まで下)
      const ys = [cur.y]
      if (free(cur.x, cur.y + h, cur.z)) ys.push(cur.y + 1)
      for (let d = 1; d <= 3; d++) ys.push(cur.y - d)
      for (const ny of ys) {
        const nx = cur.x + dx, nz = cur.z + dz
        if (ny < cur.y) { let ok = true; for (let yy = cur.y; yy > ny; yy--) if (!free(nx, yy, nz)) ok = false; if (!ok) continue }
        if (!stand(nx, ny, nz)) continue
        const k = key(nx, ny, nz)
        const cost = (diag ? 1.414 : 1) + (ny > cur.y ? 0.5 : 0) + (w.water(nx, ny, nz) ? 8 : 0)
        const g = cur.g + cost
        const ex = seen.get(k)
        if (ex && (ex.closed || ex.g <= g)) continue
        const node = { x: nx, y: ny, z: nz, g, f: g + hdist({ x: nx, y: ny, z: nz }), prev: cur }
        seen.set(k, node)
        open.push(node)
        break // (この方向は、いちばん近い高さだけ)
      }
    }
  }
  const path = []
  for (let n = best; n; n = n.prev) path.unshift({ x: n.x + 0.5, y: n.y, z: n.z + 0.5 })
  path.shift() // (今いる所)
  return path.length ? path : null
}

class AI {
  constructor(mm) { this.mm = mm; this.g = mm.game; this.w = new World(mm) }

  // ---- 相手 ----
  entities() { return [...this.mm.players(), ...[...this.mm.mobs.values()].filter(m => m.alive && !m.deadAt)] }
  targetable(m, e) {
    if (!e || e === m || e.alive === false || e.deadAt || e.closed) return false
    if (e.gamemode !== undefined) { if (e.gamemode === 'creative' || e.gamemode === 'spectator') return false; if (e.safeUntil && Date.now() < e.safeUntil) return false; if (this.g.config.difficulty === 'peaceful') return false }
    return true
  }
  dist2(a, b) { const dx = a.pos.x - b.pos.x, dy = a.pos.y - b.pos.y, dz = a.pos.z - b.pos.z; return dx * dx + dy * dy + dz * dz }
  height(e) { return e.def ? (e.def.height || 1.8) : 1.8 }
  isHostileMob(e) { return !!(e.def && (e.def.hostile || ['melee', 'ranged', 'creeper', 'spider', 'slime'].includes(e.def.kind))) }
  isNightOrDark(m) { return this.mm.isNight() || !this.mm.underSky(m.pos) }

  // 相手を見つける(Java の NearestAttackableTargetGoal: 10 tick に 1 回くらい、見えている相手)
  pickTarget(m) {
    const d = m.def
    const range = d.follow || 16
    if (m.target && (!this.targetable(m, m.target) || this.dist2(m, m.target) > range * range * 1.2)) { m.target = null }
    if (m.target) {
      // (クモは明るい所でときどき相手を忘れる)
      if (d.kind === 'spider' && !m.angry && !this.isNightOrDark(m) && rand(100) === 0) m.target = null
      return
    }
    if (rand(10) !== 0) return
    let best = null, bd = range * range
    const consider = e => {
      if (!this.targetable(m, e)) return
      const dd = this.dist2(m, e)
      if (dd < bd && this.w.sees(m.pos, this.height(m) * 0.85, e.pos, this.height(e) * 0.85)) { bd = dd; best = e }
    }
    const hostileKind = ['melee', 'ranged', 'creeper', 'spider', 'slime'].includes(d.kind) || d.hostile
    if (hostileKind) {
      if (d.kind === 'spider' && !this.isNightOrDark(m)) return // (クモは明るいとおとなしい)
      for (const p of this.mm.players()) consider(p)
      if (d.attacksVillagers) for (const e of this.mm.mobs.values()) if (/^(villager_v2|wandering_trader|iron_golem)$/.test(e.type)) consider(e)
    } else if (d.kind === 'golem') {
      for (const e of this.mm.mobs.values()) if (this.isHostileMob(e) && e.type !== 'creeper') consider(e)
    }
    if (!best && d.prey && rand(4) === 0) for (const e of this.mm.mobs.values()) if (d.prey.includes(e.type)) consider(e)
    m.target = best
  }

  // ---- 移動の命令 ----
  moveTo(m, pos, speed) {
    const repath = !m.path || !m.pathGoal || Math.hypot(m.pathGoal.x - pos.x, m.pathGoal.z - pos.z) > 1 || Math.abs(m.pathGoal.y - pos.y) > 1.5
    if (repath) {
      m.path = findPath(this.w, m, pos, Math.min(500, (m.def.follow || 16) * 16))
      m.pathGoal = { ...pos }
      m.pathIndex = 0
      m.pathProgressTick = this.g.tickCount
      m.pathBest = Infinity
    }
    m.speedMod = speed
    return !!m.path
  }
  stop(m) { m.path = null; m.pathGoal = null; m.wantMove = null }

  followPath(m) {
    if (!m.path) { m.wantMove = null; return }
    let node = m.path[m.pathIndex]
    const reach = (m.def.width || 0.6) > 0.75 ? (m.def.width || 0.6) / 2 : 0.75 - (m.def.width || 0.6) / 2
    while (node && Math.hypot(node.x - m.pos.x, node.z - m.pos.z) < reach && Math.abs(node.y - m.pos.y) < 1) { m.pathIndex++; node = m.path[m.pathIndex] }
    if (!node) { this.stop(m); return }
    // (動けずにいたら道を捨てる)
    const left = Math.hypot(node.x - m.pos.x, node.z - m.pos.z)
    if (left < m.pathBest - 0.05) { m.pathBest = left; m.pathProgressTick = this.g.tickCount }
    if (this.g.tickCount - m.pathProgressTick > 60) { this.stop(m); return }
    m.wantMove = { x: node.x, y: node.y, z: node.z, speed: m.speedMod || 1 }
  }

  lookAt(m, pos, eye = 0) { m.lookTarget = { x: pos.x, y: pos.y + eye, z: pos.z } }

  // ---- 毎 tick ----
  tick(m) {
    const d = m.def, g = this.g
    if (m.ageTicks === undefined) { m.ageTicks = 0; m.vel = { x: 0, y: 0, z: 0 }; m.onGround = false; m.headYaw = m.yaw; m.pitch = 0; m.attackCool = 0 }
    m.ageTicks++
    if (m.attackCool > 0) m.attackCool--
    if (m.baby !== undefined && m.baby < 0) { m.baby++; if (m.baby === 0) this.mm.grow?.(m) }
    if (m.loveTicks > 0) m.loveTicks--
    if (m.breedCool > 0) m.breedCool--
    const fly = d.kind === 'flyer', swim = d.kind === 'swimmer'
    const inWater = this.w.water(m.pos.x, m.pos.y + 0.2, m.pos.z)
    m.inWater = inWater
    m.wantMove = null; m.lookTarget = null; m.jumpNow = false

    this.pickTarget(m)
    // 一番大事な行動を1つ選んで動く
    if (d.still) this.still(m)
    else if (fly) this.flyer(m)
    else if (swim && (inWater || !d.walks)) this.swimmer(m, inWater)
    else this.ground(m, inWater)

    if (!fly && !(swim && inWater)) this.followPath(m)
    this.look(m)
    this.physics(m, fly, swim && inWater, inWater)
  }

  // ---- 地面の上の行動 ----
  ground(m, inWater) {
    const d = m.def, g = this.g
    const t = m.target
    // 1. 逃げる(殴られた動物)
    if (['animal', 'villager'].includes(d.kind) && m.panicUntil > g.tickCount) {
      if (!m.path) { const p = this.randomPos(m, 5, 4); if (p) this.moveTo(m, p, d.panic || 1.25) }
      return
    }
    // 2. 避ける(村人はゾンビ、スケルトンはオオカミ、クリーパーはネコ)
    if (d.avoid) {
      const threat = this.nearest(m, e => d.avoid.includes(e.type || 'player'), d.kind === 'villager' ? 8 : 6)
      if (threat && !(threat.gamemode && threat.gamemode !== 'survival' && threat.gamemode !== 'adventure')) {
        if (!m.fleeing || !m.path) { const p = this.awayFrom(m, threat.pos, 16, 7); if (p) this.moveTo(m, p, d.kind === 'villager' ? 0.6 / 0.5 : 1.2); m.fleeing = true }
        this.lookAt(m, threat.pos, 1.6)
        return
      }
      m.fleeing = false
    }
    // 3. 戦う
    if (t) {
      if (d.kind === 'creeper') return this.creeper(m, t)
      if (d.kind === 'ranged' && (d.bow || d.ranged)) return this.rangedAttack(m, t)
      if (d.kind === 'slime') return this.slime(m, t)
      if (d.ranged && d.kind === 'golem') return this.rangedAttack(m, t)
      if (d.ranged && d.kind === 'neutral' && !d.damage) return this.rangedAttack(m, t)
      if (d.freezesWhenSeen && this.someoneLooksAt(m)) { this.stop(m); return }
      return this.meleeAttack(m, t)
    }
    if (d.kind === 'slime') return this.slime(m, null)
    // 4. 日なたから逃げる(燃えるモブ)
    if (d.burns && !this.mm.isNight() && this.mm.underSky(m.pos) && !inWater && (!m.path || !m.toShade)) {
      const p = this.shade(m)
      if (p) { this.moveTo(m, p, 1.0); m.toShade = true; return }
    }
    m.toShade = false
    // 5. 子どもを作る
    if (m.loveTicks > 0) {
      const mate = this.nearest(m, e => e.type === m.type && e !== m && e.loveTicks > 0 && !(e.baby < 0), 8, true)
      if (mate) {
        this.moveTo(m, mate.pos, 1.0); this.lookAt(m, mate.pos, this.height(mate) * 0.85)
        if (this.dist2(m, mate) < 9) { m.breedTimer = (m.breedTimer || 0) + 1; if (m.breedTimer >= 60 && m.id > mate.id) this.mm.breed?.(m, mate) }
        return
      }
    }
    m.breedTimer = 0
    // 6. 好きな食べ物を持った人について行く
    if (d.foods && d.tempt !== undefined) {
      const p = this.nearest(m, e => e.gamemode !== undefined && e.gamemode !== 'spectator' && d.foods.includes(e.inventory?.held()?.name), 10)
      if (p) {
        this.lookAt(m, p.pos, 1.62)
        if (this.dist2(m, p) > 6.25) this.moveTo(m, p.pos, d.tempt || 1.0); else this.stop(m)
        return
      }
    }
    // 7. 子どもは親について行く
    if (m.baby < 0 && g.tickCount % 10 === 0) {
      const parent = this.nearest(m, e => e.type === m.type && !(e.baby < 0), 8, true)
      if (parent && this.dist2(m, parent) > 9) this.moveTo(m, parent.pos, 1.1)
    }
    // 8. 草を食べる(ヒツジ)
    if (d.eatsGrass && !m.path && rand(m.baby < 0 ? 50 : 1000) === 0) this.mm.eatGrass?.(m)
    // 9. 卵を産む(ニワトリ)
    if (d.eggs && !(m.baby < 0)) { m.eggIn = (m.eggIn ?? 6000 + rand(6000)) - 1; if (m.eggIn <= 0) { m.eggIn = 6000 + rand(6000); this.mm.dropAt?.(m, 'egg') } }
    // 10. 村人: ぶらぶら・夜は動かない
    // 11. ぶらぶら歩く(Java: 120 tick に 1 回くらい、10 マス以内)
    if (!m.path && rand(d.kind === 'villager' ? 60 : 120) === 0) {
      const p = this.randomPos(m, 10, 7)
      if (p) this.moveTo(m, p, d.kind === 'creeper' || d.kind === 'spider' ? 0.8 : 1.0)
    }
    if (d.hops && m.path && m.onGround && m.ageTicks % 10 === 0) m.jumpNow = true
    this.idleLook(m)
  }

  // 近づいて殴る(Java の MeleeAttackGoal)
  meleeAttack(m, t) {
    const d = m.def, g = this.g
    this.lookAt(m, t.pos, this.height(t) * 0.85)
    const dd = this.dist2(m, t)
    // (道を作り直す間かく: 4〜10 tick。遠いほど長く)
    m.repathIn = (m.repathIn || 0) - 1
    if (m.repathIn <= 0 || !m.path) {
      m.repathIn = 4 + rand(7) + (dd > 1024 ? 10 : dd > 256 ? 5 : 0)
      this.moveTo(m, t.pos, d.kind === 'golem' ? 1.0 : d.kind === 'spider' ? 1.0 : 1.0)
    }
    // (飛びかかる: クモ・オオカミ・ネコ)
    if (d.leap && m.onGround && dd > 4 && dd < 16 && rand(5) === 0) {
      const dx = t.pos.x - m.pos.x, dz = t.pos.z - m.pos.z, l = Math.hypot(dx, dz) || 1
      m.vel.x += dx / l * 0.4 * 0.8 + m.vel.x * 0.2; m.vel.z += dz / l * 0.4 * 0.8 + m.vel.z * 0.2; m.vel.y = d.leap
    }
    // (届く距離: Java は (幅×2)² + 相手の幅)
    const reach = Math.pow((d.width || 0.6) * 2, 2) + ((t.def?.width) || 0.6)
    if (dd <= reach && m.attackCool <= 0 && Math.abs(t.pos.y - m.pos.y) < 2.5) {
      m.attackCool = 20
      this.mm.swing?.(m)
      this.mm.attack(m, t, d.damage || 2)
    }
  }

  // 遠くから撃つ(Java の RangedBowAttackGoal・RangedAttackGoal)
  rangedAttack(m, t) {
    const d = m.def, g = this.g
    const spec = d.ranged || { proj: 'arrow', interval: g.config.difficulty === 'hard' ? 20 : 40, range: 15 }
    const range = spec.range || 15
    const dd = this.dist2(m, t)
    const sees = this.w.sees(m.pos, this.height(m) * 0.85, t.pos, this.height(t) * 0.85)
    m.seeTime = sees ? Math.max(0, m.seeTime || 0) + 1 : Math.min(0, m.seeTime || 0) - 1
    this.lookAt(m, t.pos, this.height(t) * 0.85)
    if (dd <= range * range && m.seeTime >= 20) {
      this.stop(m)
      // (弓: 横にまわりこむ・近すぎると下がる)
      if (d.bow) {
        if (rand(100) < 30 && m.ageTicks % 20 === 0) m.strafeDir = -(m.strafeDir || 1)
        const back = dd < (range * 0.75) ** 2
        const yaw = Math.atan2(-(t.pos.x - m.pos.x), t.pos.z - m.pos.z)
        const fx = -Math.sin(yaw) * (back ? -0.5 : 0.5), fz = Math.cos(yaw) * (back ? -0.5 : 0.5)
        const sx = Math.cos(yaw) * (m.strafeDir || 1) * 0.5, sz = Math.sin(yaw) * (m.strafeDir || 1) * 0.5
        m.wantMove = { x: m.pos.x + fx + sx, y: m.pos.y, z: m.pos.z + fz + sz, speed: 0.5, direct: true }
      }
    } else this.moveTo(m, t.pos, 1.0)
    // (弓を引く 20 tick → 撃つ → 間をあける)
    if (d.bow) {
      if (sees && dd <= range * range) {
        m.drawing = (m.drawing || 0) + 1
        if (m.drawing >= 20 && (m.attackCool || 0) <= 0) { m.drawing = 0; m.attackCool = spec.interval; this.mm.shoot(m, t, { proj: 'arrow', damage: 2, bow: true }) }
      } else m.drawing = 0
    } else if (sees && dd <= range * range && m.attackCool <= 0) {
      m.attackCool = spec.interval
      const n = spec.burst || 1
      for (let i = 0; i < n; i++) setTimeout(() => { if (m.alive && !m.deadAt && this.targetable(m, t)) this.mm.shoot(m, t, spec) }, i * 300)
    }
  }

  // クリーパー(Java の SwellGoal: 3 マス以内でふくらみ始め、7 マス離れるか見えなくなると戻る。30 tick で爆発)
  creeper(m, t) {
    const dd = this.dist2(m, t)
    this.lookAt(m, t.pos, 1.6)
    const sees = this.w.sees(m.pos, 1.5, t.pos, 1.5)
    const swelling = (m.fuse || 0) > 0
    let dir = -1
    if ((dd < 9 || (swelling && dd < 49)) && sees) dir = 1
    m.fuse = Math.max(0, (m.fuse || 0) + dir)
    if (dir > 0 && m.fuse === 1) this.mm.fuseSound?.(m)
    if (m.fuse >= 30) return this.mm.explode(m)
    if (dir > 0) this.stop(m)
    else { m.repathIn = (m.repathIn || 0) - 1; if (m.repathIn <= 0 || !m.path) { m.repathIn = 5 + rand(6); this.moveTo(m, t.pos, 1.0) } }
  }

  // スライム: はねて近づく
  slime(m, t) {
    const d = m.def
    if (t) this.lookAt(m, t.pos, 0.5)
    if (m.onGround) {
      m.hopIn = (m.hopIn ?? rand(20) + 10) - 1
      if (m.hopIn <= 0) {
        m.hopIn = rand(20) + 10
        const to = t ? t.pos : this.randomPos(m, 6, 2)
        if (to) {
          const dx = to.x - m.pos.x, dz = to.z - m.pos.z, l = Math.hypot(dx, dz) || 1
          m.vel.y = JUMP; m.vel.x = dx / l * 0.25; m.vel.z = dz / l * 0.25
          m.yaw = Math.atan2(-dx, dz) * 180 / Math.PI
        }
      }
    }
    if (t && this.dist2(m, t) < Math.pow((d.width || 1) * 0.9, 2) + 0.6 && m.attackCool <= 0) { m.attackCool = 10; this.mm.attack(m, t, d.damage || 2) }
  }

  // 動かない(シュルカー)
  still(m) { const t = m.target; if (t) { this.lookAt(m, t.pos, 1.6); this.rangedAttack(m, t) } m.vel.x = m.vel.z = 0 }

  // ---- 空を飛ぶ ----
  flyer(m) {
    const d = m.def, g = this.g
    const t = m.target
    let goal = null, speed = d.flySpeed || 0.1
    if (t && (d.hostile || d.neutral)) {
      this.lookAt(m, t.pos, this.height(t) * 0.85)
      if (d.ranged) {
        // (ガスト・ブレイズ・ウィザー: 少し上に浮いて撃つ)
        const want = { x: t.pos.x + Math.sin(m.ageTicks / 40) * 6, y: t.pos.y + (d.hover ? 4 : 8), z: t.pos.z + Math.cos(m.ageTicks / 40) * 6 }
        goal = want; speed = Math.max(0.05, d.speed * 0.5)
        if (m.attackCool <= 0 && this.w.sees(m.pos, this.height(m) * 0.5, t.pos, 1.5)) { m.attackCool = d.ranged.interval; for (let i = 0; i < (d.ranged.burst || 1); i++) setTimeout(() => { if (m.alive && !m.deadAt) this.mm.shoot(m, t, d.ranged) }, i * 300) }
      } else if (d.swoop) {
        // (ファントム: 上をまわって、ときどき急降下)
        m.swoopIn = (m.swoopIn ?? 60) - 1
        if (m.swoopIn > 20) goal = { x: t.pos.x + Math.sin(m.ageTicks / 20) * 10, y: t.pos.y + 12, z: t.pos.z + Math.cos(m.ageTicks / 20) * 10 }
        else goal = { x: t.pos.x, y: t.pos.y + 1, z: t.pos.z }
        if (m.swoopIn <= 0) m.swoopIn = 80 + rand(60)
        speed = 0.35
        if (this.dist2(m, t) < 4 && m.attackCool <= 0) { m.attackCool = 20; this.mm.attack(m, t, d.damage || 6); m.swoopIn = 80 + rand(60) }
      } else {
        goal = { x: t.pos.x, y: t.pos.y + 1, z: t.pos.z }; speed = 0.25
        if (this.dist2(m, t) < 2.5 && m.attackCool <= 0) { m.attackCool = 20; this.mm.attack(m, t, d.damage || 2) }
      }
    } else {
      // (ぶらぶら飛ぶ。コウモリはふらふら、ほかは地面の近く)
      if (!m.flyGoal || rand(d.bat ? 30 : 100) === 0 || Math.hypot(m.flyGoal.x - m.pos.x, m.flyGoal.y - m.pos.y, m.flyGoal.z - m.pos.z) < 1) {
        const p = { x: m.pos.x + (Math.random() - 0.5) * (d.bat ? 14 : 16), y: m.pos.y + (Math.random() - 0.5) * (d.bat ? 6 : 4), z: m.pos.z + (Math.random() - 0.5) * (d.bat ? 14 : 16) }
        if (!d.bat && !d.big) { const gy = this.mm.groundNear(p.x, p.y, p.z, 8, 16); if (gy != null) p.y = Math.min(p.y, gy + 4) }
        if (!this.w.boxHits(p.x, p.y, p.z, d.width || 0.5, d.height || 0.5)) m.flyGoal = p
      }
      goal = m.flyGoal; speed = d.bat ? 0.1 : (d.flySpeed || 0.1) * 0.5
      if (d.foods) { const p = this.nearest(m, e => e.gamemode !== undefined && d.foods.includes(e.inventory?.held()?.name), 8); if (p) goal = { x: p.pos.x, y: p.pos.y + 2, z: p.pos.z } }
      this.idleLook(m)
    }
    if (goal) {
      const dx = goal.x - m.pos.x, dy = goal.y - m.pos.y, dz = goal.z - m.pos.z, l = Math.hypot(dx, dy, dz) || 1
      m.vel.x += (dx / l * speed - m.vel.x) * 0.1
      m.vel.y += (dy / l * speed - m.vel.y) * 0.1
      m.vel.z += (dz / l * speed - m.vel.z) * 0.1
      if (Math.hypot(dx, dz) > 0.2) m.yaw = approach(m.yaw, Math.atan2(-dx, dz) * 180 / Math.PI, 20)
    }
  }

  // ---- 泳ぐ ----
  swimmer(m, inWater) {
    const d = m.def, g = this.g
    if (!inWater) {
      // (魚は陸でぴちぴちはねて、そのうち息ができなくなる)
      if (m.onGround && rand(10) === 0) { m.vel.y = 0.4; m.vel.x += (Math.random() - 0.5) * 0.1; m.vel.z += (Math.random() - 0.5) * 0.1 }
      m.air = (m.air ?? 300) - 1
      if (m.air <= -20) { m.air = 0; this.mm.hurt(m, 2, null, true) }
      return
    }
    m.air = 300
    const t = m.target
    let goal = null, speed = 0.05 * (d.speed || 1)
    if (t && (d.hostile || d.neutral || d.prey)) {
      this.lookAt(m, t.pos, 0.5)
      if (d.laser) {
        // (ガーディアン: 見えている相手に 80 tick ためて光線)
        if (this.w.sees(m.pos, 0.5, t.pos, 1)) { m.laser = (m.laser || 0) + 1; if (m.laser >= 80) { m.laser = 0; this.mm.attack(m, t, d.laser) } } else m.laser = 0
        goal = null
      } else {
        goal = t.pos; speed = 0.08 * (d.speed || 1)
        const reach = Math.pow((d.width || 0.6) * 2, 2) + 0.6
        if (this.dist2(m, t) < reach && m.attackCool <= 0 && d.damage) { m.attackCool = 20; this.mm.attack(m, t, d.damage) }
      }
    } else if (m.panicUntil > g.tickCount) {
      if (!m.swimGoal || rand(10) === 0) m.swimGoal = this.awayFrom(m, m.panicFrom || m.pos, 8, 3, true)
      goal = m.swimGoal; speed = 0.1
    } else {
      if (!m.swimGoal || rand(d.fish ? 40 : 80) === 0 || Math.hypot(m.swimGoal.x - m.pos.x, m.swimGoal.z - m.pos.z) < 1) {
        const p = { x: m.pos.x + (Math.random() - 0.5) * 20, y: m.pos.y + (Math.random() - 0.5) * 6, z: m.pos.z + (Math.random() - 0.5) * 20 }
        if (this.w.water(p.x, p.y, p.z)) m.swimGoal = p
      }
      goal = m.swimGoal
    }
    if (goal) {
      const dx = goal.x - m.pos.x, dy = goal.y - m.pos.y, dz = goal.z - m.pos.z, l = Math.hypot(dx, dy, dz) || 1
      m.vel.x += dx / l * speed * 0.2; m.vel.y += dy / l * speed * 0.2; m.vel.z += dz / l * speed * 0.2
      if (Math.hypot(dx, dz) > 0.1) m.yaw = approach(m.yaw, Math.atan2(-dx, dz) * 180 / Math.PI, 15)
    }
    // (フグ: さわった相手に毒)
    if (d.touch) for (const p of this.mm.players()) if (this.dist2(m, p) < 1.2 && m.attackCool <= 0) { m.attackCool = 20; this.mm.attack(m, p, d.touch) }
  }

  // ---- 見る(Java の LookAtPlayerGoal・RandomLookAroundGoal)----
  idleLook(m) {
    const g = this.g
    if (m.lookUntil > g.tickCount && m.lookAtEnt) { if (this.targetable({}, m.lookAtEnt) || m.lookAtEnt.alive !== false) this.lookAt(m, m.lookAtEnt.pos, 1.62); return }
    if (m.lookUntil > g.tickCount && m.lookYaw !== undefined) { m.lookTarget = { yaw: m.lookYaw }; return }
    if (Math.random() < 0.02) {
      const p = this.nearest(m, e => e.gamemode !== undefined, m.def.kind === 'animal' ? 6 : 8)
      if (p) { m.lookAtEnt = p; m.lookYaw = undefined; m.lookUntil = g.tickCount + 40 + rand(40) }
      else { m.lookAtEnt = null; m.lookYaw = m.yaw + (Math.random() - 0.5) * 360; m.lookUntil = g.tickCount + 20 + rand(20) }
    }
  }

  look(m) {
    const lt = m.lookTarget
    let wantHead = m.wantMove ? Math.atan2(-(m.wantMove.x - m.pos.x), m.wantMove.z - m.pos.z) * 180 / Math.PI : m.headYaw
    let wantPitch = 0
    if (lt) {
      if (lt.yaw !== undefined) wantHead = lt.yaw
      else {
        const dx = lt.x - m.pos.x, dy = lt.y - (m.pos.y + this.height(m) * 0.85), dz = lt.z - m.pos.z
        wantHead = Math.atan2(-dx, dz) * 180 / Math.PI
        wantPitch = Math.max(-40, Math.min(40, -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI))
      }
    }
    // (Java の LookControl: 頭は 1 tick に 10 度・上下 40 度まで。頭は体から 75 度まで)
    m.headYaw = approach(m.headYaw, wantHead, 10)
    m.pitch = m.pitch + Math.max(-40, Math.min(40, wantPitch - m.pitch))
    if (Math.abs(wrapDeg(m.headYaw - m.yaw)) > 75) m.yaw = approach(m.yaw, m.headYaw, Math.abs(wrapDeg(m.headYaw - m.yaw)) - 75)
    // (止まっているときは、体がゆっくり頭のほうを向く)
    if (!m.wantMove) m.yaw = approach(m.yaw, m.headYaw, 5)
  }

  // ---- 体の動き(Java の LivingEntity.travel)----
  physics(m, fly, swimming, inWater) {
    const d = m.def, w = this.w
    const width = d.width || 0.6, height = d.height || 1.8
    let ax = 0, az = 0
    if (m.wantMove && !d.still) {
      const dx = m.wantMove.x - m.pos.x, dz = m.wantMove.z - m.pos.z
      const dist = Math.hypot(dx, dz)
      if (dist > 0.01) {
        // (Java の MoveControl: 向きは 1 tick に 90 度まで変える)
        if (!m.wantMove.direct) m.yaw = approach(m.yaw, Math.atan2(-dx, dz) * 180 / Math.PI, 90)
        const yawR = (m.wantMove.direct ? Math.atan2(-dx, dz) : m.yaw * Math.PI / 180)
        // (Java: 入力の大きさ = 速さ(属性 × 倍率)。地面では 速さ × 速さ × (0.216 / 0.6³ = 1)、空中・水中は 0.02 × 速さ)
        //  ゾンビ(0.23)なら 1 tick に約 0.116 マス = 秒速 2.3 マス
        const speed = (d.speed || 0.25) * (m.wantMove.speed || 1)
        const accel = inWater && !swimming ? 0.02 * speed : m.onGround ? speed * speed * (0.21600002 / 0.216) : 0.02 * speed
        ax = -Math.sin(yawR) * accel; az = Math.cos(yawR) * accel
        // (段差・高い所の道: ジャンプ)
        if (m.onGround && (m.wantMove.y > m.pos.y + 0.5 || m.hitWall)) m.jumpNow = true
      }
    }
    if (fly) {
      m.vel.x *= 0.91; m.vel.y *= 0.91; m.vel.z *= 0.91
      this.move(m, width, height, !!d.noclip)
      return
    }
    if (swimming) {
      m.vel.x = (m.vel.x + ax) * 0.9; m.vel.y *= 0.9; m.vel.z = (m.vel.z + az) * 0.9
      this.move(m, width, height)
      return
    }
    if (m.jumpNow && (m.onGround || (inWater && Math.random() < 0.8))) { if (inWater) m.vel.y += 0.04; else m.vel.y = JUMP }
    // (水に浮く: Java の FloatGoal)
    if (inWater && !d.swims) m.vel.y += Math.random() < 0.8 ? 0.04 : 0
    if (d.climbs && m.hitWall) m.vel.y = 0.2 // (クモは壁を登る)
    m.vel.x += ax; m.vel.z += az
    const friction = inWater ? 0.8 : m.onGround ? GROUND_FRICTION : AIR_FRICTION
    this.move(m, width, height)
    if (inWater) m.vel.y = m.vel.y * 0.8 - 0.02
    else m.vel.y = (m.vel.y - GRAVITY) * DRAG
    if (d.slowFall && !m.onGround && m.vel.y < 0) m.vel.y *= 0.6 // (ニワトリはゆっくり落ちる)
    m.vel.x *= friction; m.vel.z *= friction
    if (Math.abs(m.vel.x) < 0.003) m.vel.x = 0
    if (Math.abs(m.vel.z) < 0.003) m.vel.z = 0
  }

  // 軸ごとに動かして、ぶつかったら止める(1 段 0.6 までは乗りこえる)
  move(m, width, height, noclip = false) {
    const w = this.w, p = m.pos, v = m.vel
    if (noclip) { p.x += v.x; p.y += v.y; p.z += v.z; m.onGround = false; m.hitWall = false; return }
    const fallStart = p.y
    // y
    let ny = p.y + v.y
    if (w.boxHits(p.x, ny, p.z, width, height)) {
      if (v.y < 0) { ny = Math.floor(p.y + 0.001); if (w.boxHits(p.x, ny, p.z, width, height)) ny = p.y; m.onGround = true } else { ny = p.y; }
      v.y = 0
    } else m.onGround = false
    p.y = ny
    m.hitWall = false
    for (const axis of ['x', 'z']) {
      const nv = p[axis] + v[axis]
      const tx = axis === 'x' ? nv : p.x, tz = axis === 'z' ? nv : p.z
      if (!w.boxHits(tx, p.y, tz, width, height)) { p[axis] = nv; continue }
      // (0.6 までの段差は上がる)
      if (m.onGround && !w.boxHits(tx, p.y + 0.6, tz, width, height) && !w.boxHits(p.x, p.y + 0.6, p.z, width, height)) {
        const top = Math.floor(p.y + 0.6)
        if (top - p.y <= 0.6 && !w.boxHits(tx, top, tz, width, height)) { p[axis] = nv; p.y = top; continue }
      }
      v[axis] = 0
      m.hitWall = true
    }
    // (落ちた高さ: 3 マスより高いとダメージ。泳ぐ・飛ぶモブと水の中は除く)
    if (!m.onGround) m.fallFrom = Math.max(m.fallFrom ?? p.y, fallStart)
    else if (m.fallFrom !== undefined) {
      const h = m.fallFrom - p.y
      m.fallFrom = undefined
      if (h > 3 && !m.inWater && !m.def.slowFall && m.def.kind !== 'flyer') this.mm.hurt(m, Math.floor(h - 3), null, true)
    }
    if (p.y < -70) this.mm.remove(m)
  }

  // ---- 探す ----
  nearest(m, pred, range, mobsOnly = false) {
    let best = null, bd = range * range
    const list = mobsOnly ? this.mm.mobs.values() : this.entities()
    for (const e of list) {
      if (e === m || !pred(e)) continue
      if (e.alive === false || e.deadAt) continue
      const dd = this.dist2(m, e)
      if (dd < bd) { bd = dd; best = e }
    }
    return best
  }
  someoneLooksAt(m) {
    for (const p of this.mm.players()) {
      const dx = m.pos.x - p.pos.x, dz = m.pos.z - p.pos.z
      const want = Math.atan2(-dx, dz) * 180 / Math.PI
      if (Math.abs(wrapDeg(want - (p.headYaw ?? p.yaw ?? 0))) < 35 && dx * dx + dz * dz < 1024 && this.w.sees(p.pos, 1.62, m.pos, 2)) return true
    }
    return false
  }
  randomPos(m, h, v) {
    for (let i = 0; i < 10; i++) {
      const x = Math.floor(m.pos.x + (Math.random() * 2 - 1) * h) + 0.5, z = Math.floor(m.pos.z + (Math.random() * 2 - 1) * h) + 0.5
      const y = this.mm.groundNear(x, m.pos.y, z, v, v)
      if (y == null) continue
      if (this.w.water(x, y, z) && i < 8) continue // (水を避ける)
      if (this.w.danger(x, y - 1, z) || this.w.danger(x, y, z)) continue
      return { x, y, z }
    }
    return null
  }
  awayFrom(m, from, h, v, water = false) {
    for (let i = 0; i < 10; i++) {
      const dx = m.pos.x - from.x, dz = m.pos.z - from.z, l = Math.hypot(dx, dz) || 1
      const ang = Math.atan2(dz, dx) + (Math.random() - 0.5) * 1.6
      const dist = h * (0.5 + Math.random() * 0.5)
      const x = m.pos.x + Math.cos(ang) * dist, z = m.pos.z + Math.sin(ang) * dist
      if (water) { const y = m.pos.y + (Math.random() - 0.5) * v; if (this.w.water(x, y, z)) return { x, y, z }; continue }
      const y = this.mm.groundNear(x, m.pos.y, z, v, v)
      if (y != null && !this.w.danger(x, y - 1, z)) return { x: Math.floor(x) + 0.5, y, z: Math.floor(z) + 0.5 }
    }
    return null
  }
  shade(m) {
    for (let i = 0; i < 10; i++) {
      const x = Math.floor(m.pos.x + (Math.random() * 2 - 1) * 10) + 0.5, z = Math.floor(m.pos.z + (Math.random() * 2 - 1) * 10) + 0.5
      const y = this.mm.groundNear(x, m.pos.y, z, 3, 3)
      if (y != null && !this.mm.underSky({ x, y, z })) return { x, y, z }
    }
    return null
  }
}

module.exports = { AI, findPath, DIFF }
