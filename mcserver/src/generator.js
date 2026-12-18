// ============================================================
// 地形を作る(シードが同じなら毎回同じ地形)
//   normal: なだらかな丘・平原・森・海・砂浜・高い山(上は雪)。地下に鉱石
//   flat:   岩盤・土2段・草(スーパーフラット)
// ============================================================

const { Chunk, MIN_Y } = require('./chunk')

const SEA = 62

// 整数の座標 -> 0〜1 の決まった乱数
function hash3(seed, x, y, z) {
  let h = seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function smooth(t) { return t * t * (3 - 2 * t) }

// 2D の値ノイズ(-1〜1)
function noise2(seed, x, z) {
  const x0 = Math.floor(x), z0 = Math.floor(z)
  const fx = smooth(x - x0), fz = smooth(z - z0)
  const a = hash3(seed, x0, 0, z0), b = hash3(seed, x0 + 1, 0, z0)
  const c = hash3(seed, x0, 0, z0 + 1), d = hash3(seed, x0 + 1, 0, z0 + 1)
  return (a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz) * 2 - 1
}

function fbm(seed, x, z, octaves) {
  let sum = 0, amp = 1, norm = 0, f = 1
  for (let i = 0; i < octaves; i++) {
    sum += noise2(seed + i * 1013, x * f, z * f) * amp
    norm += amp
    amp *= 0.5
    f *= 2
  }
  return sum / norm
}

class Generator {
  constructor(registry, seed, type = 'normal') {
    this.r = registry
    this.seed = seed | 0
    this.type = type
    const b = n => {
      const h = registry.block(n)
      if (h === undefined) throw new Error('ブロックが見つからない: ' + n)
      return h
    }
    this.B = {
      air: registry.AIR, bedrock: b('bedrock'), stone: b('stone'), deepslate: b('deepslate'), dirt: b('dirt'),
      grass: b('grass_block'), sand: b('sand'), sandstone: b('sandstone'), gravel: b('gravel'), water: b('water'),
      snow: b('snow_layer'), oakLog: b('oak_log'), oakLeaves: b('oak_leaves'), birchLog: b('birch_log'),
      birchLeaves: b('birch_leaves'), shortGrass: b('short_grass'), dandelion: b('dandelion'), poppy: b('poppy'),
      coal: b('coal_ore'), iron: b('iron_ore'), copper: b('copper_ore'), gold: b('gold_ore'), redstone: b('redstone_ore'),
      lapis: b('lapis_ore'), diamond: b('diamond_ore'), dCoal: b('deepslate_coal_ore'), dIron: b('deepslate_iron_ore'),
      dGold: b('deepslate_gold_ore'), dRedstone: b('deepslate_redstone_ore'), dLapis: b('deepslate_lapis_ore'),
      dDiamond: b('deepslate_diamond_ore'), lava: b('lava')
    }
  }

  // 地面の高さ(一番上の固いブロックの y)
  height(x, z) {
    if (this.type === 'flat') return MIN_Y + 3
    const s = this.seed
    const continent = fbm(s, x / 320, z / 320, 4) // 大きな起伏(海と陸)
    const hills = fbm(s + 77, x / 70, z / 70, 4) // 丘
    const mountain = Math.max(0, fbm(s + 555, x / 220, z / 220, 3) - 0.15) // 山
    let h = SEA + 2 + continent * 26 + hills * 7 + mountain * mountain * 260
    return Math.floor(h)
  }

  biomeAt(x, z, h) {
    if (this.type === 'flat') return 1
    if (h < SEA - 3) return 0 // 海
    if (h <= SEA + 1) return 16 // 砂浜
    if (h > 110) return 34 // 雪の積もった山(stony_peaks の代わり)
    return fbm(this.seed + 999, x / 150, z / 150, 2) > 0.1 ? 4 : 1 // 森 / 草原
  }

  generate(cx, cz) {
    const c = new Chunk(cx, cz, this.B.air)
    const B = this.B
    if (this.type === 'flat') {
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          c.set(x, MIN_Y, z, B.bedrock)
          c.set(x, MIN_Y + 1, z, B.dirt)
          c.set(x, MIN_Y + 2, z, B.dirt)
          c.set(x, MIN_Y + 3, z, B.grass)
        }
      }
      return c
    }

    const s = this.seed
    const heights = []
    let biome = 1
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        const wx = cx * 16 + x, wz = cz * 16 + z
        const h = this.height(wx, wz)
        heights.push(h)
        const bi = this.biomeAt(wx, wz, h)
        if (x === 8 && z === 8) biome = bi
        const beach = h <= SEA + 1
        for (let y = MIN_Y; y <= h; y++) {
          let block
          if (y === MIN_Y || (y < MIN_Y + 4 && hash3(s, wx, y, wz) < 0.5)) block = B.bedrock
          else if (y < h - 3) block = y < 0 ? B.deepslate : B.stone
          else if (beach) block = y >= h - 1 ? B.sand : B.sandstone
          else if (h > 110) block = B.stone
          else block = y === h ? B.grass : B.dirt
          if (block === B.stone || block === B.deepslate) block = this.ore(wx, y, wz, block)
          c.set(x, y, z, block)
        }
        // 水
        for (let y = h + 1; y <= SEA; y++) c.set(x, y, z, B.water)
        if (h < SEA - 3) c.set(x, h, z, hash3(s, wx, 1, wz) < 0.3 ? B.gravel : B.sand)
        // 山の上の雪
        if (h > 118) c.set(x, h + 1, z, B.snow)
        // 草花
        if (!beach && h <= 110 && h >= SEA) {
          const r = hash3(s + 5, wx, h, wz)
          if (r < 0.08) c.set(x, h + 1, z, B.shortGrass)
          else if (r < 0.088) c.set(x, h + 1, z, B.dandelion)
          else if (r < 0.094) c.set(x, h + 1, z, B.poppy)
        }
      }
    }
    for (let i = 0; i < c.biomes.length; i++) c.biomes[i] = biome

    // 木(チャンクの中に収まる所だけ)
    for (let x = 2; x < 14; x++) {
      for (let z = 2; z < 14; z++) {
        const wx = cx * 16 + x, wz = cz * 16 + z
        const h = heights[x * 16 + z]
        if (h <= SEA + 1 || h > 105) continue
        const forest = this.biomeAt(wx, wz, h) === 4
        if (hash3(s + 31, wx, 0, wz) > (forest ? 0.035 : 0.004)) continue
        const birch = hash3(s + 32, wx, 0, wz) < 0.3
        this.tree(c, x, h + 1, z, birch ? B.birchLog : B.oakLog, birch ? B.birchLeaves : B.oakLeaves, 4 + Math.floor(hash3(s + 33, wx, 0, wz) * 3))
      }
    }
    return c
  }

  ore(x, y, z, base) {
    const B = this.B, r = hash3(this.seed + 7, x, y, z)
    const deep = base === B.deepslate
    if (r < 0.012 && y < 128) return deep ? B.dCoal : B.coal
    if (r < 0.019 && y < 64) return deep ? B.dIron : B.iron
    if (r < 0.023 && y < 48 && y > -16) return B.copper
    if (r < 0.0255 && y < 32) return deep ? B.dGold : B.gold
    if (r < 0.029 && y < 16) return deep ? B.dRedstone : B.redstone
    if (r < 0.0305 && y < 32) return deep ? B.dLapis : B.lapis
    if (r < 0.0317 && y < 0) return B.dDiamond
    if (r < 0.0322 && y < -54) return B.lava
    return base
  }

  tree(c, x, y, z, log, leaves, height) {
    for (let dy = height - 3; dy <= height; dy++) {
      const radius = dy >= height - 1 ? 1 : 2
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) === radius && Math.abs(dz) === radius && (dy === height || hash3(this.seed, x + dx, y + dy, z + dz) < 0.5)) continue
          if (c.get(x + dx, y + dy, z + dz) === this.B.air) c.set(x + dx, y + dy, z + dz, leaves)
        }
      }
    }
    for (let dy = 0; dy < height; dy++) c.set(x, y + dy, z, log)
    c.set(x, y - 1, z, this.B.dirt)
  }
}

module.exports = { Generator, SEA }
