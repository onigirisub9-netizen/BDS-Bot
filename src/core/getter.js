// ============================================================
// 物を手に入れる(何をどの順番でするか決める)
//
// ほしい物から逆にたどって、「集める → 焼く → 作る」の順番を自分で考える。
//  - 作り方(レシピ)は、サーバーが送ってくる物をそのまま使う。だから作れる物はほとんど全部たどれる
//  - 元になる物(木・石・鉱石・砂・モブの落とし物など)と、かまどで焼く物だけ、下の表に書く
//  - 持ち物は毎回見直すので、途中で拾った・なくした・死んだあとも、そこから続きを考える
//
// 考え方は AltoClef(https://github.com/gaucho-matrero/altoclef ・MIT)の
// 「大きな目的を小さな仕事に分ける」を参考にした。コードは統合版の bot 用に一から書いた。
// ============================================================

const { TIER_LEVEL, distance3 } = require('./skills')

const isLogName = name => /_(log|stem)$/.test(name) && !name.startsWith('stripped_')
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']
const COOKED = { beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken', mutton: 'cooked_mutton', rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon', potato: 'baked_potato' }

// 掘って手に入る物: { blocks: 掘るブロック, level: いるツルハシの強さ, y: よくある高さ(地下の物だけ), cost: 手間 }
const GATHER = {
  cobblestone: { blocks: ['stone', 'cobblestone'], level: 1, cost: 3, how: 'stone' },
  cobbled_deepslate: { blocks: ['deepslate', 'cobbled_deepslate'], level: 1, y: -8, cost: 12 },
  coal: { blocks: ['coal_ore', 'deepslate_coal_ore'], level: 1, y: 48, cost: 8 },
  raw_iron: { blocks: ['iron_ore', 'deepslate_iron_ore'], level: 2, y: 16, cost: 14 },
  raw_copper: { blocks: ['copper_ore', 'deepslate_copper_ore'], level: 2, y: 48, cost: 12 },
  raw_gold: { blocks: ['gold_ore', 'deepslate_gold_ore'], level: 3, y: -16, cost: 40 },
  redstone: { blocks: ['redstone_ore', 'lit_redstone_ore', 'deepslate_redstone_ore', 'lit_deepslate_redstone_ore'], level: 3, y: -56, cost: 30 },
  lapis_lazuli: { blocks: ['lapis_ore', 'deepslate_lapis_ore'], level: 2, y: 0, cost: 25 },
  diamond: { blocks: ['diamond_ore', 'deepslate_diamond_ore'], level: 3, y: -54, cost: 80 },
  obsidian: { blocks: ['obsidian'], level: 4, y: -54, cost: 120 },
  dirt: { blocks: ['dirt', 'grass_block'], cost: 1 },
  sand: { blocks: ['sand'], cost: 3 },
  red_sand: { blocks: ['red_sand'], cost: 20 },
  gravel: { blocks: ['gravel'], cost: 4 },
  flint: { blocks: ['gravel'], cost: 20 },
  clay_ball: { blocks: ['clay'], cost: 8 },
  sugar_cane: { blocks: ['sugar_cane', 'reeds'], cost: 10 },
  cactus: { blocks: ['cactus'], cost: 15 },
  bamboo: { blocks: ['bamboo'], cost: 15 },
  wheat_seeds: { blocks: ['short_grass', 'tallgrass', 'tall_grass'], cost: 6 },
  andesite: { blocks: ['andesite'], level: 1, cost: 6 },
  diorite: { blocks: ['diorite'], level: 1, cost: 6 },
  granite: { blocks: ['granite'], level: 1, cost: 6 },
  tuff: { blocks: ['tuff'], level: 1, y: -8, cost: 10 }
}
for (const w of WOODS) GATHER[w + '_log'] = { blocks: [w + '_log'], cost: w === 'oak' ? 3 : 5, how: 'wood' }
for (const f of ['poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'brown_mushroom', 'red_mushroom']) GATHER[f] = { blocks: [f], cost: 12 }

// モブを倒して手に入る物
const KILL = {
  leather: { mobs: ['cow'], cost: 12 },
  beef: { mobs: ['cow'], cost: 8 },
  porkchop: { mobs: ['pig'], cost: 8 },
  mutton: { mobs: ['sheep'], cost: 8 },
  chicken: { mobs: ['chicken'], cost: 8 },
  feather: { mobs: ['chicken'], cost: 10 },
  white_wool: { mobs: ['sheep'], cost: 10 },
  string: { mobs: ['spider'], cost: 20 },
  bone: { mobs: ['skeleton'], cost: 20 },
  arrow: { mobs: ['skeleton'], cost: 25 },
  rotten_flesh: { mobs: ['zombie', 'husk'], cost: 12 },
  spider_eye: { mobs: ['spider'], cost: 30 }
}

// かまどで焼く物: 出来る物 → 元の物(どれでもよい)
const SMELT = {
  iron_ingot: ['raw_iron'],
  gold_ingot: ['raw_gold'],
  copper_ingot: ['raw_copper'],
  glass: ['sand', 'red_sand'],
  stone: ['cobblestone'],
  smooth_stone: ['stone'],
  deepslate: ['cobbled_deepslate'],
  brick: ['clay_ball'],
  hardened_clay: ['clay'],
  charcoal: WOODS.map(w => w + '_log'),
  green_dye: ['cactus'],
  smooth_sandstone: ['sandstone'],
  cracked_stone_bricks: ['stone_bricks']
}
for (const [raw, done] of Object.entries(COOKED)) SMELT[done] = [raw]

// 日本語の名前(よく使う物。ほかは英語の名前で)
const JA = {
  木: 'oak_log', 丸太: 'oak_log', 原木: 'oak_log', 板: 'oak_planks', 板材: 'oak_planks', 棒: 'stick', 作業台: 'crafting_table', かまど: 'furnace', チェスト: 'chest',
  石: 'stone', 丸石: 'cobblestone', 土: 'dirt', 砂: 'sand', 砂利: 'gravel', 火打石: 'flint', 粘土: 'clay_ball', レンガ: 'brick', ガラス: 'glass', 石炭: 'coal', 木炭: 'charcoal',
  鉄: 'iron_ingot', 鉄インゴット: 'iron_ingot', 金: 'gold_ingot', 金インゴット: 'gold_ingot', 銅: 'copper_ingot', 銅インゴット: 'copper_ingot', ダイヤ: 'diamond', ダイヤモンド: 'diamond', レッドストーン: 'redstone', ラピス: 'lapis_lazuli', ラピスラズリ: 'lapis_lazuli', 黒曜石: 'obsidian',
  たいまつ: 'torch', 松明: 'torch', はしご: 'ladder', バケツ: 'bucket', 水バケツ: 'water_bucket', ハサミ: 'shears', 火打石と打ち金: 'flint_and_steel', 弓: 'bow', 矢: 'arrow', 盾: 'shield', 釣り竿: 'fishing_rod', コンパス: 'compass', 時計: 'clock',
  紙: 'paper', 本: 'book', 本棚: 'bookshelf', 革: 'leather', 羽: 'feather', 羽根: 'feather', 糸: 'string', 骨: 'bone', 骨粉: 'bone_meal', 羊毛: 'white_wool', ベッド: 'white_bed', ドア: 'wooden_door', ボート: 'oak_boat', トロッコ: 'minecart', レール: 'rail',
  ホッパー: 'hopper', ピストン: 'piston', ディスペンサー: 'dispenser', ドロッパー: 'dropper', オブザーバー: 'observer', 樽: 'barrel', 溶鉱炉: 'blast_furnace', 燻製器: 'smoker', 金床: 'anvil', エンチャントテーブル: 'enchanting_table', エンチャント台: 'enchanting_table', 砥石: 'grindstone', 鍛冶台: 'smithing_table', 石切台: 'stonecutter_block', サトウキビ: 'sugar_cane', サボテン: 'cactus', ステーキ: 'cooked_beef'
}
for (const [ja, en] of Object.entries({ 木の: 'wooden', 石の: 'stone', 鉄の: 'iron', 金の: 'golden', ダイヤの: 'diamond' })) {
  for (const [tj, te] of Object.entries({ ツルハシ: 'pickaxe', つるはし: 'pickaxe', 剣: 'sword', 斧: 'axe', シャベル: 'shovel', クワ: 'hoe', ヘルメット: 'helmet', チェストプレート: 'chestplate', レギンス: 'leggings', ブーツ: 'boots' })) JA[ja + tj] = en + '_' + te
}

const GATHER_FIRST = /_(planks|log|stem|wood)$/ // 種類を変えられない木材(最後に集める)
const PICKS = [null, 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe']
const STUCK_MS = 10 * 60000 // これだけ何も増えなければ、あきらめる
const AUTO_REST_MS = 20 * 60000 // 自分で決めた目標が進まなければ、これだけ休む

class Getter {
  constructor(survival) {
    this.survival = survival
    this.graph = null
    this.uses = new Set() // 今の計画で使う物(捨てない・しまわない)
    this.usesUntil = 0
    this.hunt = { mobs: [], until: 0 } // 今狙ってほしいモブ(bot.js が見る)
    this.watch = null
    this.autoRest = new Map() // 目標 → この時刻まで休む
  }

  get bot() { return this.survival.bot }
  get inventory() { return this.survival.inventory || this.bot.inventory }

  // 頼まれた名前 → アイテムの名前(分からなければ null)
  resolve(word) {
    const raw = String(word || '').trim()
    const ids = this.inventory.itemIds
    const name = (JA[raw] || raw).toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_')
    if (ids.has(name)) return name
    const alias = { white_bed: 'bed', hardened_clay: 'terracotta', stonecutter_block: 'stonecutter' }[name]
    return alias && ids.has(alias) ? alias : null
  }

  // ==========================================================
  // 作り方の表(レシピが届いたら1回だけ作る)
  // ==========================================================

  build() {
    const inv = this.inventory
    const count = inv.recipes?.length || 0
    if (this.graph && this.graph.count === count) return this.graph
    const recipes = new Map() // 出来る物 → [{ out, n, need: [{ names, count }], table }]
    const all = []
    for (const r of inv.recipes || []) {
      const out = inv.name(r.output)
      if (!out || !r.output.count) continue
      const groups = new Map()
      let ok = true
      for (const ing of r.input) {
        if (!ing || ing.type !== 'valid' || ing.descriptor_type === 'empty') continue
        const names = inv.ingredientNames(ing)
        if (!names.length) { ok = false; break }
        const key = names.join('|')
        const g = groups.get(key) || { names, count: 0 }
        g.count++
        groups.set(key, g)
      }
      if (!ok || !groups.size) continue
      const rec = { out, n: r.output.count, need: [...groups.values()], table: r.width > 2 || r.height > 2 }
      if (rec.need.some(g => g.names.length === 1 && g.names[0] === out)) continue // 自分から自分(色の塗り直しなど)
      if (!recipes.has(out)) recipes.set(out, [])
      recipes.get(out).push(rec)
      all.push(rec)
    }

    // いちばん楽な手に入れ方(手間の合計が小さい物)を、変わらなくなるまで計算する
    const cost = new Map()
    const via = new Map()
    const better = (item, c, v) => {
      if (c + 1e-9 < (cost.get(item) ?? Infinity)) { cost.set(item, c); via.set(item, v); return true }
      return false
    }
    for (const [item, src] of Object.entries(GATHER)) better(item, src.cost, { kind: 'gather', src })
    for (const [item, src] of Object.entries(KILL)) better(item, src.cost, { kind: 'kill', src })
    const cheapest = names => names.reduce((best, n) => ((cost.get(n) ?? Infinity) < (cost.get(best) ?? Infinity) ? n : best), names[0])
    for (let round = 0, changed = true; changed && round < 40; round++) {
      changed = false
      for (const [item, inputs] of Object.entries(SMELT)) {
        const c = cost.get(cheapest(inputs))
        if (c !== undefined && better(item, c + 2, { kind: 'smelt', inputs })) changed = true
      }
      const bucket = cost.get('bucket')
      if (bucket !== undefined && better('water_bucket', bucket + 3, { kind: 'fill' })) changed = true
      for (const rec of all) {
        let sum = rec.table ? 0.5 : 0.3
        for (const g of rec.need) sum += (cost.get(cheapest(g.names)) ?? Infinity) * g.count
        if (sum < Infinity && better(rec.out, sum / rec.n, { kind: 'craft', rec })) changed = true
      }
    }
    this.graph = { count, recipes, cost, via, cheapest }
    return this.graph
  }

  // ==========================================================
  // 計画
  // ==========================================================

  // item を amount 個そろえるまでの仕事の一覧(先にやる順)。取り方がなければ null。もうあれば []
  plan(item, amount, { stock, pick, tableNear } = {}) {
    const graph = this.build()
    if (!stock) {
      stock = new Map()
      for (const s of this.inventory.slots) {
        const name = s.network_id ? this.inventory.name(s) : null
        if (name) stock.set(name, (stock.get(name) || 0) + s.count)
      }
    } else stock = new Map(stock)
    const st = {
      graph,
      stock,
      tasks: [],
      uses: new Set([item]),
      pick: pick ?? this.survival.bestTier('pickaxe'),
      table: tableNear ?? this.knownTable() !== null,
      open: new Set()
    }
    if (!this.solve(st, item, amount, false)) return null
    return { tasks: st.tasks, uses: st.uses }
  }

  has(st, name) { return st.stock.get(name) || 0 }

  take(st, name, n) {
    const got = Math.min(n, this.has(st, name))
    if (got > 0) st.stock.set(name, this.has(st, name) - got)
    return got
  }

  // rec を times 回、今ある物だけで作れるか
  coveredBy(st, rec, times) {
    return rec.need.every(g => g.names.reduce((sum, n) => sum + this.has(st, n), 0) >= g.count * times)
  }

  // 材料(どれでもよい names)を n 個
  solveAny(st, names, n) {
    for (const name of names) st.uses.add(name)
    // 持っている物から(多い物から使う)
    for (const name of [...names].sort((a, b) => this.has(st, b) - this.has(st, a))) n -= this.take(st, name, n)
    if (n <= 0) return true
    // 今ある物ですぐ作れる種類(シラカバの丸太があればシラカバの板材)。なければいちばん楽な物
    const ready = names.find(name => (st.graph.recipes.get(name) || []).some(r => this.coveredBy(st, r, 1)))
    if (ready) {
      const rec = st.graph.recipes.get(ready).find(r => this.coveredBy(st, r, 1))
      let times = Math.ceil(n / rec.n)
      while (times > 1 && !this.coveredBy(st, rec, times)) times--
      const part = Math.min(n, times * rec.n)
      if (!this.craft(st, rec, part)) return false
      return part >= n || this.solveAny(st, names, n - part)
    }
    const best = st.graph.cheapest(names)
    return this.solve(st, best, n, names.length > 1 || st.anyWood)
  }

  craft(st, rec, n) {
    const times = Math.ceil(n / rec.n)
    // 作業台が先(あとから作ると、この物のために集めた板材を作業台に使ってしまう)
    if (rec.table && !st.table) {
      st.table = true // (作業台の材料を考えるときに、もう一度ここへ来ないように)
      if (!this.take(st, 'crafting_table', 1) && !this.solve(st, 'crafting_table', 1, true)) return false
    }
    // 種類が決まっている材料は、持っている分を先に取り分ける(「どれでもよい」材料に使ってしまわない)。
    // 集めるのは「どれでもよい」材料から(あとから棒などを作ると、決まった種類の板材を使ってしまう)
    const need = rec.need.map(g => ({ names: g.names, n: g.count * times }))
    for (const g of need) if (g.names.length === 1) { st.uses.add(g.names[0]); g.n -= this.take(st, g.names[0], g.n) }
    const loose = g => g.names.length > 1 || !GATHER_FIRST.test(g.names[0])
    for (const g of [...need.filter(loose), ...need.filter(g => !loose(g))]) if (g.n > 0 && !this.solveAny(st, g.names, g.n)) return false
    st.tasks.push({ kind: 'craft', item: rec.out, times, table: rec.table })
    const extra = times * rec.n - n
    if (extra > 0) st.stock.set(rec.out, this.has(st, rec.out) + extra)
    return true
  }

  // item を n 個。anyWood: 木の種類は何でもよい(板材など「どれでもよい」材料のため)
  solve(st, item, n, anyWood) {
    st.uses.add(item)
    n -= this.take(st, item, n)
    if (n <= 0) return true
    if (st.open.has(item)) return false // 材料をたどって自分に戻ってきた
    st.open.add(item)
    const wasAny = st.anyWood
    st.anyWood = anyWood
    try {
      const ready = (st.graph.recipes.get(item) || []).find(r => this.coveredBy(st, r, Math.ceil(n / r.n)))
      if (ready) return this.craft(st, ready, n)
      const v = st.graph.via.get(item)
      if (!v) return false
      if (v.kind === 'craft') return this.craft(st, v.rec, n)
      if (v.kind === 'smelt') {
        if (!this.solveAny(st, v.inputs, n)) return false
        st.tasks.push({ kind: 'smelt', item, inputs: v.inputs, n })
        return true
      }
      if (v.kind === 'fill') {
        if (!this.solve(st, 'bucket', n, true)) return false
        st.tasks.push({ kind: 'fill', item, n })
        return true
      }
      const level = v.src.level || 0
      if (st.pick < level) {
        if (!this.solve(st, PICKS[level], 1, true)) return false
        st.pick = level
      }
      st.tasks.push({ kind: v.kind, item, n, src: v.src, anyWood })
      return true
    } finally {
      st.open.delete(item)
      st.anyWood = wasAny
    }
  }

  // ==========================================================
  // 次の一歩
  // ==========================================================

  // item が amount 個になるまでの次の一歩。
  // 戻り値: { done } / { failed: 理由 } / { label, run }(survival の一歩)/ { blocked }
  step(item, amount) {
    const inv = this.inventory
    if (inv.count(item) >= amount) { this.watch = null; return { done: true } }
    if (!inv.recipes?.length) return { blocked: true } // まだ作り方が届いていない
    const plan = this.plan(item, amount)
    if (!plan) return { failed: '取り方・作り方が分かりません' }
    this.uses = plan.uses
    this.usesUntil = Date.now() + 5000
    if (!plan.tasks.length) return { done: true }

    // 見張り: 使う物が何も増えも減りもしないまま長くたったら、あきらめる
    const sign = [...plan.uses].map(n => inv.count(n)).join()
    if (!this.watch || this.watch.item !== item || this.watch.sign !== sign) this.watch = { item, sign, at: Date.now() }
    else if (!this.survival.smelt && Date.now() - this.watch.at > STUCK_MS) {
      this.watch = null
      return { failed: `${plan.tasks[0].item} が見つかりません` }
    }
    return this.runTask(this.pickTask(plan.tasks)) || { blocked: true }
  }

  // 先頭の仕事。集める仕事が続くときは、目の前にある物から
  pickTask(tasks) {
    const first = tasks[0]
    if (first.kind !== 'gather' || first.src.how) return first
    const pick = this.survival.bestTier('pickaxe')
    const near = tasks.find(t => t.kind === 'gather' && !t.src.how && (t.src.level || 0) <= pick && this.findBlock(t.src))
    return near || first
  }

  runTask(task) {
    const s = this.survival
    switch (task.kind) {
      case 'craft': return this.craftTask(task)
      case 'smelt': return this.smeltTask(task)
      case 'fill': return this.fillTask()
      case 'kill': return this.killTask(task)
      case 'gather': {
        if (task.src.how === 'wood') return s.gatherWoodStep(task.n, task.anyWood ? null : task.src.blocks)
        if (task.src.how === 'stone') return s.gatherStoneStep(task.n)
        return this.gatherTask(task)
      }
    }
    return null
  }

  // 使える作業台。少し離れても覚えておく(近くにないとみなすと、作り直すための木を集めに行って、
  // 近づくとまた元の仕事に戻り、行ったり来たりしていた)
  knownTable() {
    const s = this.survival
    const near = s.findTable()
    if (near) { this.table = { ...near, at: Date.now() }; return near }
    const t = this.table
    if (!t || Date.now() - t.at > 5 * 60000 || distance3(this.bot.pos, t) > 40) return null
    const block = s.world.getBlock(t.x, t.y, t.z)
    if ((block && block.name !== 'crafting_table') || s.skills.isUnreachable(t)) return null
    return t
  }

  craftTask({ item, table }) {
    const s = this.survival
    const inv = this.inventory
    if (s.craftResting()) return null
    if (inv.freeSlots() === 0) return s.makeRoomStep()
    const label = `${item} を作る`
    if (!table) return { label, run: () => s.startCraft(item, false) }
    if (s.findTable() === null) {
      const known = this.knownTable()
      if (known) return { label, run: () => s.skills.walkTo(known, 3) }
      if (inv.count('crafting_table') > 0) return { label: '作業台を置く', run: () => s.placeNear('crafting_table') }
      return { label: 'crafting_table を作る', run: () => s.startCraft('crafting_table', false) }
    }
    return { label, run: () => s.craftAtTable(item) }
  }

  smeltTask({ inputs, n }) {
    const s = this.survival
    // (焼いている間は、survival が焼けるのを見て取り出す。ここでは、そばで待つ)
    if (s.smelt) return { label: 'かまどで焼けるのを待つ', run: () => this.bot.lookAround() }
    const input = inputs.find(name => this.inventory.count(name) > 0)
    if (!input) return null
    const step = s.smeltStep(input, Math.min(n, this.inventory.count(input)))
    return step && !step.blocked ? step : null
  }

  // 掘る物を探す(人が建てた物・保護された所・危ない所は外す)
  findBlock(src) {
    const s = this.survival
    const skills = s.skills
    const found = s.world.findBlocks(this.bot.pos, {
      radius: 24, below: 16, above: 12, limit: 20,
      match: (name, x, y, z) => {
        if (!src.blocks.includes(name)) return false
        const p = { x, y, z }
        if (skills.isUnreachable(p) || !skills.isExposed(p) || skills.isProtected(p) || skills.isDangerousToDig(p)) return false
        if (s.world.placedLogs?.has(`${x},${y},${z}`)) return false
        return !this.bot.team?.claimedByMate(p)
      }
    })
    return found[0] || null
  }

  gatherTask({ item, src }) {
    const s = this.survival
    const skills = s.skills
    const label = `${item} を探して集める`
    const block = this.findBlock(src)
    if (block) {
      // サトウキビ・竹は、根元を残して上から取る(また伸びる)
      if (/^(sugar_cane|reeds|bamboo|cactus)$/.test(block.name)) {
        while (s.world.getBlock(block.x, block.y + 1, block.z)?.name === block.name) block.y++
      }
      return { label, run: () => skills.mine(block) }
    }
    if (src.y !== undefined) return { label, run: () => s.branchMine(src.y) }
    if (s.isUnderground()) return { label: `${item} を探しに地上へ出る`, run: () => skills.surfaceStep() }
    return { label, run: () => skills.exploreStep() }
  }

  killTask({ item, src }) {
    const s = this.survival
    this.hunt = { mobs: src.mobs, until: Date.now() + 3000 }
    if (s.isUnderground()) return { label: `${item} を探しに地上へ出る`, run: () => s.skills.surfaceStep() }
    return { label: `${item} を落とすモブを探す`, run: () => s.skills.exploreStep() }
  }

  // このモブを今狙ってほしいか(bot.js)
  wants(name) {
    return Date.now() < this.hunt.until && this.hunt.mobs.includes(name)
  }

  // この物は今の計画で使うので、捨てない・しまわない
  keeps(name) {
    return Date.now() < this.usesUntil && this.uses.has(name)
  }

  // 空のバケツに水をくむ
  fillTask() {
    const s = this.survival
    const bot = this.bot
    const inv = this.inventory
    const skills = s.skills
    const label = '水をくむ'
    const water = s.world.findBlocks(bot.pos, {
      radius: 24, below: 12, above: 6, limit: 10,
      match: (name, x, y, z) => name === 'water' && !skills.isUnreachable({ x, y, z }) && skills.isAir({ x, y: y + 1, z })
    })[0]
    if (!water) {
      if (s.isUnderground()) return { label: '水を探しに地上へ出る', run: () => skills.surfaceStep() }
      return { label: '水を探す', run: () => skills.exploreStep() }
    }
    return {
      label,
      run: () => {
        const top = { x: water.x + 0.5, y: water.y + 0.8, z: water.z + 0.5 }
        if (distance3(bot.eyePos(), top) > 4) return skills.walkTo(water, 2)
        if (!inv.hold(inv.find('bucket'))) return
        if (!skills.aimAt(top)) return
        if (bot.ticks - (this.fillTick || -100) < 10) return
        this.fillTick = bot.ticks
        this.scoop(water)
      }
    }
  }

  // 水をすくう(版によって受け付ける送り方が違うので、かわるがわる送る)
  scoop(water) {
    this.scoops = (this.scoops || 0) + 1
    if (this.scoops % 2) this.survival.skills.clickBlock(water, 1)
    else this.inventory.useHeldItem(this.bot.eyePos())
  }

  // ==========================================================
  // 自分で決める目標
  // ==========================================================

  // 鉄の装備がそろったあとに、自分からそろえる物。1つずつ順番に
  autoStep() {
    if (this.bot.dimension) return null
    const inv = this.inventory
    if (!inv.recipes?.length || inv.freeSlots() < 3) return null
    const iron = this.survival.bestTier('pickaxe') >= TIER_LEVEL.iron
    if (!iron) return null
    const goals = [
      ['water_bucket', 1], // 高い所から落ちたときに使う
      ['bow', 1],
      ['arrow', 32],
      ['flint_and_steel', 1] // ネザーへ行くため
    ]
    for (const [item, amount] of goals) {
      if (inv.count(item) >= amount && this.autoGoal === item) { this.autoGoal = null; console.log(`🎯 そろった: ${item} x${inv.count(item)}`) }
      if (inv.count(item) >= amount || (this.autoRest.get(item) || 0) > Date.now()) continue
      const step = this.step(item, amount)
      if (step.done) continue
      if (step.failed) {
        console.log(`🎯 ${item}: ${step.failed}。しばらく後回し`)
        this.autoRest.set(item, Date.now() + AUTO_REST_MS)
        continue
      }
      if (step.blocked) continue
      if (this.autoGoal !== item) { this.autoGoal = item; console.log(`🎯 次の目標: ${item} x${amount}`) }
      return step
    }
    return null
  }
}

module.exports = { Getter, GATHER, KILL, SMELT, JA, isLogName }
