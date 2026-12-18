// ============================================================
// 建築(家を建てる)
//
// 7x7 の小さな家を建てる。
//  - 壁: 丸石(高さ3) / 屋根: 板材 / 南側にドア
//  - 建てる前に、中の木や土をどけて、床の穴を埋める
//  - 完成したら、中にベッド・チェスト・かまど・作業台を置く(survival.js)
//
// 場所は、家(ベッド)か仲間の近くで、なるべく平らな所を選ぶ。
// 一度に1ブロックずつ、置ける所から順に置いていく。
// ============================================================

const { distance3 } = require('./skills')

const SIZE = 7
const WALL_HEIGHT = 3

const WALL_BLOCKS = ['cobblestone', 'cobbled_deepslate', 'stone', 'andesite', 'diorite', 'granite', 'tuff']
const isWallBlock = name => WALL_BLOCKS.includes(name)
const isPlanks = name => name.endsWith('_planks')
const isFloorBlock = name => isWallBlock(name) || name === 'dirt'

// 家のまわりにあっても気にしない(壊さずに上書きできる)もの
const REPLACEABLE = /^(air|short_grass|tall_grass|fern|large_fern|dead_bush|.*_flower|dandelion|poppy|.*_tulip|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|leaf_litter|snow_layer|pink_petals|wildflowers|bush)$/

class HouseBuilder {
  constructor(survival) {
    this.survival = survival
    this.house = null // { x, y, z } 南西の角(床の高さ)
    this.done = false
    this.siteSearchedAt = 0
  }

  get bot() {
    return this.survival.bot
  }

  get world() {
    return this.bot.world
  }

  get skills() {
    return this.survival.skills
  }

  get inventory() {
    return this.bot.inventory
  }

  // ==========================================================
  // 設計図
  // ==========================================================

  // 置くブロックの一覧(下から順)
  blueprint() {
    const { x, y, z } = this.house
    const list = []

    for (let h = 0; h < WALL_HEIGHT; h++) {
      for (let dx = 0; dx < SIZE; dx++) {
        for (let dz = 0; dz < SIZE; dz++) {
          const edge = dx === 0 || dz === 0 || dx === SIZE - 1 || dz === SIZE - 1
          if (!edge) continue
          if (this.isDoor(dx, h, dz)) continue
          list.push({ x: x + dx, y: y + h, z: z + dz, kind: 'wall' })
        }
      }
    }

    // 屋根は外側から内側へ(隣に置いてから次を置けるように)
    const roof = []
    for (let dx = 0; dx < SIZE; dx++) {
      for (let dz = 0; dz < SIZE; dz++) {
        const ring = Math.min(dx, dz, SIZE - 1 - dx, SIZE - 1 - dz)
        roof.push({ x: x + dx, y: y + WALL_HEIGHT, z: z + dz, kind: 'roof', ring })
      }
    }
    roof.sort((a, b) => a.ring - b.ring)
    list.push(...roof)

    return list
  }

  isDoor(dx, h, dz) {
    return dx === Math.floor(SIZE / 2) && dz === SIZE - 1 && h < 2
  }

  doorPos() {
    return { x: this.house.x + Math.floor(SIZE / 2), y: this.house.y, z: this.house.z + SIZE - 1 }
  }

  // 家の中(床の上)の場所
  interior() {
    const { x, y, z } = this.house
    const cells = []
    for (let dx = 1; dx < SIZE - 1; dx++) {
      for (let dz = 1; dz < SIZE - 1; dz++) cells.push({ x: x + dx, y, z: z + dz })
    }
    return cells
  }

  center() {
    return { x: this.house.x + Math.floor(SIZE / 2), y: this.house.y, z: this.house.z + Math.floor(SIZE / 2) }
  }

  isInside(p) {
    if (!this.house) return false
    const { x, y, z } = this.house
    return p.x > x && p.x < x + SIZE - 1 && p.z > z && p.z < z + SIZE - 1 && p.y >= y && p.y < y + WALL_HEIGHT
  }

  // ==========================================================
  // 材料
  // ==========================================================

  // まだ置いていないブロックの数(壁・屋根)
  remaining() {
    let wall = 0
    let roof = 0
    for (const p of this.blueprint()) {
      if (this.skills.isSolid(p)) continue
      if (p.kind === 'wall') wall++
      else roof++
    }
    return { wall, roof }
  }

  // 建て始めるのに必要な材料
  materialsNeeded() {
    if (!this.house) return { wall: (SIZE * 4 - 4) * WALL_HEIGHT, roof: SIZE * SIZE + 6 }
    const { wall, roof } = this.remaining()
    return { wall, roof: roof + (this.hasDoor() ? 0 : 6) }
  }

  hasDoor() {
    const name = this.world.getBlock(this.doorPos().x, this.doorPos().y, this.doorPos().z)?.name || ''
    return name.endsWith('door')
  }

  // ==========================================================
  // 場所選び
  // ==========================================================

  // center の近くで、平らで建てやすい 7x7 を探す
  chooseSite(center) {
    const world = this.world
    let best = null

    for (let ox = -12; ox <= 12; ox += 2) {
      for (let oz = -12; oz <= 12; oz += 2) {
        const x0 = Math.floor(center.x) + ox - 3
        const z0 = Math.floor(center.z) + oz - 3

        // 角の地面の高さから床の高さを決める
        const heights = []
        let ok = true
        for (let dx = 0; dx < SIZE && ok; dx++) {
          for (let dz = 0; dz < SIZE && ok; dz++) {
            const h = this.groundHeight(x0 + dx, Math.floor(center.y) + 8, z0 + dz)
            if (h === null) ok = false
            else heights.push(h)
          }
        }
        if (!ok) continue

        heights.sort((a, b) => a - b)
        const y = heights[Math.floor(heights.length / 2)] // 真ん中の高さ
        if (heights[heights.length - 1] - heights[0] > 3) continue

        // 掘る量 + 埋める量 + 中の障害物
        let cost = 0
        for (let dx = 0; dx < SIZE; dx++) {
          for (let dz = 0; dz < SIZE; dz++) {
            const g = this.groundHeight(x0 + dx, y + 8, z0 + dz)
            cost += Math.abs(g - y) * 2
            for (let h = 0; h <= WALL_HEIGHT; h++) {
              const block = world.getBlock(x0 + dx, y + h, z0 + dz)
              if (!block) { cost += 100; continue }
              if (/water|lava/.test(block.name)) cost += 100
              else if (REPLACEABLE.test(block.name)) continue
              // 人が建てた物がある場所には建てない(壊してしまうので)
              else if (!this.skills.isNatural({ x: x0 + dx, y: y + h, z: z0 + dz }) && !this.survival.isTreeLog({ x: x0 + dx, y: y + h, z: z0 + dz })) cost += 1000
              else cost += 1
            }
          }
        }

        cost += Math.hypot(ox, oz) * 0.5 // 近い方がいい
        if (!best || cost < best.cost) best = { x: x0, y, z: z0, cost }
      }
    }

    if (best && best.cost < 150) return best
    return null
  }

  // 地面の高さ(立つ場所の y)。水や溶岩の上なら null
  groundHeight(x, top, z) {
    for (let y = top; y > top - 24; y--) {
      const block = this.world.getBlock(x, y - 1, z)
      if (!block) return null
      if (/water|lava/.test(block.name)) return null
      if (/leaves|_log$/.test(block.name)) continue // 木は地面ではない
      if (block.boxes.length > 0) return y
    }
    return null
  }

  // ==========================================================
  // 建てる(survival.js の decide から)
  // ==========================================================

  // 次の一歩。何もすることがなければ null
  step() {
    const skills = this.skills

    if (!this.house) {
      // 家(ベッド)か、近くの仲間の所に建てる
      if (Date.now() - this.siteSearchedAt < 30000) return null
      this.siteSearchedAt = Date.now()

      const friend = this.bot.nearestFriend(48)
      // !家作って で頼まれた場所 > 家(ベッド) > 仲間 > 自分
      const center = this.siteCenter || this.survival.home || (friend ? friend.pos : this.bot.pos)
      const site = this.chooseSite(center)
      if (!site) {
        console.log('🏗️ 家を建てる平らな場所が見つからない')
        if (this.siteCenter) {
          this.bot.say('この近くには家を建てる平らな場所がありません')
          this.siteCenter = null
          this.done = true // 頼まれる前の状態(建て終わり)に戻す
        }
        return null
      }

      this.house = { x: site.x, y: site.y, z: site.z }
      this.siteCenter = null
      this.survival.save()
      console.log(`🏗️ ここに家を建てる: ${site.x}, ${site.y}, ${site.z}`)
      if (friend) this.bot.say('この近くに家を建てます')
    }

    // 1. 中の邪魔なブロックをどける(壁と屋根の位置も)
    const obstacle = this.findObstacle()
    if (!this.house) return null // 人の置いた物があったので、場所を選び直す
    if (obstacle) return { label: '家の場所を片付ける', run: () => this.workOn(obstacle, () => skills.startDig(obstacle)) }

    // 2. 床の穴を埋める
    const hole = this.findHole()
    if (hole) {
      if (!skills.hasBuildingBlocks()) return null
      return { label: '床の穴を埋める', run: () => this.workOn(hole, () => skills.placeAt(hole, isFloorBlock)) }
    }

    // 3. 壁と屋根
    for (const p of this.blueprint()) {
      if (skills.isSolid(p)) continue
      const match = p.kind === 'wall' ? isWallBlock : isPlanks
      if (this.inventory.count(match) === 0) return null // 材料切れ(survival が集めに行く)
      if (skills.isUnreachable(p)) continue
      return {
        label: p.kind === 'wall' ? '壁を作る' : '屋根を作る',
        run: () => this.workOn(p, () => {
          const result = skills.placeAt(p, match)
          if (result === false) skills.markUnreachable(p, 10000)
        })
      }
    }

    // 4. ドア
    if (!this.hasDoor()) {
      if (this.inventory.count(name => name.endsWith('door')) === 0) {
        const step = this.survival.craftStep('door')
        return step && !step.blocked ? step : null
      }
      const door = this.doorPos()
      return {
        label: 'ドアを付ける',
        run: () => this.workOn(door, () => {
          // 家の外側から付ける(外を向いてドアが付く)
          const result = skills.placeAt(door, name => name.endsWith('door'))
          if (result === false) skills.markUnreachable(door, 10000)
        }, { outside: true })
      }
    }

    if (!this.done) {
      this.done = true
      console.log('🏠 家が完成した!')
      this.bot.say('家が完成しました!')
      this.survival.setHome(this.center())
    }
    return null
  }

  // 置く・掘る場所に手が届く所まで行ってから作業する
  workOn(target, action, { outside = false } = {}) {
    const bot = this.bot
    const center = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }

    // 同じブロックに20秒以上かかっていたら後回し(置けない・届かない理由が何であっても止まらない)
    const workKey = `${target.x},${target.y},${target.z}`
    if (!this.attempt || this.attempt.key !== workKey) this.attempt = { key: workKey, since: bot.ticks }
    if (bot.ticks - this.attempt.since > 400) {
      if (process.env.DEBUG) console.log(`[debug] 家づくり: ${workKey} は後回し`)
      this.skills.markUnreachable(target, 60000)
      this.attempt = null
      return
    }

    if (distance3(bot.eyePos(), center) <= 4.2 && !this.skills.overlapsBody(target)) {
      action()
      return
    }

    // 立つ場所: 家の中(ドアだけは外)で、target に近い所
    const spots = outside ? [{ x: target.x, y: target.y, z: target.z + 1 }] : this.interior()
    spots.sort((a, b) => distance3(a, target) - distance3(b, target))
    const spot = spots.find(s => !(s.x === target.x && s.z === target.z)) || spots[0]

    // 近づけているか(経路が途中までしかないと、その場で止まってしまう)
    const key = `${target.x},${target.y},${target.z}`
    const d = distance3(bot.pos, spot)
    if (!this.approach || this.approach.key !== key) this.approach = { key, best: d, tick: bot.ticks }
    if (d < this.approach.best - 0.3) {
      this.approach.best = d
      this.approach.tick = bot.ticks
    }
    const stuck = bot.ticks - this.approach.tick
    if (stuck > 300) {
      // 15秒近づけない: この場所はしばらく後回し
      this.skills.markUnreachable(target, 30000)
      this.approach = null
      return
    }

    if (stuck > 100 || !bot.navigate({ x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 }, { sprint: false, range: 0.6 })) {
      // 家の中に入れない(壁ができた後など): ドアから入る
      this.skills.walkTo(this.doorPos(), 1)
    }
  }

  findObstacle() {
    const { x, y, z } = this.house
    const skills = this.skills

    for (let h = WALL_HEIGHT; h >= 0; h--) {
      for (let dx = 0; dx < SIZE; dx++) {
        for (let dz = 0; dz < SIZE; dz++) {
          const p = { x: x + dx, y: y + h, z: z + dz }
          const block = this.world.getBlock(p.x, p.y, p.z)
          if (!block || REPLACEABLE.test(block.name)) continue
          // 設計図どおりに置いた物は残す
          const edge = dx === 0 || dz === 0 || dx === SIZE - 1 || dz === SIZE - 1
          if (h === WALL_HEIGHT && isPlanks(block.name)) continue
          if (edge && h < WALL_HEIGHT && isWallBlock(block.name) && !this.isDoor(dx, h, dz)) continue
          if (block.name.endsWith('door') && this.isDoor(dx, h, dz)) continue
          if (/^(bed|chest|furnace|lit_furnace|crafting_table|torch|wall_torch)$/.test(block.name) && !edge && h < WALL_HEIGHT) continue
          if (skills.isUnreachable(p) || skills.isDangerousToDig(p)) continue
          // 人や仲間が置いた物(自然でない物)は壊さない。その場所はあきらめて、別の所に建てる
          if (!skills.isNatural(p) && !/_(log|leaves)$/.test(block.name)) {
            console.log(`🏗️ 家の場所に人の置いた物(${block.name})があるので、別の場所にする`)
            this.house = null
            this.siteSearchedAt = 0
            this.survival.save()
            return null
          }
          return p
        }
      }
    }
    return null
  }

  findHole() {
    const { x, y, z } = this.house
    for (let dx = 0; dx < SIZE; dx++) {
      for (let dz = 0; dz < SIZE; dz++) {
        const p = { x: x + dx, y: y - 1, z: z + dz }
        if (this.skills.isSolid(p) || this.skills.isUnreachable(p)) continue
        // 下に支えがないと置けないので、さらに下から埋める
        let q = p
        while (!this.skills.isSolid({ x: q.x, y: q.y - 1, z: q.z }) && q.y > p.y - 4) q = { x: q.x, y: q.y - 1, z: q.z }
        return q
      }
    }
    return null
  }
}

module.exports = { HouseBuilder, isWallBlock }
