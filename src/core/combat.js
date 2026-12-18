// ============================================================
// 戦いの計算(サーバーなしでテストできる、純粋な部分)
//   test/combat.js で確かめる
// ============================================================

// Java 版(Geyser を入れたサーバー)の武器ごとの攻撃のクールダウン(ms)。
// ためきる前に殴るとダメージが大きく減る(メイスの高さの追加ダメージも、ためた割合で減る)。
// 武器を持ち替えるとクールダウンははじめからになる。
function javaCooldownMs(name = '') {
  if (name === 'mace') return 1667
  if (/_sword$/.test(name)) return 625
  if (/^(wooden|stone)_axe$/.test(name)) return 1250
  if (name === 'iron_axe') return 1111
  if (/_axe$/.test(name)) return 1000
  if (name === 'trident') return 909
  if (/_pickaxe$/.test(name)) return 833
  if (/_shovel$/.test(name)) return 1000
  return 250
}

// 目(eye)から相手の当たり判定(箱)までの最短距離。
// 中心ではなく箱で測る(Minecraft と同じ。大きい相手には近く、箱の角にも正しく届く)。
// entity: { pos:{x,y,z}, width, height }(pos は足もとの中心、y は足もと)
function reachTo(eye, entity) {
  const r = entity.width / 2
  const x = Math.max(entity.pos.x - r, Math.min(eye.x, entity.pos.x + r))
  const y = Math.max(entity.pos.y, Math.min(eye.y, entity.pos.y + entity.height))
  const z = Math.max(entity.pos.z - r, Math.min(eye.z, entity.pos.z + r))
  const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

// ============================================================
// クリスタル PvP の計算 (爆発ダメージ・遮蔽・設置候補)
// ============================================================

const ARMOR_DEFENSE = {
  leather: { helmet: 1, chestplate: 3, leggings: 2, boots: 1, toughness: 0 },
  golden: { helmet: 2, chestplate: 5, leggings: 3, boots: 1, toughness: 0 },
  chainmail: { helmet: 2, chestplate: 5, leggings: 4, boots: 1, toughness: 0 },
  iron: { helmet: 2, chestplate: 6, leggings: 5, boots: 2, toughness: 0 },
  turtle: { helmet: 2, chestplate: 0, leggings: 0, boots: 0, toughness: 0 },
  diamond: { helmet: 3, chestplate: 8, leggings: 6, boots: 3, toughness: 2 },
  netherite: { helmet: 3, chestplate: 8, leggings: 6, boots: 3, toughness: 3 }
}

// 防具スロットから防御力・タフネス・爆発への EPF(防護=0, 爆発耐性=3)を数える
function armorStats(armorItems = [], nameOf = () => '', enchOf = () => []) {
  let defense = 0
  let toughness = 0
  let epf = 0
  for (const item of armorItems) {
    if (!item?.network_id) continue
    const name = nameOf(item) || ''
    const [material, piece] = name.split('_')
    const table = ARMOR_DEFENSE[material]
    if (table && piece in table) {
      defense += table[piece]
      toughness += table.toughness
    }
    for (const e of enchOf(item) || []) {
      const lvl = e.lvl ?? e.level ?? 0
      if (e.id === 0) epf += lvl // Protection
      else if (e.id === 3) epf += lvl * 2 // Blast Protection
    }
  }
  return { defense, toughness, epf: Math.min(20, epf) }
}

// 爆発中心からエンティティの当たり判定への露出率 (0〜1)。
// 足元・体の周りに黒曜石などの固いブロックがあると光線が遮られて大きく下がる。
function exposureToExplosion(world, explosionPos, entity) {
  if (!world) return 1
  const w = entity.width || 0.6
  const h = entity.height || 1.8
  const r = Math.max(0.05, w / 2 - 0.05)
  const xs = [entity.pos.x - r, entity.pos.x, entity.pos.x + r]
  const ys = [entity.pos.y + 0.08, entity.pos.y + h * 0.5, entity.pos.y + Math.max(0.1, h - 0.08)]
  const zs = [entity.pos.z - r, entity.pos.z, entity.pos.z + r]
  let total = 0
  let visible = 0
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        total++
        const dx = x - explosionPos.x
        const dy = y - explosionPos.y
        const dz = z - explosionPos.z
        const dist = Math.hypot(dx, dy, dz)
        if (dist < 0.15) { visible++; continue }
        const steps = Math.max(2, Math.ceil(dist / 0.25))
        let blocked = false
        for (let i = 1; i < steps; i++) {
          const t = i / steps
          if (world.isSolid(explosionPos.x + dx * t, explosionPos.y + dy * t, explosionPos.z + dz * t)) {
            blocked = true
            break
          }
        }
        if (!blocked) visible++
      }
    }
  }
  return total ? visible / total : 1
}

// エンドクリスタル(威力 6.0)の推定ダメージ。
// solidExtra: まだ置いていない黒曜石を仮置きして計算するときに { x, y, z } を渡す
function estimateCrystalDamage(world, explosionPos, entity, { power = 6, difficulty = 'normal', armor = null, solidExtra = null } = {}) {
  const diameter = power * 2
  const dist = Math.hypot(explosionPos.x - entity.pos.x, explosionPos.y - entity.pos.y, explosionPos.z - entity.pos.z)
  if (dist >= diameter) return 0
  const wrappedWorld = solidExtra && world
    ? {
        isSolid: (x, y, z) =>
          (Math.floor(x) === solidExtra.x && Math.floor(y) === solidExtra.y && Math.floor(z) === solidExtra.z) ||
          world.isSolid(x, y, z)
      }
    : world
  const exposure = exposureToExplosion(wrappedWorld, explosionPos, entity)
  const impact = (1 - dist / diameter) * exposure
  let raw = Math.floor(((impact * impact + impact) / 2) * 7 * diameter + 1)
  if (difficulty === 'easy') raw = Math.min(raw / 2 + 1, raw)
  else if (difficulty === 'hard') raw = raw * 1.5
  if (!armor) return Math.max(0, raw)
  const def = armor.defense || 0
  const tough = armor.toughness || 0
  const epf = Math.min(20, armor.epf || 0)
  const reduced = raw * (1 - Math.min(20, Math.max(def / 5, def - raw / (2 + tough / 4))) / 25)
  return Math.max(0, reduced * (1 - epf / 25))
}

function crystalCenter(base) {
  return { x: base.x + 0.5, y: base.y + 1.0, z: base.z + 0.5 }
}

function entityOverlapsCrystalSpace(entity, base) {
  if (!entity?.pos) return false
  if (entity.type === 'item') return false
  const r = (entity.width || 0.6) / 2
  const h = entity.height || 1.8
  return (
    entity.pos.x + r > base.x && entity.pos.x - r < base.x + 1 &&
    entity.pos.z + r > base.z && entity.pos.z - r < base.z + 1 &&
    entity.pos.y + h > base.y + 1 && entity.pos.y < base.y + 3
  )
}

function entityOverlapsBlock(entity, cell) {
  if (!entity?.pos || entity.type === 'item') return false
  const r = (entity.width || 0.6) / 2
  const h = entity.height || 1.8
  return (
    entity.pos.x + r > cell.x && entity.pos.x - r < cell.x + 1 &&
    entity.pos.z + r > cell.z && entity.pos.z - r < cell.z + 1 &&
    entity.pos.y + h > cell.y && entity.pos.y < cell.y + 1
  )
}

const CRYSTAL_FACE_DIRS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const isObsidianOrBedrock = name => /(^|:)(obsidian|bedrock)$/.test(name || '')
const isAirName = name => !name || name === 'air'

// cell にブロックを置くときの隣接支えを探す(下・横を優先)
function findPlaceSupport(world, eye, cell, reach = 4.5) {
  const order = [0, 2, 3, 4, 5, 1]
  for (const face of order) {
    const [dx, dy, dz] = CRYSTAL_FACE_DIRS[face]
    const neighbor = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }
    const b = world.getBlock(neighbor.x, neighbor.y, neighbor.z)
    if (!b || !b.boxes || b.boxes.length === 0) continue
    // (bed だけ。"bed" を含むだけの判定だと bedrock(岩盤)まで外れて、岩盤の床で黒曜石を置けなくなっていた)
    if (/crafting_table|furnace|chest|^bed$|_bed$|door|barrel/.test(b.name || '')) continue
    const point = { x: cell.x + 0.5 + dx * 0.5, y: cell.y + 0.5 + dy * 0.5, z: cell.z + 0.5 + dz * 0.5 }
    const dist = Math.hypot(eye.x - point.x, eye.y - point.y, eye.z - point.z)
    if (dist <= reach) {
      return {
        pos: neighbor,
        face: face ^ 1,
        point,
        clickPos: { x: point.x - neighbor.x, y: point.y - neighbor.y, z: point.z - neighbor.z }
      }
    }
  }
  return null
}

// base (黒曜石/岩盤) の上にクリスタルを置けるか
function canPlaceCrystalAt(world, entities, eye, base, reach = 4.5) {
  const bName = world.getBlock(base.x, base.y, base.z)?.name
  if (!isObsidianOrBedrock(bName)) return false
  const c1 = world.getBlock(base.x, base.y + 1, base.z)
  const c2 = world.getBlock(base.x, base.y + 2, base.z)
  if (!isAirName(c1?.name) || !isAirName(c2?.name)) return false
  const center = crystalCenter(base)
  if (Math.hypot(eye.x - center.x, eye.y - center.y, eye.z - center.z) > reach) return false
  for (const e of entities) {
    if (entityOverlapsCrystalSpace(e, base)) return false
  }
  return true
}

// 周囲の候補から「クリスタルを直接置く / 黒曜石を置いてから置く」最良の一手を選ぶ
function evaluateCrystalSpots(world, entities, selfEntity, eye, target, opts = {}) {
  const {
    reach = 4.5,
    minDamage = 3.5,
    maxSelfDamage = 10,
    selfArmor = null,
    enemyArmor = { defense: 14, toughness: 2, epf: 4 },
    hasObsidian = true,
    hasCrystal = true,
    canSuicide = false,
    selfHealth = 20
  } = opts
  if (!hasCrystal) return null
  const entityList = Array.isArray(entities) ? entities : [...entities]

  const tx = Math.floor(target.pos.x)
  const ty = Math.floor(target.pos.y + 0.01)
  const tz = Math.floor(target.pos.z)

  let bestPlace = null
  let bestObby = null

  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (Math.abs(dx) + Math.abs(dz) > 4) continue
      for (const by of [ty - 1, ty, ty - 2, ty + 1]) {
        const base = { x: tx + dx, y: by, z: tz + dz }
        const center = crystalCenter(base)
        if (Math.hypot(eye.x - center.x, eye.y - center.y, eye.z - center.z) > reach) continue
        if (Math.hypot(target.pos.x - center.x, target.pos.y - center.y, target.pos.z - center.z) > 6) continue

        const b = world.getBlock(base.x, base.y, base.z)
        if (!b) continue
        if (isObsidianOrBedrock(b.name)) {
          if (!canPlaceCrystalAt(world, entityList, eye, base, reach)) continue
          const enemyDmg = estimateCrystalDamage(world, center, target, { armor: enemyArmor })
          if (enemyDmg < minDamage) continue
          const selfDmg = estimateCrystalDamage(world, center, selfEntity, { armor: selfArmor })
          if (!canSuicide && selfDmg >= selfHealth - 1.5) continue
          if (selfDmg > maxSelfDamage && enemyDmg < 18) continue
          const score = enemyDmg - selfDmg * 1.15 + (enemyDmg >= 12 ? 4 : 0) + 3
          if (!bestPlace || score > bestPlace.score) bestPlace = { kind: 'crystal', base, center, enemyDmg, selfDmg, score }
        } else if (hasObsidian && (isAirName(b.name) || /water|lava/.test(b.name || ''))) {
          const c1 = world.getBlock(base.x, base.y + 1, base.z)
          const c2 = world.getBlock(base.x, base.y + 2, base.z)
          if (!isAirName(c1?.name) || !isAirName(c2?.name)) continue
          let blocked = false
          for (const e of entityList) {
            if (entityOverlapsBlock(e, base) || entityOverlapsCrystalSpace(e, base)) { blocked = true; break }
          }
          if (blocked) continue
          const support = findPlaceSupport(world, eye, base, reach)
          if (!support) continue
          const enemyDmg = estimateCrystalDamage(world, center, target, { armor: enemyArmor, solidExtra: base })
          if (enemyDmg < minDamage) continue
          const selfDmg = estimateCrystalDamage(world, center, selfEntity, { armor: selfArmor, solidExtra: base })
          if (!canSuicide && selfDmg >= selfHealth - 1.5) continue
          if (selfDmg > maxSelfDamage && enemyDmg < 18) continue
          const score = enemyDmg - selfDmg * 1.15 - 2
          if (!bestObby || score > bestObby.score) bestObby = { kind: 'obsidian', base, support, center, enemyDmg, selfDmg, score }
        }
      }
    }
  }

  if (bestPlace && (!bestObby || bestPlace.score >= bestObby.score - 1.5)) return bestPlace
  return bestObby || bestPlace
}

module.exports = {
  javaCooldownMs,
  reachTo,
  armorStats,
  exposureToExplosion,
  estimateCrystalDamage,
  crystalCenter,
  entityOverlapsCrystalSpace,
  entityOverlapsBlock,
  findPlaceSupport,
  canPlaceCrystalAt,
  evaluateCrystalSpots
}
