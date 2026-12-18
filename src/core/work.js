// ============================================================
// 仕事(役割分担)
//
// 生きるのに必要なこと(survival.js)が片付いて手が空いたときにやる仕事。
// 2体いるときは役割を分ける(ROLE で変えられる):
//  - 採掘係(miner, Mikan): ブランチマイニングで石炭・鉄・ダイヤを貯める。鉄は焼く
//  - 建築係(builder, Yuzu): 木こり(切ったら苗木を植える)、家のまわりの整地、土地を広げる
// どちらも、やることがなくなったら、まだ行っていない場所を探索する。
// ============================================================

const { distance3, horizontalDistance, tierLevel, TIER_LEVEL } = require('./skills')

const isLog = name => /_(log|stem)$/.test(name) && !name.startsWith('stripped_')
const isSapling = name => name.endsWith('_sapling')

// 作物のブロック名 -> 植える物
const CROPS = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato', beetroot: 'beetroot_seeds' }
const SEEDS = ['wheat_seeds', 'carrot', 'potato', 'beetroot_seeds']
// 染料になる花
const FLOWERS = ['poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip',
  'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'sunflower', 'lilac', 'rose_bush', 'peony']
// 動物 -> 好きなエサ
const BREED_FOOD = { cow: 'wheat', sheep: 'wheat', mooshroom: 'wheat', pig: 'carrot', chicken: 'wheat_seeds', rabbit: 'carrot' }

// 名前ごとの役割(ROLE で変えられる)
const ROLES = {
  Mikan: 'miner', Kaede: 'miner',
  Yuzu: 'builder', Sakura: 'builder',
  Momo: 'farmer',
  Hinata: 'guard',
  Sora: 'explorer'
}

const FLATTEN_START = 6 // 整地の最初の広さ(家の中心から)
const FLATTEN_MAX = 20 // ここまで広げる
const EXPLORE_RANGE = 160 // 探索する範囲(家から)

class Work {
  constructor(survival) {
    this.survival = survival
    this.flattenRadius = FLATTEN_START
    this.flattenTarget = null
    this.flattenScanTick = -1000
    this.replant = [] // 苗木を植える場所(切った木の根元)
    this.visited = new Set() // 探索したチャンク "cx,cz"
  }

  get bot() { return this.survival.bot }
  get skills() { return this.survival.skills }
  get world() { return this.survival.world }
  get inventory() { return this.survival.inventory }

  get role() {
    return process.env.ROLE || ROLES[this.bot.username] || 'miner'
  }

  // 頼まれた仕事(クォーリー・釣り)。なければ null
  orderedStep() {
    if (this.portalTrip) {
      const step = this.portalStep()
      if (step) return step
    }
    if (this.breeding) {
      const step = this.breedStep()
      if (step) return step
    }
    if (this.fishing) {
      const step = this.fishStep()
      if (step) return step
    }
    if (this.quarry) {
      const step = this.quarryStep()
      if (step) return step
    }
    if (this.oneblock) {
      const step = this.oneblockStep()
      if (step) return step
    }
    return null
  }

  // ==========================================================
  // ワンブロック(!ワンブロック): 決めた1つのブロックを壊し続ける。壊すと次のブロックが出てくる
  // ==========================================================
  oneblockStep() {
    const ob = this.oneblock
    const pos = ob.pos
    const skills = this.skills
    const center = { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }
    const far = distance3(this.bot.eyePos(), center) > 4.2
    if (!this.world.isLoaded(pos.x, pos.z)) return { label: 'ワンブロックへ行く', run: () => skills.walkTo(pos, 3) }

    const block = this.world.getBlock(pos.x, pos.y, pos.z)
    // 次のブロックがまだ出ていない(空気・水など): そばで待つ(落ちた物は近くにいれば拾える)
    if (!block || block.boxes.length === 0 || /water|lava/.test(block.name)) {
      return { label: 'ワンブロック(次のブロックを待つ)', run: () => (far ? skills.walkTo(pos, 3) : this.bot.lookAround()) }
    }
    if (/^(bedrock|barrier)$/.test(block.name)) {
      return { label: 'ワンブロック(壊せないブロック)', run: () => this.bot.lookAround() }
    }
    // 出てきたブロックが変わったら数える(10個ごとに知らせる)
    if (ob.last !== block.name) {
      if (ob.last) {
        ob.count = (ob.count || 0) + 1
        if (ob.count % 10 === 0) console.log(`🟫 ワンブロック: ${ob.count}個壊した(今は ${block.name})`)
      }
      ob.last = block.name
    }
    return {
      label: `ワンブロック(${block.name} を壊す)`,
      run: () => { if (!skills.dig) skills.mine(pos) }
    }
  }

  // ==========================================================
  // クォーリー: 決めた四角い範囲を、上から1層ずつ全部掘り下げる
  // ==========================================================

  startQuarry(pos, size = 8) {
    const x0 = Math.floor(pos.x) + 1
    const z0 = Math.floor(pos.z) + 1
    this.quarry = { x0, z0, size, y: Math.floor(pos.y) + 3, bottom: -50 }
    this.survival.save()
    console.log(`⛏️ クォーリー開始: ${x0},${z0} から ${size}x${size}`)
  }

  quarryStep() {
    const q = this.quarry
    const skills = this.skills
    if (this.inventory.freeSlots() <= 3) return null // いっぱい: 先にしまう(家に帰る)
    if (q.y < q.bottom) {
      console.log('⛏️ クォーリーが終わった')
      this.bot.say('クォーリーが終わりました')
      this.quarry = null
      this.survival.save()
      return null
    }

    // 今の層で、まだ残っているブロック(近い順)
    if (!this.quarryScan || this.bot.ticks - this.quarryScan.tick > 10 || this.quarryScan.y !== q.y) {
      const cells = []
      for (let dx = 0; dx < q.size; dx++) {
        for (let dz = 0; dz < q.size; dz++) {
          const p = { x: q.x0 + dx, y: q.y, z: q.z0 + dz }
          const block = this.world.getBlock(p.x, p.y, p.z)
          if (!block || block.boxes.length === 0) continue
          if (block.name === 'bedrock' || skills.isUnreachable(p) || skills.isDangerousToDig(p)) continue
          if (!skills.isNatural(p) && !/_(log|leaves)$/.test(block.name)) continue
          cells.push(p)
        }
      }
      cells.sort((a, b) => distance3(a, this.bot.pos) - distance3(b, this.bot.pos))
      this.quarryScan = { tick: this.bot.ticks, y: q.y, cells }
    }
    const target = this.quarryScan.cells[0]
    if (!target) {
      q.y-- // この層は終わり
      if (q.y % 4 === 0) this.survival.save()
      return { label: 'クォーリー(次の層へ)', run: () => {} }
    }
    // たいまつ(暗いと敵が湧く)
    const torch = this.survival.torchStep()
    if (torch) return torch
    return {
      label: `クォーリー(y=${q.y})`,
      run: () => {
        if (skills.mine(target) === false) skills.markUnreachable(target, 300000)
        this.quarryScan.tick = -1000 // 次はもう一度探す
      }
    }
  }

  // ==========================================================
  // 釣り: 水に釣り竿を投げて、かかったら引き上げる
  // ==========================================================

  fishStep() {
    const inv = this.inventory
    const skills = this.skills
    const rod = inv.find('fishing_rod')
    if (rod < 0) {
      if (inv.count('string') >= 2) return this.survival.craftStep('fishing_rod')
      if (!this.fishWarned) { this.bot.say('釣り竿がありません(糸2本と棒3本で作れます)'); this.fishWarned = true }
      return null
    }

    // 釣る水(上が空いている水。近くになければ探して歩く)
    if (!this.fishWater || !/water/.test(this.world.getBlock(this.fishWater.x, this.fishWater.y, this.fishWater.z)?.name || '')) {
      const [water] = this.world.findBlocks(this.bot.pos, {
        radius: 24, below: 6, above: 3, limit: 1,
        match: (n, x, y, z) => /^(water|flowing_water)$/.test(n) && skills.isAir({ x, y: y + 1, z }) &&
          /water/.test(this.world.getBlock(x, y - 1, z)?.name || '') // 2段以上の深さ
      })
      this.fishWater = water || null
      if (!water) {
        if (!this.fishWarned) { this.bot.say('近くに釣れる水がありません'); this.fishWarned = true }
        return null
      }
    }
    const water = this.fishWater
    const point = { x: water.x + 0.5, y: water.y + 1, z: water.z + 0.5 }
    const d = horizontalDistance(point, this.bot.pos)

    return {
      label: '釣り',
      run: () => {
        if (d > 7 || d < 2) {
          // 水から3〜6マスくらいの陸に立つ
          if (skills.walkTo({ x: water.x, y: water.y + 1, z: water.z }, 4) === false) this.fishWater = null
          return
        }
        if (!inv.hold(rod)) return
        if (!skills.aimAt(point)) return
        const now = Date.now()
        const cast = this.fishCast
        if (!cast) {
          inv.useHeldItem(this.bot.eyePos())
          this.fishCast = now
          this.fishBite = 0
          return
        }
        // かかったら引き上げる。45秒かからなければ投げ直す
        if (this.fishBite > cast || now - cast > 45000) {
          inv.useHeldItem(this.bot.eyePos())
          if (this.fishBite > cast) console.log('🎣 釣れた')
          this.fishCast = null
          this.fishWait = now
        }
      }
    }
  }

  // ==========================================================
  // ネザー: 鉱石・グロウストーン・ネザーウォート・ピグリン交易
  // ==========================================================

  netherStep() {
    const bot = this.bot
    const inv = this.inventory
    const skills = this.skills
    if (inv.freeSlots() <= 2) return null

    // 1. ピグリン交易: 金の防具を着ていて、金インゴットがあれば(着ていないと襲われる)
    const goldArmor = inv.armor.some(a => /^golden_/.test(inv.name(a) || ''))
    if (goldArmor && inv.count('gold_ingot') > 0) {
      this.bartered = this.bartered || new Map()
      const piglin = bot.nearestEntity(e => e.name === 'piglin' && Date.now() - (this.bartered.get(e.id) || 0) > 8000, 16)
      if (piglin) {
        return {
          label: 'ピグリンと交易',
          run: () => {
            if (distance3(piglin.pos, bot.pos) > 3) { bot.navigate(piglin.pos, { sprint: false, range: 2 }); return }
            if (!inv.hold(inv.find('gold_ingot'))) return
            if (skills.openEntityUse(piglin)) {
              this.bartered.set(piglin.id, Date.now())
              console.log('🪙 ピグリンに金を渡した')
            }
          }
        }
      }
    }

    // 2. 掘る物・取る物(2秒に1回探す)
    if (!this.netherScan || bot.ticks - this.netherScan.tick > 40) {
      const debris = this.survival.bestTier('pickaxe') >= TIER_LEVEL.diamond
      const want = n => n === 'quartz_ore' || n === 'nether_gold_ore' || n === 'glowstone' || n === 'gilded_blackstone' || (debris && n === 'ancient_debris')
      this.netherScan = {
        tick: bot.ticks,
        ores: this.world.findBlocks(bot.pos, { radius: 16, below: 8, above: 8, limit: 4, match: (n, x, y, z) => want(n) && !skills.isUnreachable({ x, y, z }) && !skills.isDangerousToDig({ x, y, z }) && skills.isExposed({ x, y, z }) }),
        warts: this.world.findBlocks(bot.pos, { radius: 16, below: 6, above: 6, limit: 4, match: (n, x, y, z) => n === 'nether_wart' && this.world.getBlock(x, y, z)?.age === 3 && !skills.isUnreachable({ x, y, z }) }),
        soil: this.world.findBlocks(bot.pos, { radius: 16, below: 6, above: 6, limit: 4, match: (n, x, y, z) => n === 'soul_sand' && skills.isAir({ x, y: y + 1, z }) && !skills.isUnreachable({ x, y: y + 1, z }) })
      }
    }
    const scan = this.netherScan

    // ネザーウォート: 育ったら収穫、ソウルサンドに植える
    const wart = scan.warts.find(p => this.world.getBlock(p.x, p.y, p.z)?.age === 3)
    if (wart) return { label: 'ネザーウォートを収穫', run: () => { if (skills.mine(wart) === false) skills.markUnreachable(wart, 60000) } }
    if (inv.count('nether_wart') > 0 && scan.soil.length > 0) {
      const spot = { ...scan.soil[0], y: scan.soil[0].y + 1 }
      return { label: 'ネザーウォートを植える', run: () => { const r = skills.placeAt(spot, 'nether_wart'); if (r === false) skills.markUnreachable(spot, 60000) } }
    }

    const ore = scan.ores.find(p => this.world.getBlock(p.x, p.y, p.z)?.boxes.length > 0)
    if (ore) return { label: `ネザーで ${this.world.getBlock(ore.x, ore.y, ore.z)?.name} を掘る`, run: () => { if (skills.mine(ore) === false) skills.markUnreachable(ore, 60000) } }
    return null
  }

  // 次の仕事。なければ null
  step() {
    // ネザーでは、ネザー用の仕事(ブランチマイニングや木こりはしない)
    if (this.bot.dimension === 1) return this.netherStep() || this.exploreStep()

    const byRole = {
      builder: [() => this.farmStep({ harvestOnly: true }), () => this.replantStep(), () => this.lumberStep(), () => this.flattenStep()],
      farmer: [() => this.farmStep(), () => this.breedStep(), () => this.dyeStep(), () => this.replantStep(), () => this.lumberStep()],
      miner: [() => this.farmStep({ harvestOnly: true }), () => this.smeltStep(), () => this.mineStep()],
      guard: [() => this.guardStep()],
      explorer: [() => this.lumberStep(), () => this.exploreStep()]
    }
    const steps = byRole[this.role] || byRole.miner
    for (const s of [...steps, () => this.weaponStep(), () => this.exploreStep()]) {
      const step = s()
      if (step && !step.blocked) return step
    }
    return null
  }

  // ==========================================================
  // 採掘係
  // ==========================================================

  // 生の鉄がたまったら焼く
  smeltStep() {
    const raw = this.inventory.count('raw_iron')
    if (raw < 8 || this.survival.smelt) return null
    return this.survival.smeltStep('raw_iron', raw)
  }

  // ブランチマイニング: ダイヤの高さで横穴を掘る(途中の鉄・石炭・金なども掘る)
  mineStep() {
    const inv = this.inventory
    if (inv.freeSlots() <= 4) return null // 持ち物がいっぱいなら先にしまう(survival がやる)
    const pickaxe = this.survival.bestTier('pickaxe')
    if (pickaxe >= TIER_LEVEL.iron) {
      return this.survival.mineOreStep(['diamond_ore', 'deepslate_diamond_ore'], 64, 'ダイヤ(ブランチマイニング)')
    }
    if (pickaxe >= TIER_LEVEL.stone) {
      return this.survival.mineOreStep(['iron_ore', 'deepslate_iron_ore'], 64, '鉄(ブランチマイニング)')
    }
    return null
  }

  // ==========================================================
  // 建築係
  // ==========================================================

  // 切った木の根元に苗木を植える(また木が生える)
  replantStep() {
    const inv = this.inventory
    const sapling = inv.find(isSapling)
    if (sapling < 0) return null
    const skills = this.skills
    this.replant = this.replant.filter(p => skills.isAir(p) && /^(dirt|grass_block|podzol|coarse_dirt|rooted_dirt)$/.test(this.world.getBlock(p.x, p.y - 1, p.z)?.name || '') && !skills.isUnreachable(p))
    const spot = this.replant[0]
    if (!spot) return null
    return {
      label: '苗木を植える',
      run: () => {
        const result = skills.placeAt(spot, isSapling)
        if (result === false) skills.markUnreachable(spot, 120000)
        else if (result) result.then(ok => { if (ok) { console.log('🌱 苗木を植えた'); this.replant.shift() } })
      }
    }
  }

  // 木こり: 丸太を貯める(家のチェストにしまうので、手元に少なくなったら切りに行く)
  lumberStep() {
    const inv = this.inventory
    if (inv.freeSlots() <= 4 || inv.count(isLog) >= 32) return null
    const step = this.survival.gatherWoodStep()
    // 切る丸太の根元(下が土)を覚えておいて、あとで苗木を植える
    const run = step.run
    step.label = '木こり'
    step.run = () => {
      const before = this.skills.dig?.pos
      run()
      const dig = this.skills.dig
      if (dig && dig !== before && isLog(dig.name)) {
        const below = this.world.getBlock(dig.pos.x, dig.pos.y - 1, dig.pos.z)?.name || ''
        if (/^(dirt|grass_block|podzol|coarse_dirt|rooted_dirt)$/.test(below) && !this.replant.some(p => p.x === dig.pos.x && p.z === dig.pos.z)) {
          this.replant.push({ ...dig.pos })
        }
      }
    }
    return step
  }

  // 整地: 家のまわりを家の床の高さにそろえる。終わったら広げる
  //  - 高い所(床より上の自然のブロック・木)は掘る
  //  - 低い所(床より下の穴)は土・丸石で埋める
  flattenStep() {
    const survival = this.survival
    const house = survival.builder.house
    if (!survival.builder.done || !house || this.flattenRadius > FLATTEN_MAX) return null
    const center = survival.builder.center()
    if (distance3(center, this.bot.pos) > 48 || !this.world.isLoaded(center.x, center.z)) return null
    const skills = this.skills
    const base = house.y // この高さの上に立てるように

    // 次に手を入れる場所(重いので1秒に1回だけ探す)
    if (!this.flattenTarget || this.bot.ticks - this.flattenScanTick > 20) {
      this.flattenScanTick = this.bot.ticks
      this.flattenTarget = this.findFlattenTarget(center, base)
      if (!this.flattenTarget) {
        this.flattenRadius += 2
        if (this.flattenRadius <= FLATTEN_MAX) console.log(`🏞️ 整地が終わったので、半径 ${this.flattenRadius} まで広げる`)
        else console.log('🏞️ 整地が全部終わった')
        return null
      }
    }

    const target = this.flattenTarget
    if (target.dig) {
      return { label: '整地(けずる)', run: () => { if (skills.mine(target.pos) === false) skills.markUnreachable(target.pos, 120000) } }
    }
    if (!skills.hasBuildingBlocks()) return survival.gatherStoneStep()
    return {
      label: '整地(うめる)',
      run: () => {
        if (distance3(this.bot.eyePos(), { x: target.pos.x + 0.5, y: target.pos.y + 0.5, z: target.pos.z + 0.5 }) > 4.2) {
          if (skills.walkTo({ x: target.pos.x, y: base, z: target.pos.z }, 2.5) === false) skills.markUnreachable(target.pos, 120000)
          return
        }
        const result = skills.placeAt(target.pos, name => name === 'dirt' || name === 'cobblestone' || name === 'cobbled_deepslate')
        if (result === false) skills.markUnreachable(target.pos, 120000)
      }
    }
  }

  // チャットで頼まれた整地(!整地): 頼んだ人の足もとの高さにそろえる。自然のブロックだけ削り、穴は埋める
  //   req: { center, base, radius, slot }。終わったら null を返す(request を終える)
  requestedFlattenStep(req) {
    const skills = this.skills
    if (distance3(req.center, this.bot.pos) > 64) return { label: '整地する所へ行く', run: () => skills.walkTo({ x: req.center.x, y: req.base, z: req.center.z }, 3) }
    if (!this.world.isLoaded(req.center.x, req.center.z)) return null
    if (!req.target || this.bot.ticks - (req.scanTick || -1000) > 20) {
      req.scanTick = this.bot.ticks
      req.target = this.findFlattenTarget(req.center, req.base, { radius: req.radius, skip: () => false, slot: req.slot })
      if (!req.target) return null
    }
    const target = req.target
    if (target.dig) {
      return { label: '整地(けずる)', run: () => { if (skills.mine(target.pos) === false) skills.markUnreachable(target.pos, 120000) } }
    }
    if (!skills.hasBuildingBlocks()) return this.survival.gatherStoneStep()
    return {
      label: '整地(うめる)',
      run: () => {
        if (distance3(this.bot.eyePos(), { x: target.pos.x + 0.5, y: target.pos.y + 0.5, z: target.pos.z + 0.5 }) > 4.2) {
          if (skills.walkTo({ x: target.pos.x, y: req.base, z: target.pos.z }, 2.5) === false) skills.markUnreachable(target.pos, 120000)
          return
        }
        const result = skills.placeAt(target.pos, name => name === 'dirt' || name === 'cobblestone' || name === 'cobbled_deepslate')
        if (result === false) skills.markUnreachable(target.pos, 120000)
      }
    }
  }

  // 整地する範囲で、近い所から1つ探す
  //   radius: 半径(既定は家のまわりの整地の広さ) / skip(x, z): 触らない所 / slot: { index, count } みんなで分けるときの自分の受け持ち(扇形)
  findFlattenTarget(center, base, { radius = this.flattenRadius, skip = null, slot = null } = {}) {
    const skills = this.skills
    const world = this.world
    const house = this.survival.builder.house
    const inHouse = skip || ((x, z) => x >= house.x - 1 && x <= house.x + 7 && z >= house.z - 1 && z <= house.z + 7)
    const mine = (dx, dz) => !slot || slot.count <= 1 || Math.floor((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI) * slot.count) % slot.count === slot.index
    const r = radius
    const cells = []
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const x = center.x + dx
        const z = center.z + dz
        if (inHouse(x, z) || !mine(dx, dz)) continue
        cells.push({ x, z, d: Math.hypot(x - this.bot.pos.x, z - this.bot.pos.z) })
      }
    }
    cells.sort((a, b) => a.d - b.d)

    for (const { x, z } of cells) {
      // 高い所: 床の高さ〜+6 にある自然のブロック(木・葉も)。上から順に
      for (let y = base + 6; y >= base; y--) {
        const p = { x, y, z }
        const block = world.getBlock(x, y, z)
        if (!block) break
        if (block.boxes.length === 0 || skills.isUnreachable(p)) continue
        const natural = skills.isNatural(p) || /_(log|leaves)$/.test(block.name)
        if (!natural || skills.isDangerousToDig(p)) continue
        return { pos: p, dig: true }
      }
      // 低い所: 床の1段下(立つ足場)が空いていたら埋める(深い穴は下から)
      const floor = { x, y: base - 1, z }
      const below = world.getBlock(x, base - 1, z)
      if (below && below.boxes.length === 0 && !skills.isUnreachable(floor) && !/lava/.test(below.name)) {
        let q = floor
        while (q.y > base - 4 && !skills.isSolid({ x, y: q.y - 1, z })) q = { x, y: q.y - 1, z }
        if (!skills.isUnreachable(q)) return { pos: q, dig: false }
      }
    }
    return null
  }

  // ==========================================================
  // 畑(小麦・ニンジン・ジャガイモ・ビートルート)
  // ==========================================================

  // 収穫して植え直す。畑がなければ、水のそばを耕して作る
  farmStep({ harvestOnly = false } = {}) {
    const survival = this.survival
    const home = survival.home
    if (!home || distance3(home, this.bot.pos) > 48 || !this.world.isLoaded(home.x, home.z)) return null
    const skills = this.skills
    const inv = this.inventory

    // 畑の様子(重いので2秒に1回だけ見る)
    if (!this.farmScan || this.bot.ticks - this.farmScan.tick > 40) {
      const others = [...this.bot.entities.values()].filter(e => e.type === 'player' && !/^(Mikan|Yuzu)$/.test(e.name))
      const mine = p => !others.some(e => distance3(e.pos, p) < 24) // ほかの人の畑かもしれない所は触らない
      this.farmScan = {
        tick: this.bot.ticks,
        ripe: this.world.findBlocks(home, { radius: 24, below: 4, above: 4, limit: 8, match: (n, x, y, z) => CROPS[n] && this.world.getBlock(x, y, z)?.growth === 7 && mine({ x, y, z }) && !skills.isUnreachable({ x, y, z }) }),
        empty: this.world.findBlocks(home, { radius: 24, below: 4, above: 4, limit: 8, match: (n, x, y, z) => n === 'farmland' && skills.isAir({ x, y: y + 1, z }) && mine({ x, y, z }) && !skills.isUnreachable({ x, y: y + 1, z }) }),
        farmland: this.world.findBlocks(home, { radius: 24, below: 4, above: 4, limit: 32, match: n => n === 'farmland' }).length
      }
    }
    const scan = this.farmScan

    // 1. 育った作物を収穫
    if (scan.ripe.length > 0 && inv.freeSlots() > 2) {
      const crop = scan.ripe[0]
      return {
        label: '収穫',
        run: () => {
          if (this.world.getBlock(crop.x, crop.y, crop.z)?.growth !== 7) { scan.ripe.shift(); return }
          if (skills.mine(crop) === false) skills.markUnreachable(crop, 60000)
        }
      }
    }
    if (harvestOnly) return null

    // 2. 空いている耕地に植える
    const seed = SEEDS.find(n => inv.count(n) > 0)
    if (scan.empty.length > 0 && seed) {
      const spot = { ...scan.empty[0], y: scan.empty[0].y + 1 }
      return {
        label: '種を植える',
        run: () => {
          const result = skills.placeAt(spot, n => SEEDS.includes(n))
          if (result === false) skills.markUnreachable(spot, 60000)
          else if (result) result.then(ok => { if (ok) scan.empty.shift() })
        }
      }
    }

    // 3. 畑を作る(耕地が少なくて、種とクワがあれば)
    if (scan.farmland >= 24 || !seed) return null
    const hoe = inv.find(n => n.endsWith('_hoe'))
    if (hoe < 0) return survival.craftStep('stone_hoe')
    if (!this.tillScan || this.bot.ticks - this.tillScan.tick > 40) {
      // 水から4マス以内の、上が空いている土・草ブロック
      const water = this.world.findBlocks(home, { radius: 16, below: 4, above: 2, limit: 4, match: n => /^(water|flowing_water)$/.test(n) })
      let spot = null
      for (const w of water) {
        const near = this.world.findBlocks(w, { radius: 4, below: 0, above: 0, limit: 8, match: (n, x, y, z) => /^(dirt|grass_block)$/.test(n) && skills.isAir({ x, y: y + 1, z }) && !skills.isUnreachable({ x, y, z }) })
        if (near.length) { spot = near[0]; break }
      }
      this.tillScan = { tick: this.bot.ticks, spot }
    }
    const till = this.tillScan.spot
    if (!till) return null
    return {
      label: '畑を耕す',
      run: () => {
        const top = { x: till.x + 0.5, y: till.y + 1, z: till.z + 0.5 }
        if (distance3(this.bot.eyePos(), top) > 4.2) {
          if (skills.walkTo({ x: till.x, y: till.y + 1, z: till.z }, 2.5) === false) skills.markUnreachable(till, 120000)
          return
        }
        if (!inv.hold(hoe)) return
        if (!skills.aimAt(top)) return
        skills.clickBlock(till, 1, { x: 0.5, y: 1, z: 0.5 })
        this.tillScan = null
        this.farmScan = null
        console.log('🌾 畑を耕した')
      }
    }
  }

  // ==========================================================
  // ポータルでネザーへ行く・戻る
  // ==========================================================

  startPortalTrip() {
    this.stopPortalTrip()
    this.portalTrip = { from: this.bot.dimension || 0, since: Date.now(), warned: 0 }
  }

  // やめる(建てかけのポータルの作業も消す)
  stopPortalTrip() {
    const job = this.survival.blueprints.job
    if (job && job.title === 'ネザーポータル') this.survival.blueprints.job = null
    this.portalTrip = null
  }

  portalStep() {
    const trip = this.portalTrip
    const bot = this.bot
    const skills = this.skills
    const inv = this.inventory
    const names = { 0: 'オーバーワールド', 1: 'ネザー', 2: 'エンド' }

    // 着いた
    if ((bot.dimension || 0) !== trip.from) {
      bot.say(`${names[bot.dimension || 0]}に着きました`)
      this.portalTrip = null
      return null
    }
    if (Date.now() - trip.since > 10 * 60000) {
      bot.say('ポータルに入れませんでした')
      this.portalTrip = null
      return null
    }

    // 近くのポータル
    if (!this.portalScan || bot.ticks - this.portalScan.tick > 40) {
      const [portal] = this.world.findBlocks(bot.pos, { radius: 48, below: 16, above: 16, limit: 1, match: n => n === 'portal' })
      this.portalScan = { tick: bot.ticks, portal: portal || null }
    }
    const portal = this.portalScan.portal
    if (portal) {
      return {
        label: 'ポータルに入る',
        run: () => {
          const inside = Math.floor(bot.pos.x) === portal.x && Math.floor(bot.pos.z) === portal.z && Math.abs(Math.floor(bot.pos.y) - portal.y) <= 1
          if (inside) { bot.lookAround(); return } // 中で待つ(数秒でワープする)
          if (!bot.navigate({ x: portal.x + 0.5, y: portal.y, z: portal.z + 0.5 }, { sprint: false, range: 0.3 })) {
            skills.walkTo(portal, 0.5)
          }
        }
      }
    }

    // ポータルがない: 黒曜石の枠を建てて火をつける
    const builder = this.survival.blueprints
    if (trip.frame) {
      // 建てている途中(置けない所の後回しが解けるのを待つ間も、ここを離れない)
      if (builder.job) return builder.step() || { label: 'ポータルを建てる(待つ)', run: () => bot.lookAround() }
      // 枠が建たなかった(置けない場所だった): 別の場所で建て直す
      if (this.world.getBlock(trip.frame.x, trip.frame.y, trip.frame.z)?.name !== 'obsidian') {
        trip.frame = null
        return { label: 'ポータルを建てる場所を探す', run: () => skills.exploreStep() }
      }
      // 建て終わった: 内側の一番下の黒曜石の上面に火をつける
      const base = trip.frame
      const flint = inv.find('flint_and_steel')
      if (flint < 0) return null
      return {
        label: 'ポータルに火をつける',
        run: () => {
          const top = { x: base.x + 0.5, y: base.y + 1, z: base.z + 0.5 }
          if (distance3(bot.eyePos(), top) > 4) { skills.walkTo({ x: base.x, y: base.y + 1, z: base.z + 1 }, 2); return }
          if (!inv.hold(flint) || !skills.aimAt(top)) return
          skills.clickBlock(base, 1, { x: 0.5, y: 1, z: 0.5 })
          this.portalScan = null
        }
      }
    }
    if (inv.count('obsidian') >= 10 && inv.count('flint_and_steel') > 0 && !builder.job) {
      // まわり8ブロックで、枠(横4・高さ5)を建てられる場所を探す(重いので2秒に1回)
      if (!trip.siteScan || bot.ticks - trip.siteScan.tick > 40) trip.siteScan = { tick: bot.ticks, site: this.findPortalSite() }
      const site = trip.siteScan.site
      if (!site) return { label: 'ポータルを建てる場所を探す', run: () => skills.exploreStep() }
      // 設計図は「立っている所 + 1」を角にするので、角の1つ手前に立つ
      const stand = { x: site.x - 1, y: site.y, z: site.z - 1 }
      if (Math.floor(bot.pos.x) !== stand.x || Math.floor(bot.pos.z) !== stand.z || Math.abs(Math.floor(bot.pos.y) - stand.y) > 0) {
        return {
          label: 'ポータルを建てる場所へ行く',
          run: () => {
            if (!bot.navigate({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }, { sprint: false, range: 0.3 })) {
              if (skills.walkTo(stand, 0.5) === false) trip.siteScan = null
            }
          }
        }
      }
      builder.start('nether_portal', bot.pos)
      trip.frame = { x: site.x + 1, y: site.y, z: site.z } // 下の黒曜石(内側の左)
      return builder.step()
    }
    if (Date.now() - trip.warned > 60000) {
      bot.say('ポータルが近くにありません(黒曜石10個と火打石と打ち金があれば作ります)')
      trip.warned = Date.now()
    }
    return null
  }

  // ポータルの枠を建てられる場所(角の位置)。枠の範囲に水・溶岩・葉・木・人の置いた物がなく、
  // 立つ所(角の手前)に立てて、下の段の下が地面
  findPortalSite() {
    const skills = this.skills
    const f = skills.feet()
    let best = null
    for (let dx = -8; dx <= 8; dx++) {
      for (let dz = -8; dz <= 8; dz++) {
        for (const dy of [0, -1, 1, -2, 2]) {
          const o = { x: f.x + dx, y: f.y + dy, z: f.z + dz }
          if (!this.bot.pathfinder.standable(o.x - 1, o.y, o.z - 1)) continue
          let ok = true
          for (let i = 0; i < 4 && ok; i++) {
            if (!skills.isSolid({ x: o.x + i, y: o.y - 1, z: o.z })) ok = false
            for (let h = 0; h < 5 && ok; h++) {
              const p = { x: o.x + i, y: o.y + h, z: o.z }
              const block = this.world.getBlock(p.x, p.y, p.z)
              if (!block || /water|lava|_leaves|_log/.test(block.name)) ok = false
              else if (block.boxes.length > 0 && !skills.isNatural(p)) ok = false
              else if (skills.isUnreachable(p)) ok = false
            }
          }
          if (!ok) continue
          const d = Math.abs(dx) + Math.abs(dz) + Math.abs(dy) * 2
          if (!best || d < best.d) best = { ...o, d }
        }
      }
    }
    return best
  }

  // ==========================================================
  // 染料: 花を摘んで、染料にする
  // ==========================================================

  dyeStep() {
    const inv = this.inventory
    const skills = this.skills
    // 1. 持っている花を染料にする
    const flower = inv.find(n => FLOWERS.includes(n))
    if (flower >= 0 && !this.survival.craftResting() && inv.canCraft(n => n.endsWith('_dye'))) {
      return { label: '染料を作る', run: () => this.survival.startCraft(n => n.endsWith('_dye'), false) }
    }
    // 2. 近くの花を摘む(家のまわり16ブロック)
    const home = this.survival.home || this.bot.pos
    if (inv.count(n => n.endsWith('_dye')) >= 64 || inv.freeSlots() <= 4) return null
    if (!this.flowerScan || this.bot.ticks - this.flowerScan.tick > 60) {
      const others = [...this.bot.entities.values()].filter(e => e.type === 'player' && !ROLES[e.name])
      this.flowerScan = {
        tick: this.bot.ticks,
        list: this.world.findBlocks(home, { radius: 16, below: 4, above: 4, limit: 4, match: (n, x, y, z) => FLOWERS.includes(n) && !skills.isUnreachable({ x, y, z }) && !others.some(e => distance3(e.pos, { x, y, z }) < 24) })
      }
    }
    const target = this.flowerScan.list.find(p => FLOWERS.includes(this.world.getBlock(p.x, p.y, p.z)?.name || ''))
    if (!target) return null
    return { label: '花を摘む', run: () => { if (skills.mine(target) === false) skills.markUnreachable(target, 120000) } }
  }

  // ==========================================================
  // 動物の繁殖: 同じ種類の2頭にエサをやる
  // ==========================================================

  breedStep() {
    const home = this.survival.home || this.bot.pos
    const inv = this.inventory
    const bot = this.bot
    const now = Date.now()
    this.fed = this.fed || new Map() // 動物のid -> エサをやった時刻
    for (const [animal, food] of Object.entries(BREED_FOOD)) {
      if (inv.count(food) < 2) continue
      const herd = [...bot.entities.values()].filter(e => e.name === animal && distance3(e.pos, home) < 16)
      if (herd.length < 2) continue
      const hungry = herd.filter(e => now - (this.fed.get(e.id) || 0) > 5 * 60000)
      if (hungry.length < 2) continue
      const target = hungry.sort((a, b) => distance3(a.pos, bot.pos) - distance3(b.pos, bot.pos))[0]
      return {
        label: `${animal} にエサをやる`,
        run: () => {
          if (distance3(target.pos, bot.pos) > 3) {
            bot.navigate(target.pos, { sprint: false, range: 2 })
            return
          }
          const slot = inv.find(food)
          if (!inv.hold(slot)) return
          if (this.skills.openEntityUse(target)) {
            this.fed.set(target.id, Date.now())
            console.log(`🐄 ${animal} にエサをやった`)
          }
        }
      }
    }
    return null
  }

  // ==========================================================
  // 共通
  // ==========================================================

  // 警備: 家のまわりを見回って、敵を倒す(bot.js の見張りに任せる)
  guardStep() {
    const home = this.survival.home
    if (!home || this.bot.guard) return null
    this.bot.guard = { x: home.x, y: home.y, z: home.z, radius: 24 }
    console.log('🛡️ 警備を始める(家のまわり 24 ブロック)')
    return null
  }

  // 武器: 弓と矢(材料があれば作る)
  weaponStep() {
    const inv = this.inventory
    if (inv.count('bow') === 0 && inv.count('string') >= 3 && inv.count('stick') >= 3) {
      return this.survival.craftStep('bow')
    }
    if (inv.count('arrow') < 32 && inv.count('flint') >= 1 && inv.count('feather') >= 1 && inv.count('stick') >= 1) {
      return this.survival.craftStep('arrow')
    }
    return null
  }

  // 探索: 家のまわりの、まだ行っていない場所(チャンク)を見て回る
  exploreStep() {
    const origin = this.survival.home || this.bot.pos
    const here = `${Math.floor(this.bot.pos.x) >> 4},${Math.floor(this.bot.pos.z) >> 4}`
    this.visited.add(here)

    if (!this.exploreGoal || this.visited.has(this.exploreGoal.key) || this.skills.isUnreachable(this.exploreGoal.pos)) {
      this.exploreGoal = null
      const ocx = Math.floor(origin.x) >> 4
      const ocz = Math.floor(origin.z) >> 4
      const maxRing = Math.floor(EXPLORE_RANGE / 16)
      outer: for (let ring = 1; ring <= maxRing; ring++) {
        for (let dx = -ring; dx <= ring; dx++) {
          for (let dz = -ring; dz <= ring; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue
            const key = `${ocx + dx},${ocz + dz}`
            if (this.visited.has(key)) continue
            const pos = { x: (ocx + dx) * 16 + 8, y: Math.floor(this.bot.pos.y), z: (ocz + dz) * 16 + 8 }
            if (this.skills.isUnreachable(pos)) continue
            this.exploreGoal = { key, pos }
            break outer
          }
        }
      }
      if (!this.exploreGoal) {
        this.visited.clear() // 全部見たら、また最初から
        return null
      }
    }

    const goal = this.exploreGoal
    return {
      label: '探索',
      run: () => {
        if (horizontalDistance(goal.pos, this.bot.pos) < 8) {
          this.visited.add(goal.key)
          return
        }
        const ground = this.bot.pathfinder.groundOf({ x: goal.pos.x, y: this.bot.pos.y + 8, z: goal.pos.z })
        if (!this.bot.navigate({ x: goal.pos.x, y: ground.y, z: goal.pos.z }, { sprint: false, range: 4 })) {
          this.skills.markUnreachable(goal.pos, 10 * 60000)
        }
      }
    }
  }
}

module.exports = { Work }
