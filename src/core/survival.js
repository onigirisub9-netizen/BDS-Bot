// ============================================================
// サバイバル(何をするか決める)
//
// 誰にも指示されなくても、自分で生活して強くなっていく。
//  - 夜: ベッドがあれば寝る。なければ地面に穴を掘ってこもる
//  - 道具: 木 → 石 → 鉄 → (ダイヤが見つかれば)ダイヤ
//  - 防具: 鉄の防具一式
//  - 食べ物: 動物を狩って、かまどで焼く
//  - 鉱石: 見える鉱石は掘る。なければ鉄の高さまで降りて横穴を掘る
//  - 拠点: ベッドを置いた所を家にして、チェストに余った物をしまう
//
// 戦闘・食事・アイテム拾いは bot.js が先に処理するので、
// ここに来るのは「安全で手が空いているとき」だけ。
// 判断は毎tickやり直す(状態はなるべくワールドと持ち物から読む)。
// ============================================================

const { Skills, tierLevel, TIER_LEVEL, toolInfo, distance3, horizontalDistance } = require('./skills')
const { FOODS } = require('./inventory')
const { HouseBuilder, isWallBlock } = require('./build')
const { Work } = require('./work')
const { Blueprints } = require('./blueprint')
const { Getter } = require('./getter')
const fs = require('fs')
const path = require('path')

// ---- アイテムの分類 ----
const isLog = name => /_(log|stem)$/.test(name) && !name.startsWith('stripped_')
const isPlanks = name => name.endsWith('_planks')
const isStone = name => ['cobblestone', 'cobbled_deepslate', 'blackstone'].includes(name)
const isWool = name => name.endsWith('_wool')
const isFuel = name => name === 'coal' || name === 'charcoal'
const isBed = name => name === 'bed' || name.endsWith('_bed')
// 1人では倒せない敵(近くにいたら戦わずに逃げる・もぐる)
const TOO_STRONG = new Set(['ravager', 'evocation_illager', 'evoker', 'vex', 'witch', 'ghast', 'shulker', 'warden', 'wither', 'elder_guardian'])

const STONE_BLOCKS = new Set(['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate'])

// 焼く前 -> 焼いた後
const RAW_FOODS = {
  beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken', mutton: 'cooked_mutton',
  rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon', potato: 'baked_potato'
}

// 鉱石 -> { 必要なツルハシの強さ, 探す高さ }
const ORES = {
  coal_ore: { level: 1, y: 48 },
  deepslate_coal_ore: { level: 1, y: 48 },
  iron_ore: { level: 2, y: 16 },
  deepslate_iron_ore: { level: 2, y: 16 },
  gold_ore: { level: 3, y: -16 },
  deepslate_gold_ore: { level: 3, y: -16 },
  diamond_ore: { level: 3, y: -54 },
  deepslate_diamond_ore: { level: 3, y: -54 },
  lapis_ore: { level: 2, y: 0 },
  deepslate_lapis_ore: { level: 2, y: 0 }
}
// ついでに掘る価値がある鉱石
const VALUABLE_ORES = new Set(Object.keys(ORES))

// レシピの材料(作業台が必要なものは table: true)
const RECIPES = {
  wooden_pickaxe: { planks: 3, stick: 2, table: true },
  stone_pickaxe: { stone: 3, stick: 2, table: true },
  stone_sword: { stone: 2, stick: 1, table: true },
  stone_axe: { stone: 3, stick: 2, table: true },
  iron_pickaxe: { iron: 3, stick: 2, table: true },
  iron_sword: { iron: 2, stick: 1, table: true },
  iron_axe: { iron: 3, stick: 2, table: true },
  iron_helmet: { iron: 5, table: true },
  iron_chestplate: { iron: 8, table: true },
  iron_leggings: { iron: 7, table: true },
  iron_boots: { iron: 4, table: true },
  diamond_pickaxe: { diamond: 3, stick: 2, table: true },
  diamond_sword: { diamond: 2, stick: 1, table: true },
  diamond_helmet: { diamond: 5, table: true },
  diamond_chestplate: { diamond: 8, table: true },
  diamond_leggings: { diamond: 7, table: true },
  diamond_boots: { diamond: 4, table: true },
  enchanting_table: { diamond: 2, table: true, extra: { book: 1, obsidian: 4 } },
  grindstone: { planks: 2, stick: 2, table: true },
  bow: { stick: 3, table: true },
  fishing_rod: { stick: 3, table: true },
  stone_hoe: { stone: 2, stick: 2, table: true },
  arrow: { stick: 1, table: true },
  bookshelf: { planks: 6, table: true },
  book: {},
  paper: { table: true },
  furnace: { stone: 8, table: true },
  chest: { planks: 8, table: true },
  bed: { wool: 3, planks: 3, table: true },
  torch: { coal: 1, stick: 1 },
  crafting_table: { planks: 4 },
  door: { planks: 6, table: true, match: name => /door$/.test(name) && !/trap|iron|copper/.test(name) }
}

// 持っておく量(これを超えた分はチェストにしまう)
const KEEP = {
  cobblestone: 128, cobbled_deepslate: 32, dirt: 32, stick: 16, coal: 32, charcoal: 32, torch: 64,
  raw_iron: 64, iron_ingot: 64, diamond: 64, crafting_table: 1, furnace: 1, chest: 1, bed: 1,
  wooden_door: 1, white_wool: 3, obsidian: 64, end_crystal: 64, lapis_lazuli: 64, enchanting_table: 1, book: 64,
  bookshelf: 16, paper: 64, leather: 64, sugar_cane: 64, grindstone: 1,
  wheat: 32, wheat_seeds: 32, carrot: 32, potato: 32, beetroot_seeds: 32, oak_sapling: 8, birch_sapling: 8, spruce_sapling: 8, jungle_sapling: 8,
  respawn_anchor: 16, glowstone: 64, ender_pearl: 16, lava_bucket: 4, water_bucket: 4, bucket: 4
}
// 持ち物がいっぱいのとき、余りを捨ててもいい安い物
const CHEAP = /^(cobblestone|cobbled_deepslate|dirt|gravel|sand|granite|diorite|andesite|tuff|.*tuff.*|deepslate|calcite|netherrack|stone|flint|string|spider_eye|bone)$/

// 捨ててもいい物
// (花は染料にするので捨てない)
const JUNK = /^(leaf_litter|rotten_flesh|poisonous_potato|dead_bush|short_grass|tall_grass|fern|pink_petals|wildflowers|bush|firefly_bush)$/

// 夜(ベッドで寝られる時間)
const NIGHT_START = 12542
const NIGHT_END = 23459
const blockKeyOf = p => `${p.x},${p.y},${p.z}`
const DUSK_START = 11800 // 夕方(このころから隠れる準備をする)

const FOOD_TARGET = 6 // 食べ物がこれより少なければ狩りに行く

class Survival {
  constructor(bot) {
    this.bot = bot
    this.skills = new Skills(bot)
    this.builder = new HouseBuilder(this)
    this.work = new Work(this) // 役割ごとの仕事(採掘・木こり・整地・探索)
    this.blueprints = new Blueprints(this) // 設計図どおりに建てる(!建てて)
    this.getter = new Getter(this) // 材料をたどって物を手に入れる(!get・自分で決める目標)
    this.enabled = true
    this.home = null // { x, y, z } ベッドの位置
    this.request = null // チャットで頼まれた仕事 { kind, amount, label }
    this.treeCache = new Map() // "x,z" -> { tree, until } (自然の木か)
    this.badTrees = new Map() // "x,z" -> この時刻まで狙わない(たどり着けない木)
    this.lastDropped = new Map() // アイテム名 -> 最後に捨てた時刻
    this.badChests = new Map() // "x,y,z" -> この時刻まで使わない(開けなかったチェスト)
    this.chestMemory = new Map() // "x,y,z" -> { category, full } (家のチェストの中身の種類)
    this.needChest = false // しまう種類のチェストが足りない
    this.looted = new Set() // 中身をもらったチェスト "x,y,z"
    this.lootEnabled = true // !チェスト漁り off で止める
    this.torchWaitUntil = 0 // たいまつを置けなかったら少し待つ
    this.enchantWaitUntil = 0 // エンチャントに失敗したら少し待つ
    // 返す物: RETURN_TO='{"chest":{"x":..,"y":..,"z":..},"items":{"oak_planks":128}}'
    this.returnTask = process.env.RETURN_TO ? JSON.parse(process.env.RETURN_TO) : null
    this.reset()
    this.load()
  }

  // クリエイティブのとき: 頼まれた仕事だけ。家を建てるなら、材料をクリエイティブの持ち物から出す
  creativeDecide() {
    const ordered = this.blueprints.step() || this.work.orderedStep()
    if (ordered) return ordered
    if (this.request) {
      const step = this.requestStep()
      if (step) return step
    }
    if (this.builder.siteCenter && !this.builder.done) {
      // (壁・床 = 丸石、屋根 = 板材、ドア = 木のドア)
      const supply = this.creativeSupplyStep(['cobblestone', 'oak_planks', 'wooden_door'])
      if (supply) return supply
      const step = this.builder.step()
      if (step) return step
    }
    return null
  }

  // 足りない物をクリエイティブの持ち物から1スタック出す(names: ほしいアイテム名。持っていない最初の1つ)
  creativeSupplyStep(names) {
    const inv = this.inventory
    const want = names.find(n => inv.count(x => x === n) === 0)
    if (!want) return null
    const entry = (this.bot.creativeItems || []).find(e => inv.name(e.item) === want)
    if (!entry) return null
    let slot = inv.slots.findIndex(item => !item.network_id)
    if (slot < 0) slot = 8 // (いっぱいなら、ホットバーの最後の物と入れかえる)
    return { label: `クリエイティブから ${want} を出す`, run: () => this.skills.runJob(Promise.resolve(inv.takeCreative(entry, slot))) }
  }

  // 家の場所などは再起動しても覚えておく(state-名前.json)。
  // フレンド・LAN のワールドは、ワールドごとに分ける(state-名前@ワールドのID.json)。
  // (前は全部同じファイルで、フレンドのワールドで置いたベッドを、ほかのサーバーでも家だと思っていた)
  stateFile() {
    return require('../paths').root(this.worldKey ? `state-${this.bot.username}@${this.worldKey}.json` : `state-${this.bot.username}.json`)
  }

  // 入ったワールドが分かったら、そのワールドの覚えていることに切り替える(key が空なら今までのファイル)
  useWorld(key) {
    key = String(key || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
    if (key === (this.worldKey || '')) return
    this.worldKey = key
    this.home = null
    this.builder.house = null
    this.builder.done = false
    this.work.quarry = null
    this.discoveries = []
    this.deaths = []
    this.spawnBed = null
    this.load()
  }

  load() {
    try {
      const state = JSON.parse(fs.readFileSync(this.stateFile(), 'utf8'))
      this.home = state.home || null
      this.builder.house = state.house || null
      this.builder.done = !!state.houseDone
      this.work.quarry = state.quarry || null
      this.discoveries = state.discoveries || []
      this.deaths = state.deaths || []
      this.spawnBed = state.spawnBed || null
      if (this.home) console.log(`🏠 家を覚えている: ${this.home.x}, ${this.home.y}, ${this.home.z}`)
    } catch (_) {}
  }

  save() {
    const state = { home: this.home, house: this.builder.house, houseDone: this.builder.done, quarry: this.work.quarry || null, discoveries: this.discoveries || [], deaths: this.deaths || [], spawnBed: this.spawnBed || null }
    try {
      fs.writeFileSync(this.stateFile(), JSON.stringify(state, null, 2))
    } catch (err) {
      console.log('⚠️ 保存できない:', err.message)
    }
  }

  reset() {
    this.skills.reset()
    this.task = null
    this.smelt = null
    this.shelter = null
    this.branch = null
    this.gather = null
    this.bedBlockedUntil = 0
    this.oreScan = { tick: 0, ores: [] }
    this.wantFood = false
    this.wantWool = false
  }

  get world() {
    return this.bot.world
  }

  get inventory() {
    return this.bot.inventory
  }

  // 死んだら持ち物がなくなるので、やりかけの作業は全部やめる
  onDeath() {
    this.bot.chatter.event('died')
    // 落とした物は5分で消えるので、それまでに拾いに戻る
    // (死んだ時には持ち物がもう空で届くことがあるので、持ち物に関係なく記録する)
    this.deathSpot = { x: this.bot.pos.x, y: this.bot.pos.y, z: this.bot.pos.z, time: Date.now() }
    console.log(`🪦 死んだ場所: ${Math.floor(this.bot.pos.x)}, ${Math.floor(this.bot.pos.y)}, ${Math.floor(this.bot.pos.z)}(落とした物を拾いに行く)`)
    this.skills.dig = null
    this.skills.goal = null
    this.task = null
    this.smelt = null
    this.shelter = null
    this.branch = null
    this.gather = null
  }

  busy() {
    return this.skills.busy()
  }

  status() {
    if (!this.enabled) return 'サバイバル停止中'
    return this.task || '待機'
  }

  // ==========================================================
  // 毎tick: 何かしたら true
  // ==========================================================

  tick() {
    const bot = this.bot
    const skills = this.skills
    skills.beginTick()

    // サバイバルしない bot(SURVIVAL=0・PvP の最中)も、チャットで頼まれた仕事(!作って・!集めて など)はする
    // (前は「作業台 を作ります」と答えたまま、何もしなかった)
    if (!this.enabled) {
      if (!this.request && !skills.job && !skills.dig) return false
      if (skills.job) { bot.lookAround(); return true }
      if (skills.continueDig()) return true
      const step = this.request && this.requestStep()
      if (!step) return false
      step.run()
      return true
    }
    // クリエイティブでは、お腹も減らず、モンスターにも狙われない。道具作り・食べ物探し・寝る・隠れる・物を捨てるは
    // 要らない(フレンドのクリエイティブのワールドで、ベッドを置いたり丸石を捨てたりして散らかしていた)。
    // 頼まれた仕事(設計図・家・整地・クォーリーなど)だけする。材料はクリエイティブの持ち物から出す
    if (bot.isCreative?.()) {
      if (skills.job) { bot.lookAround(); return true }
      if (skills.continueDig()) return true
      const step = this.creativeDecide()
      if (!step) return false
      step.run()
      return true
    }

    this.updateWants()
    this.discover()

    // 時間のかかる処理の完了待ち
    if (skills.job) {
      bot.lookAround()
      return true
    }
    if (skills.continueDig()) return true

    const step = this.decide()
    if (!step) return false

    // 見張り: 同じ作業のまま20秒ほとんど動けていなければ、狙っている場所をしばらく諦める
    // (置けない・届かない・開けないなど、理由が何であっても止まり続けない)
    this.runStep(step)
    return true
  }

  // 頼まれた仕事(!get)だけを進める。ほかの生活(家づくり・整地・チェスト漁りなど)はしない
  requestTick() {
    const skills = this.skills
    skills.beginTick()
    this.updateWants()
    if (skills.job) { this.bot.lookAround(); return }
    if (skills.continueDig()) return
    const step = (this.smelt && this.smeltWaitStep()) || (this.request && this.requestStep())
    if (step) this.runStep(step)
    else this.bot.lookAround()
  }

  // 決めた一歩を実行する
  runStep(step) {
    const skills = this.skills
    const watch = this.watch
    // (動いた・ブロックを壊せた・置けた・目的地に近づけた = 進んでいる)
    if (!watch || watch.label !== step.label || distance3(watch.pos, this.bot.pos) > 1.5 || (skills.lastProgress || 0) > watch.since) {
      this.watch = { label: step.label, pos: { ...this.bot.pos }, since: this.bot.ticks }
    } else if (this.bot.ticks - watch.since > 400 && !/寝|夜を越す|こもる|仲間のそば|待つ|焼け|拾う/.test(step.label)) {
      const t = skills.lastTarget
      console.log(`⏱️ 「${step.label}」が進まないので、${t ? `${t.x},${t.y},${t.z} を` : ''}しばらく後回し`)
      if (t) skills.markUnreachable(t, 60000)
      skills.goal = null
      skills.dig = null
      this.watch = null
    }

    if (this.task !== step.label) {
      console.log('🧭 ' + step.label)
      this.bot.chatLog?.(step.label)
      this.task = step.label
    }

    step.run()
  }

  // 狩りに行くか(bot.js の戦闘がこれを見て動物を狙う)
  updateWants() {
    const bot = this.bot
    const food = this.foodCount()
    const comfortable = this.bestTier('pickaxe') >= TIER_LEVEL.stone && this.bestTier('sword') >= TIER_LEVEL.stone

    this.wantFood =
      (food === 0 && bot.hunger <= 17) ||
      (food < FOOD_TARGET && bot.hunger <= 12) ||
      (food < FOOD_TARGET && comfortable) ||
      this.request?.kind === 'food'

    // 食べ物が無いまま狩りに行くときは、仲間にも伝える
    if (this.wantFood && food < 2) bot.team?.noteWant('food', FOOD_TARGET)

    this.wantWool = comfortable && this.needsBed() && this.maxWool() < 3
    // 本棚(本)を作るのに革がいる
    this.wantLeather = comfortable && this.bookshelvesNeeded() > 0 && this.inventory.count('leather') < 5
  }

  // ==========================================================
  // 次にやることを決める
  // ==========================================================

  decide() {
    const inv = this.inventory

    // ---- 人のチェストから取ってしまった物を返す(RETURN_TO で指定) ----
    const giveBack = this.returnStep()
    if (giveBack) return giveBack

    // ---- 死んだ場所に落とした物を拾いに行く ----
    const recover = this.recoverStep()
    if (recover) return recover

    // ---- 近くの溶岩を埋める(溶岩で死なないように) ----
    const lava = this.lavaStep()
    if (lava) return lava

    // ---- ワンブロック(!ワンブロック): 頼まれたら夜でも続ける(足場が少なく、穴を掘って隠れられない) ----
    // (瀕死のときの避難は bot.js で先に行う)
    if (this.work.oneblock) {
      const step = this.work.oneblockStep()
      if (step) return step
    }

    // ---- 手持ちの素材だけで、その場ですぐ作れる鉄・ダイヤの装備(夜でも先に作って着る) ----
    const quickGear = this.readyGearStep({ quickOnly: true })
    if (quickGear) return quickGear

    // ---- 夜 ----
    const night = this.nightStep()
    if (night) return night

    // ---- 死んでも家の近くで生き返れるように、ベッドで復活地点を決める ----
    const spawn = this.spawnStep()
    if (spawn) return spawn

    // ---- かまどの焼き上がり ----
    if (this.smelt) {
      const step = this.smeltWaitStep()
      if (step) return step
    }

    // ---- 手が届く所の鉱石はついでに掘る ----
    const ore = this.nearbyOre()
    if (ore) {
      if (/diamond/.test(ore.name)) this.bot.chatter.event('diamond')
      return { label: `${ore.name} を掘る`, run: () => this.skills.mine(ore) }
    }

    // ---- 持ち物の整理 ----
    // 持ち物がいっぱいのとき、または家の近くで要らない物が4種類以上たまったら、チェストにしまう
    if (inv.freeSlots() < 5 || (this.home && distance3(this.home, this.bot.pos) < 24 && this.surplusSlots().length >= 4)) {
      // (捨てるのは、本当にいっぱいのときだけ)
      const step = this.storeStep() || (inv.freeSlots() < 5 ? this.dropJunkStep() || this.dropCheapStep() : null)
      if (step) return step
    }

    // ---- 暗い所にたいまつ ----
    const torch = this.torchStep()
    if (torch) return torch

    // ---- スポナーを壊す ----
    const spawner = this.spawnerStep()
    if (spawner) return spawner

    // ---- 見つけたチェストを開けて中身をもらう ----
    const loot = this.lootStep()
    if (loot) return loot

    // ---- 頼まれた仕事(!クォーリー !釣り)は、いつもの仕事より先に ----
    const ordered = this.blueprints.step() || this.work.orderedStep()
    if (ordered) return ordered

    // ---- チャットで頼まれた仕事 ----
    if (this.request) {
      const step = this.requestStep()
      if (step) return step
    }

    // ---- 最初の道具(順番が大事) ----
    const pickaxe = this.bestTier('pickaxe')
    const sword = this.bestTier('sword')

    const basics = []
    if (pickaxe < 1) basics.push('wooden_pickaxe')
    if (pickaxe < TIER_LEVEL.stone) basics.push('stone_pickaxe')
    if (sword < TIER_LEVEL.stone) basics.push('stone_sword')

    for (const goal of basics) {
      const step = this.craftStep(goal)
      if (step && !step.blocked) return step
    }

    // ---- たいまつ(石炭があれば作っておく) ----
    if (inv.count('torch') < 8 && inv.count(isFuel) >= 2 && pickaxe >= TIER_LEVEL.stone) {
      const step = this.craftStep('torch')
      if (step && !step.blocked) return step
    }

    // ---- 食べ物 ----
    const cook = this.cookStep()
    if (cook) return cook
    if (this.wantFood && !this.bot.target) {
      // 動物は地上にいるので、地下にいたら先に地上へ出る(地下を掘り進んで探し続けていた)
      // (一度地上へ出始めたら、頭の上に空が見えるまで続ける。y=55 あたりで地下・地上の判定が入れ替わり、行ったり来たりしていた)
      if (this.foodSurfacing ? this.coveredAbove() : this.isUnderground()) {
        this.foodSurfacing = true
        return { label: '食べ物を探しに地上へ出る', run: () => this.skills.surfaceStep() }
      }
      this.foodSurfacing = false
      return { label: '食べ物を探す', run: () => this.skills.exploreStep() }
    }

    // ---- エンチャント(台・ラピス・経験値があればすぐ終わるので、家づくりより先) ----
    const enchant = this.enchantStep()
    if (enchant) return enchant

    // ---- 砥石で呪いや要らないエンチャントを落とす ----
    const grind = this.grindStep()
    if (grind) return grind

    // ---- エンチャント台のまわりに本棚(強いエンチャントが出る) ----
    const shelves = this.bookshelfStep()
    if (shelves && !shelves.blocked) return shelves

    // ---- 渡された(拾った)素材で今すぐ作れる鉄・ダイヤの装備は、家づくりより先に作る ----
    const ready = this.readyGearStep()
    if (ready) return ready

    // ---- 家を建てる ----
    const house = this.houseStep()
    if (house) return house

    // ---- 寝床(ベッド) ----
    if (this.needsBed()) {
      const step = this.craftStep('bed')
      if (step && !step.blocked) return step
    }

    // ---- 鉄・ダイヤの装備 ----
    const later = []
    if (pickaxe < TIER_LEVEL.iron) later.push('iron_pickaxe')
    if (sword < TIER_LEVEL.iron) later.push('iron_sword')
    for (const piece of ['chestplate', 'leggings', 'helmet', 'boots']) {
      if (this.armorTier(piece) < 4) later.push('iron_' + piece)
    }
    if (this.bestTier('axe') < TIER_LEVEL.stone) later.push('stone_axe')
    if (inv.count('diamond') >= 3 && pickaxe < TIER_LEVEL.diamond) later.push('diamond_pickaxe')
    if (inv.count('diamond') >= 2 && sword < TIER_LEVEL.diamond) later.push('diamond_sword')

    for (const goal of later) {
      const step = this.craftStep(goal)
      if (step && !step.blocked) return step
    }

    // ---- 自分で決める目標(水バケツ・弓矢・火打石と打ち金) ----
    const goal = this.getter.autoStep()
    if (goal) return goal

    // ---- 家にチェスト ----
    // (家が遠くて読み込まれていないときは、チェストがあるか分からないので何もしない)
    if (this.home && this.world.isLoaded(this.home.x, this.home.z) && (this.needChest || !this.findBlockNear(this.home, 'chest', 8, { anyway: true }))) {
      if (inv.count('chest') > 0) {
        // 遠くにいるときは、その場に置かずに家まで帰る
        if (distance3(this.home, this.bot.pos) > 5) return { label: 'チェストを置きに家へ帰る', run: () => this.skills.walkTo(this.home, 3) }
        return { label: '家にチェストを置く', run: () => this.placeNear('chest') }
      }
      const step = this.craftStep('chest')
      if (step && !step.blocked) return step
    }

    // ---- 家の内装 ----
    const interior = this.interiorStep()
    if (interior) return interior

    // ---- 蓄え(オーバーワールドだけ。ネザーで石やダイヤを探して掘り下がると溶岩で危ない) ----
    const overworld = !this.bot.dimension
    if (overworld && inv.count(isLog) + inv.count(isPlanks) / 4 < 12 && inv.freeSlots() > 4) {
      return this.gatherWoodStep(16)
    }
    if (overworld && inv.count(isFuel) < 16 && inv.freeSlots() > 4) {
      const step = this.mineOreStep(['coal_ore', 'deepslate_coal_ore'], 16, '石炭', { visibleOnly: true })
      if (step) return step
    }
    if (overworld && inv.count(isStone) < 48 && inv.freeSlots() > 4) {
      return this.gatherStoneStep(64)
    }

    // ---- もっと強く: ダイヤの防具(鉄の防具がそろってから) ----
    // 掘りに行く前に、暗い所用のたいまつの材料(石炭)を用意する
    const pieces = ['chestplate', 'leggings', 'helmet', 'boots']
    if (overworld && pieces.every(piece => this.armorTier(piece) >= 4) && inv.freeSlots() > 4) {
      if (inv.count('torch') < 8 && inv.count(isFuel) < 2) {
        const step = this.mineOreStep(['coal_ore', 'deepslate_coal_ore'], 8, '石炭')
        if (step) return step
      }
      for (const piece of pieces) {
        if (this.armorTier(piece) >= 5) continue
        const step = this.craftStep('diamond_' + piece)
        if (step && !step.blocked) return step
      }
    }

    // ---- 仕事(役割ごと): 採掘・木こり・整地・探索など ----
    const work = this.work.step()
    if (work) return work

    // ---- やることがない: 仲間のそばにいる / 家に帰る ----
    const friend = this.bot.nearestFriend(64)
    if (friend) {
      return {
        label: '仲間のそばにいる',
        run: () => {
          if (distance3(friend.pos, this.bot.pos) > 6) this.bot.navigate(friend.pos, { sprint: distance3(friend.pos, this.bot.pos) > 16, range: 3 })
          else this.bot.lookAt(friend, 0.9)
        }
      }
    }
    if (this.home && distance3(this.home, this.bot.pos) > 16) {
      if (!this.bot.dimension) return { label: '家に帰る', run: () => this.skills.walkTo(this.home, 3) }
    }

    return null
  }

  recoverStep() {
    const spot = this.deathSpot
    if (!spot) return null

    const age = Date.now() - spot.time
    const distance = distance3(spot, this.bot.pos)
    const lava = /lava/.test(this.world.getBlock(spot.x, spot.y, spot.z)?.name || '')
    if (age > 4.5 * 60000 || distance > 400 || lava) {
      this.deathSpot = null
      return null
    }

    // 着いたら少し待つ(近くのアイテムは bot.js が拾う)
    if (distance < 3) {
      spot.arrived = spot.arrived || Date.now()
      if (Date.now() - spot.arrived > 4000) {
        console.log('🎒 落とした物を回収した')
        this.deathSpot = null
        return null
      }
      return { label: '落とした物を拾う', run: () => this.bot.lookAround() }
    }

    // 夜・体力が少ないときは、近くて体力が十分なときだけ拾いに行く(拾いに行って、また死ぬのを防ぐ)
    if ((this.isNight() || this.bot.health < 14) && (distance > 32 || this.bot.health < 14)) return null

    return {
      label: '落とした物を拾いに行く',
      run: () => this.skills.walkTo({ x: Math.floor(spot.x), y: Math.floor(spot.y), z: Math.floor(spot.z) }, 2)
    }
  }

  // 家づくり: 材料を集めて、場所を片付けて、建てる
  houseStep() {
    const builder = this.builder
    if (this.bot.dimension && this.bot.dimension !== 0) return null // 家はオーバーワールドだけ

    // 家から遠く離れた(テレポートされた等): 今いる場所の近くに新しく家を建てる
    if (this.home && distance3(this.home, this.bot.pos) > 256) {
      console.log(`🏠 家(${this.home.x}, ${this.home.z})から遠いので、この近くに新しく家を建てる`)
      this.home = null
      builder.house = null
      builder.done = false
      builder.siteSearchedAt = 0
      this.save()
    }

    // 建てたはずの家が壊れていたら、建て直す
    if (builder.done && builder.house && this.world.isLoaded(builder.house.x, builder.house.z) &&
        distance3(builder.center(), this.bot.pos) < 32) {
      const { wall, roof } = builder.remaining()
      if (wall + roof > 8) {
        console.log(`🏚️ 家が壊れている(壁 ${wall}・屋根 ${roof} 足りない)ので建て直す`)
        builder.done = false
        this.save()
      }
    }

    if (builder.done) return null

    // 家を建てるのは建築係だけ(みんなが自分の家を建てると、お互いの家を壊し合う)
    if (this.work.role !== 'builder' && !builder.siteCenter) return null

    // 新しく建てる場所は地上で選ぶ(地下の洞窟に家を建てない)
    if (!builder.house && this.isUnderground()) return null

    const inv = this.inventory
    const need = builder.materialsNeeded()
    const walls = inv.count(isWallBlock)
    const planks = inv.count(isPlanks)
    const logs = inv.count(isLog)

    // 材料が足りなければ集める
    if (walls < need.wall) return this.gatherStoneStep(need.wall + 8)
    if (planks < need.roof) {
      if (logs > 0) return this.craftResting() ? null : { label: '屋根の板材を作る', run: () => this.startCraft(isPlanks, false) }
      return this.gatherWoodStep()
    }

    return builder.step()
  }

  // ==========================================================
  // 資源を手に入れる
  // ==========================================================

  // 道具などを1つ作るまでの次の一歩
  // 足りない物は順番に集める。今は作れないときは { blocked: true }
  craftStep(item) {
    const inv = this.inventory
    const need = RECIPES[item]
    if (!need || this.craftResting()) return { blocked: true }
    const label = `${item} を作る`
    const match = need.match || item

    const sticks = inv.count('stick')
    const stickShort = Math.max(0, (need.stick || 0) - sticks)
    const tableNear = !need.table || this.findTable() !== null
    const tableItem = inv.count('crafting_table') > 0

    const planksNeeded =
      (need.planks || 0) +
      Math.ceil(stickShort / 4) * 2 +
      (!tableNear && !tableItem ? 4 : 0)

    // 材料を順番に
    let step = this.obtain('planks', planksNeeded)
    if (step) return step

    for (const resource of ['stone', 'iron', 'diamond', 'wool', 'coal']) {
      if (!need[resource]) continue
      step = this.obtain(resource, need[resource])
      if (step) return step
    }

    if (stickShort > 0) return { label, run: () => this.startCraft('stick', false) }

    if (need.table && !tableNear) {
      if (!tableItem) return { label, run: () => this.startCraft('crafting_table', false) }
      return { label: '作業台を置く', run: () => this.placeNear('crafting_table') }
    }

    if (!need.table) return { label, run: () => this.startCraft(match, false) }

    return { label, run: () => this.craftAtTable(match) }
  }

  // 資源を amount 個そろえる一歩。そろっていれば null
  obtain(resource, amount) {
    const step = this.obtainStep(resource, amount)
    // まだ足りない物は仲間にも伝える(しばらく足りないままなら、余っている仲間が届けてくれる)
    if (step) this.bot.team?.noteWant(resource, amount)
    return step
  }

  obtainStep(resource, amount) {
    const inv = this.inventory
    if (amount <= 0) return null

    switch (resource) {
      case 'planks': {
        const planks = inv.count(isPlanks)
        if (planks >= amount) return null
        if (inv.count(isLog) > 0 && !this.craftResting()) return { label: '板材を作る', run: () => this.startCraft(isPlanks, false) }
        return this.gatherWoodStep(Math.ceil((amount - planks) / 4) + 1)
      }

      case 'stone': {
        if (inv.count(isStone) >= amount) return null
        if (this.bestTier('pickaxe') < 1) return this.craftStep('wooden_pickaxe')
        return this.gatherStoneStep(amount + 2)
      }

      case 'iron': {
        const ingots = inv.count('iron_ingot')
        if (ingots >= amount) return null
        const raw = inv.count('raw_iron')
        if (this.smelt && this.smelt.input === 'raw_iron') return this.smeltWaitStep() || { blocked: true }
        if (raw > 0 && raw >= amount - ingots) return this.smeltStep('raw_iron', raw)
        if (this.bestTier('pickaxe') < TIER_LEVEL.stone) return this.craftStep('stone_pickaxe')
        return this.mineOreStep(['iron_ore', 'deepslate_iron_ore'], amount - ingots - raw, '鉄') || { blocked: true }
      }

      case 'coal': {
        if (inv.count(isFuel) >= amount) return null
        return this.mineOreStep(['coal_ore', 'deepslate_coal_ore'], amount, '石炭') || { blocked: true }
      }

      case 'diamond': {
        if (inv.count('diamond') >= amount) return null
        // 鉄のツルハシ以上があれば、ダイヤの高さまで掘りに行く
        if (this.bestTier('pickaxe') < TIER_LEVEL.iron) return { blocked: true }
        return this.mineOreStep(['diamond_ore', 'deepslate_diamond_ore'], amount - inv.count('diamond'), 'ダイヤ') || { blocked: true }
      }

      case 'wool': {
        if (this.maxWool() >= amount) return null
        // 羊は bot.js の戦闘が狙う(wantWool)。見つからなければ探す
        // (探すのは10分のうち1分まで。羊がいない所でずっと歩き回らない)
        if (!this.wantWool || this.bot.target) return { blocked: true }
        const now = Date.now()
        if (!this.sheepSearch || now - this.sheepSearch.start > 10 * 60000) this.sheepSearch = { start: now }
        if (now - this.sheepSearch.start > 60000) return { blocked: true }
        return { label: '羊を探す', run: () => this.skills.exploreStep() }
      }
    }

    return { blocked: true }
  }

  // only: 切ってよい丸太の名前(省くと何の木でもよい)
  gatherWoodStep(_amount, only = null) {
    return {
      label: '木を集める',
      run: () => {
        const skills = this.skills
        const logs = this.world.findBlocks(this.bot.pos, {
          radius: 24, below: 6, above: 12, limit: 30,
          match: (name, x, y, z) => isLog(name) && (!only || only.includes(name)) && !skills.isUnreachable({ x, y, z }) && (this.badTrees.get(`${x},${z}`) || 0) < Date.now() && !this.bot.team?.claimedByMate({ x, y, z }) && this.isTreeLog({ x, y, z })
        })

        // 地下(洞窟の奥など)では、横に探しても木はないので、階段を掘って地上へ出る
        if (logs.length === 0) return this.isUnderground() ? skills.surfaceStep() : skills.exploreStep()
        skills.surface = null

        const reachable = logs.find(b => skills.canReach(b))
        if (reachable) return skills.startDig(reachable)

        // 手が届く距離だけど葉などに隠れている: 間の葉を掘ってから丸太を切る
        const hidden = logs.find(b => skills.blockerTo(b) && this.skills.isNatural(skills.blockerTo(b)))
        if (hidden) return skills.mine(hidden)

        // 地面から届く高さの丸太を優先
        const low = logs.find(b => b.y <= this.bot.pos.y + 4) || logs[0]
        // たどり着けない木は、木ごとしばらく諦める(同じ木の別の丸太を次々に狙わない)
        if (skills.walkTo(low, 2.5) === false) this.badTrees.set(`${low.x},${low.z}`, Date.now() + 120000)
      }
    }
  }

  // 自然の木の丸太か(建物の柱・人が置いた丸太は切らない)
  // 根元(丸太の一番下)が土で、幹のてっぺんの丸太に葉がくっついている。人が置いた丸太が混ざっていない
  isTreeLog(p) {
    const name = (x, y, z) => this.world.getBlock(x, y, z)?.name || ''
    const cacheKey = `${p.x},${p.z}`
    const cached = this.treeCache.get(cacheKey)
    if (cached && cached.until > Date.now()) return cached.tree

    let bottom = p.y
    while (bottom > p.y - 12 && isLog(name(p.x, bottom - 1, p.z))) bottom--
    let top = p.y
    while (top < p.y + 30 && isLog(name(p.x, top + 1, p.z))) top++

    const ground = name(p.x, bottom - 1, p.z)
    // 空気 = 根元を切った木の残り
    let tree = /^(air|dirt|grass_block|podzol|coarse_dirt|rooted_dirt|mycelium|moss_block|mud|muddy_mangrove_roots|mangrove_roots|dirt_with_roots)$/.test(ground)

    // てっぺんの丸太の横・上に葉がくっついているか
    // (前は2マス離れた葉でもよかったので、木のそばの地面に置いた丸太も木とみなして切っていた)
    if (tree) {
      const touching = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, 2, 0], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]]
      tree = touching.some(([dx, dy, dz]) => /leaves/.test(name(p.x + dx, top + dy, p.z + dz)))
    }
    // 人が置いた丸太(入ってから置かれたのを見たもの。苗木が育った木は bot.js の notePlaced が外す)が幹に混ざっていれば切らない
    if (tree && this.world.placedLogs?.size) {
      for (let y = bottom; y <= top && tree; y++) if (this.world.placedLogs.has(`${p.x},${y},${p.z}`)) tree = false
    }

    this.treeCache.set(cacheKey, { tree, until: Date.now() + 30000 })
    return tree
  }

  gatherStoneStep() {
    return {
      label: '石を集める',
      run: () => {
        const skills = this.skills
        const stones = this.world.findBlocks(this.bot.pos, {
          radius: 16, below: 12, above: 6, limit: 40,
          match: (name, x, y, z) =>
            STONE_BLOCKS.has(name) && !skills.isUnreachable({ x, y, z }) &&
            skills.isExposed({ x, y, z }) && !skills.isDangerousToDig({ x, y, z })
        })

        const reachable = stones.find(b => skills.canReach(b))
        if (reachable) return skills.startDig(reachable)
        if (stones.length > 0 && !this.branch) return skills.walkTo(stones[0], 2.5)

        // 見える石がなければ、階段状に掘り下がる(石の層に着く)
        this.branchMine(Math.floor(this.bot.pos.y) - 12)
      }
    }
  }

  // 鉱石を掘る。見えなければ、その鉱石が多い高さまで降りて横穴を掘る
  mineOreStep(names, amount, label, { visibleOnly = false } = {}) {
    const skills = this.skills
    const level = Math.max(...names.map(n => ORES[n].level))
    if (this.bestTier('pickaxe') < level) return null

    const ores = this.world.findBlocks(this.bot.pos, {
      radius: 20, below: 16, above: 10, limit: 20,
      match: (name, x, y, z) => names.includes(name) && !skills.isUnreachable({ x, y, z }) && skills.isExposed({ x, y, z }) && !this.bot.team?.claimedByMate({ x, y, z })
    })

    if (visibleOnly && ores.length === 0) return null

    return {
      label: `${label}を探して掘る`,
      run: () => {
        if (ores.length > 0) return skills.mine(ores[0])
        this.branchMine(ORES[names[0]].y)
      }
    }
  }

  // 目標の高さまで階段で降り、そこからまっすぐ横穴を掘る
  branchMine(targetY) {
    const skills = this.skills
    const f = skills.feet()

    if (!this.branch || Math.abs(this.branch.targetY - targetY) > 8) {
      const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]]
      this.branch = { targetY, dir: dirs[Math.floor(Math.random() * 4)], length: 0, failures: 0 }
      console.log(`⛏️ y=${targetY} を目指して掘る`)
    }

    const branch = this.branch
    if (branch.failures > 8) {
      this.branch = null
      skills.exploreStep()
      return
    }

    const goingDown = f.y > branch.targetY + 1

    // 家の近く(屋根の上など)からは掘り始めない。家から離れた地面まで歩く
    if (goingDown && this.builder.house && horizontalDistance(this.builder.center(), f) < 12) {
      const c = this.builder.center()
      const x = c.x + branch.dir[0] * 14
      const z = c.z + branch.dir[1] * 14
      const y = this.builder.groundHeight(x, c.y + 10, z)
      if (y === null || skills.walkTo({ x, y, z }, 2) === false) {
        branch.dir = [branch.dir[1], -branch.dir[0]] // 別の方向にする
        branch.failures++
      }
      return
    }

    const goal = {
      x: f.x + branch.dir[0] * 6 + 0.5,
      y: goingDown ? f.y - 4 : f.y,
      z: f.z + branch.dir[1] * 6 + 0.5
    }

    // 7マスごとにたいまつを置く(暗いと敵が湧く)
    if (this.placeTorchIfDark(branch)) return

    const status = skills.digPathStep(goal)
    if (status === 'failed') {
      branch.failures++
      branch.dir = [branch.dir[1], -branch.dir[0]] // 右に曲がる
      return
    }
    if (status === 'moving') branch.length++

    // まっすぐ掘りすぎたら曲がる
    if (branch.length > 600) {
      branch.length = 0
      branch.dir = [branch.dir[1], -branch.dir[0]]
    }
  }

  // 前のたいまつから離れていたら、足元の後ろにたいまつを置く。置いたら true
  placeTorchIfDark(branch) {
    const skills = this.skills
    const f = skills.feet()
    if (this.inventory.count('torch') === 0) return false
    if (branch.lastTorch && distance3(branch.lastTorch, f) < 7) return false
    if (!this.bot.body.onGround) return false

    // 今いる場所の後ろ(掘ってきた方)
    const spot = { x: f.x - branch.dir[0], y: f.y, z: f.z - branch.dir[1] }
    if (!skills.isAir(spot) || !skills.isSolid({ x: spot.x, y: spot.y - 1, z: spot.z })) {
      branch.lastTorch = { ...f } // 置けない場所なら、次の場所で
      return false
    }

    const result = skills.placeAt(spot, 'torch')
    if (result === false) {
      branch.lastTorch = { ...f }
      return false
    }
    if (result) {
      branch.lastTorch = { ...f }
      result.then(() => {})
    }
    return true
  }

  // 手が届く所にある価値のある鉱石
  nearbyOre() {
    const bot = this.bot
    const skills = this.skills

    if (bot.ticks - this.oreScan.tick > 10) {
      this.oreScan.tick = bot.ticks
      this.oreScan.ores = this.world.findBlocks(bot.pos, {
        radius: 5, below: 4, above: 5, limit: 5,
        match: (name, x, y, z) => VALUABLE_ORES.has(name) && !skills.isUnreachable({ x, y, z })
      })
    }

    return this.oreScan.ores.find(b =>
      this.world.getBlock(b.x, b.y, b.z)?.name === b.name &&
      skills.canReach(b) &&
      skills.canHarvest(b.name) &&
      !skills.isDangerousToDig(b)
    ) || null
  }

  // ==========================================================
  // クラフト
  // ==========================================================

  // クラフトが続けて失敗して休んでいるか
  craftResting() {
    return Date.now() < (this.inventory.craftBlockedUntil || 0)
  }

  startCraft(match, table) {
    this.bot.path = null
    this.skills.runJob(this.inventory.craft(match, { table }))
  }

  craftAtTable(item) {
    const table = this.findTable()
    if (!table) return

    const opened = this.skills.openBlock(table, 'workbench')
    if (!opened) return

    this.skills.runJob(opened.then(ok => (ok ? this.inventory.craft(item, { table: true }) : false)))
  }

  findTable() {
    return this.findBlockNear(this.bot.pos, 'crafting_table', 16)
  }

  // anyway: たどり着けなかった物も含める(「あるかどうか」だけ知りたいとき)
  findBlockNear(center, name, radius, { anyway = false } = {}) {
    // 同じ探し物は0.5秒だけ覚えて使い回す(毎tick ベッド・チェスト・スポナーなどを探していて重かった)
    const key = `${name}|${Math.floor(center.x)},${Math.floor(center.y)},${Math.floor(center.z)}|${radius}|${anyway}`
    const cache = this.nearCache || (this.nearCache = new Map())
    const hit = cache.get(key)
    if (hit && this.bot.ticks - hit.tick < 10) {
      // 見つけたブロックがもう無くなっていたら探し直す
      if (!hit.found || this.world.getBlock(hit.found.x, hit.found.y, hit.found.z)?.name === name) return hit.found
    }
    if (cache.size > 200) cache.clear()
    const result = this.findBlockNearUncached(center, name, radius, { anyway })
    cache.set(key, { tick: this.bot.ticks, found: result })
    return result
  }

  findBlockNearUncached(center, name, radius, { anyway = false } = {}) {
    const found = this.world.findBlocks(center, {
      radius, below: 6, above: 6, limit: 1,
      match: (n, x, y, z) => n === name && (anyway || (!this.skills.isUnreachable({ x, y, z }) && !this.skills.inClaim({ x, y, z }))) &&
        !(n === 'chest' && (this.badChests.get(`${x},${y},${z}`) || 0) > Date.now())
    })
    return found[0] || null
  }

  // 自分の近く(家の近くにいれば家のそば)にブロックを置く
  placeNear(itemName) {
    const skills = this.skills
    const nearHome = this.home && distance3(this.home, this.bot.pos) < 24

    // 家が建っていれば家の中に置く(屋根の上などに置かない)
    const house = this.builder.done && this.builder.house && distance3(this.builder.center(), this.bot.pos) < 24
    if (house) {
      if (!this.builder.isInside(skills.feet())) {
        skills.walkTo(this.builder.center(), 1)
        return
      }
      // ドアのすぐ内側はふさがない
      const door = this.builder.doorPos()
      const spot = this.findPlaceSpot(this.builder.center(), p => this.builder.isInside(p) && !(p.x === door.x && p.z === door.z - 1))
      if (spot) {
        const result = skills.placeAt(spot, itemName)
        if (result === false) skills.markUnreachable(spot, 20000)
        else if (result) result.then(ok => (ok ? console.log(`🧱 ${itemName} を家の中に置いた`) : skills.markUnreachable(spot, 20000)))
        return
      }
    }

    // 家の近くなら家のそばに置く。ただし家まで行けない(掘り下げた穴の中など)ときは、今いる所に置く
    let center = this.bot.pos
    if (nearHome && !skills.isUnreachable(this.home)) {
      if (distance3(this.home, this.bot.pos) > 5) {
        if (skills.walkTo(this.home, 3) !== false) return
        skills.markUnreachable(this.home, 60000)
      } else center = this.home
    }

    const spot = this.findPlaceSpot(center)
    if (!spot) {
      skills.exploreStep()
      return
    }

    const result = skills.placeAt(spot, itemName)
    if (result === false) skills.markUnreachable(spot, 20000)
    // (置いたら「近くに○○はない」と覚えていたのを忘れる。前は置いた直後に作業台をもう1つ作っていた)
    else if (result) result.then(ok => { if (ok) { this.nearCache?.clear(); console.log(`🧱 ${itemName} を置いた`) } else skills.markUnreachable(spot, 20000) })
  }

  // 置ける場所(空気で、下が固い。自分とは重ならない)
  findPlaceSpot(center, allow = () => true) {
    const skills = this.skills
    const f = skills.feet()
    const cx = Math.floor(center.x)
    const cz = Math.floor(center.z)
    const spots = []

    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (const dy of [0, -1, 1]) {
          const p = { x: cx + dx, y: f.y + dy, z: cz + dz }
          if (Math.abs(p.x - f.x) <= 1 && Math.abs(p.z - f.z) <= 1) continue
          if (!skills.isAir(p) || !skills.isAir({ x: p.x, y: p.y + 1, z: p.z })) continue
          if (!skills.isSolid({ x: p.x, y: p.y - 1, z: p.z })) continue
          if (skills.isUnreachable(p)) continue
          if (!allow(p)) continue
          if (distance3(this.bot.eyePos(), { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }) > 4.2) continue
          spots.push(p)
        }
      }
    }

    spots.sort((a, b) => distance3(a, center) - distance3(b, center))
    return spots[0] || null
  }

  // ==========================================================
  // かまど
  // ==========================================================

  // 生肉がたまったら焼く
  cookStep() {
    const inv = this.inventory
    if (this.smelt) return null

    let raw = null
    for (const name of Object.keys(RAW_FOODS)) {
      if (inv.count(name) >= 3 && (!raw || inv.count(name) > inv.count(raw))) raw = name
    }
    if (!raw) return null

    // かまどがない・作れないなら焼かない(生でも食べられる)
    if (!this.findFurnace() && inv.count('furnace') === 0 && inv.count(isStone) < 8) return null

    const step = this.smeltStep(raw, inv.count(raw))
    return step && !step.blocked ? step : null
  }

  findFurnace() {
    return this.findBlockNear(this.bot.pos, 'furnace', 24) || this.findBlockNear(this.bot.pos, 'lit_furnace', 24)
  }

  fuelValue() {
    const inv = this.inventory
    return inv.count(isFuel) * 8 + inv.count(isPlanks) * 1.5
  }

  // input を count 個焼く(かまどに入れるまで。後は smeltWaitStep)
  smeltStep(input, count) {
    const inv = this.inventory
    const label = `${input} を焼く`

    if (this.smelt) return this.smeltWaitStep()

    const furnace = this.findFurnace()
    if (!furnace) {
      if (inv.count('furnace') > 0) return { label: 'かまどを置く', run: () => this.placeNear('furnace') }
      return this.craftStep('furnace')
    }

    // 燃料: 石炭、なければ板材
    if (this.fuelValue() < Math.min(count, 8)) {
      if (inv.count(isLog) > 0) return { label: '燃料の板材を作る', run: () => this.startCraft(isPlanks, false) }
      return this.gatherWoodStep()
    }

    return {
      label,
      run: () => {
        const opened = this.skills.openBlock(furnace, 'furnace')
        if (!opened) return

        this.skills.runJob(opened.then(async ok => {
          if (!ok) return
          try {
            // 前に焼けた物があれば取り出す
            await inv.withdraw('furnace_output', 2)

            const slot = inv.find(input)
            if (slot < 0) return
            const amount = Math.min(count, inv.slots[slot].count)
            const put = await inv.putInto(slot, 'furnace_ingredient', 0, amount)
            if (!put) return

            // 燃料(足りない分だけ)
            const fuelInside = inv.container[1]?.network_id ? inv.container[1].count : 0
            let fuelSlot = inv.find(isFuel)
            let fuelCount = Math.ceil(amount / 8) - fuelInside
            if (fuelSlot < 0) {
              fuelSlot = inv.find(isPlanks)
              fuelCount = Math.ceil(amount / 1.5) - fuelInside
            }
            if (fuelSlot >= 0 && fuelCount > 0) {
              await inv.putInto(fuelSlot, 'furnace_fuel', 1, Math.min(fuelCount, inv.slots[fuelSlot].count))
            }

            console.log(`🔥 ${input} x${amount} を焼き始めた`)
            this.smelt = { pos: { x: furnace.x, y: furnace.y, z: furnace.z }, input, readyAt: Date.now() + amount * 10000 + 1500, started: Date.now() }
          } finally {
            inv.closeWindow()
          }
        }))
      }
    }
  }

  // 焼き上がったら取り出す。待っている間は null(他のことをしてよい)
  smeltWaitStep() {
    const smelt = this.smelt
    const skills = this.skills

    // かまどが壊された・時間がかかりすぎ
    const block = this.world.getBlock(smelt.pos.x, smelt.pos.y, smelt.pos.z)
    if ((block && !/furnace/.test(block.name)) || Date.now() - smelt.started > 15 * 60000) {
      this.smelt = null
      return null
    }

    if (Date.now() < smelt.readyAt) {
      if (distance3(smelt.pos, this.bot.pos) > 32) {
        return { label: 'かまどに戻る', run: () => skills.walkTo(smelt.pos, 3) }
      }
      return null
    }

    return {
      label: '焼けた物を取り出す',
      run: () => {
        const opened = skills.openBlock(smelt.pos, 'furnace')
        if (!opened) return
        skills.runJob(opened.then(async ok => {
          if (!ok) return
          try {
            const got = await this.inventory.withdraw('furnace_output', 2)
            const left = this.inventory.container[0]?.network_id ? this.inventory.container[0].count : 0
            if (got) console.log(`🍗 焼けた物を ${got} 個取り出した`)
            if (left > 0) smelt.readyAt = Date.now() + left * 10000 + 1000
            else this.smelt = null
          } finally {
            this.inventory.closeWindow()
          }
        }))
      }
    }
  }

  // ==========================================================
  // 夜
  // ==========================================================

  isNight() {
    const t = this.bot.timeOfDay
    return t >= NIGHT_START && t <= NIGHT_END
  }

  // 夜に隠れているか(防具が弱いうちは、穴にこもって敵を追いかけない)
  hiding() {
    if (this.shelter) return true
    const bot = this.bot
    if ((bot.dimension || 0) !== 0 || !this.isNight() || this.inventory.totalArmor() >= 16) return false
    // 地下かどうかは毎回調べると重いので、1秒に1回
    if (!this.hidingCache || bot.ticks - this.hidingCache.tick >= 20) this.hidingCache = { tick: bot.ticks, underground: this.isUnderground() }
    return !this.hidingCache.underground
  }

  // ==========================================================
  // 死因から学ぶ(最近10回の死に方で、避難の早さを変える。state-名前.json に残る)
  // ==========================================================

  noteDeath(cause, killer) {
    this.deaths = (this.deaths || []).slice(-9)
    this.deaths.push({ cause, killer: killer || '', night: this.isNight(), time: Date.now() })
    this.save()
    console.log(`📚 死因から学ぶ: 体力${this.emergencyHealth()}以下で避難 / 夕方${this.duskStart()}から隠れる / 敵を${this.dangerRange()}ブロック先から警戒`)
  }

  deathCount(test) {
    // 6時間より前の死に方は数えない(装備がそろえば、もう同じ死に方はしない)
    const since = Date.now() - 6 * 3600000
    return (this.deaths || []).filter(d => d.time > since && test(d)).length
  }

  // 敵にやられて死ぬことが多いほど、早め(体力が多いうち)に避難する(8 → 10 → 12)
  emergencyHealth() {
    const n = this.deathCount(d => /^death\.attack\.(mob|arrow|trident)/.test(d.cause))
    return 8 + 2 * Math.min(2, Math.floor(n / 2))
  }

  // 夜に死ぬことが多いほど、早く隠れ始める(11800 → 最大 10900)
  duskStart() {
    return DUSK_START - 300 * Math.min(3, this.deathCount(d => d.night))
  }

  // 矢で死ぬことが多ければ、もっと遠くの敵から警戒する
  dangerRange() {
    return this.deathCount(d => /arrow/.test(d.cause)) >= 2 ? 32 : 24
  }

  // 自分で掘った穴の底にいて、上がふさがっている(ここなら食べても大丈夫)
  isSheltered() {
    const s = this.shelter
    if (!s) return false
    const f = this.skills.feet()
    if (s.box) return f.x === s.top.x && f.z === s.top.z && this.boxCells(s.top).every(p => this.skills.isSolid(p))
    return f.x === s.top.x && f.z === s.top.z && f.y <= s.top.y - 3 && this.skills.isSolid({ x: s.top.x, y: s.top.y - 1, z: s.top.z })
  }

  // 瀕死のときの避難(体力8以下で近くに敵がいる。昼の洞窟の入口・夜明けのスケルトンなど)
  // 走って逃げるとスケルトンに背中から射たれるので、その場で3マス掘り下がって上をふさぐ。
  // ふさいだあとも、体力が16に戻るまで(長くて90秒)出ない
  emergencyStep() {
    const bot = this.bot
    if (!this.enabled || bot.isCreative?.() || (bot.dimension || 0) !== 0 || this.inventory.totalArmor() >= 16) return null
    this.checkPushedOut()
    if (this.shelter?.recover) {
      if (bot.health < 16 && Date.now() - this.shelter.since < 90000) return { label: '穴にこもって体力を戻す', run: () => this.shelterStep() }
      // まわりにまだ敵が多いうちは出ない(最大5分)
      if (this.crowded() && Date.now() - this.shelter.since < 300000) return { label: '敵が多いので穴にこもり続ける', run: () => this.shelterStep() }
      return null
    }
    // 夜に防具がほとんどない(生き返った直後など): 体力があっても、敵が近ければ先に隠れる
    // (スポーンのまわりで生き返るたびに敵に囲まれ、素手で戦ってまた死んでいた)
    const naked = this.isNight() && this.inventory.totalArmor() < 4
    const crowd = this.crowded()
    if (this.shelter || (bot.health > this.emergencyHealth() && !naked && !crowd)) return null
    // (スケルトンは遠くから射ってくるので、もっと遠くまで見る)
    // 地下の洞窟でも同じ(暗くて敵がわく)。足元を掘り下がって上をふさぐ
    if (!bot.nearestEntity(e => bot.category(e) === 'hostile' && e.name !== 'creeper' && (distance3(e.pos, bot.pos) < 16 || /skeleton|stray|bogged/.test(e.name)), this.dangerRange())) return null
    return {
      label: '体力が少ないので穴にこもる',
      run: () => {
        const why = bot.health <= this.emergencyHealth() ? `体力${bot.health}` : crowd ? `${crowd.label}` : '夜なのに防具がない'
        if (!this.emergencyLogged || Date.now() - this.emergencyLogged > 30000) console.log(`🆘 ${why}: 戦うのをやめて穴にこもる`)
        this.emergencyLogged = Date.now()
        this.shelterStep({ urgent: true })
        if (this.shelter) this.shelter.recover = true
      }
    }
  }

  // 敵に囲まれている(ふつうのプレイヤーなら戦わずに逃げるか、地面にもぐる)
  //   12ブロック以内に敵が3体以上、または手に負えない敵(ラヴェジャー・エヴォーカーなど)が近い
  // 返り値: { label, center(敵の真ん中) } / null
  crowded() {
    const bot = this.bot
    if (!this.enabled || bot.isCreative?.() || (bot.dimension || 0) !== 0) return null
    // 何度も穴から押し出された直後: 遠くから撃ってくる敵(スケルトン・ストレイなど)から離れる
    if (Date.now() < (this.runFromRangedUntil || 0)) {
      const archer = bot.nearestEntity(e => bot.category(e) === 'hostile' && /skeleton|stray|bogged|pillager|witch/.test(e.name), 32)
      if (archer) return { label: `${archer.name} に撃たれている`, center: archer.pos, ranged: true }
    }
    if (this.crowdCache && bot.ticks - this.crowdCache.tick < 10) return this.crowdCache.value
    let n = 0
    let boss = null
    const sum = { x: 0, y: 0, z: 0 }
    for (const e of bot.entities.values()) {
      if (bot.category(e) !== 'hostile') continue
      const d = distance3(e.pos, bot.pos)
      // 壁や地面の向こう(洞窟の中など)の敵は数えない
      if (d >= 5 && !bot.canSee(e)) continue
      if (d < 12) { n++; sum.x += e.pos.x; sum.y += e.pos.y; sum.z += e.pos.z }
      if (!boss && TOO_STRONG.has(e.name) && d < 20) boss = e
    }
    let value = null
    if (n >= 3) value = { label: `敵に囲まれた(${n}体)`, center: { x: sum.x / n, y: sum.y / n, z: sum.z / n } }
    else if (boss) value = { label: `${boss.name} がいる`, center: boss.pos }
    this.crowdCache = { tick: bot.ticks, value }
    return value
  }

  // 戦うより先に、瀕死の避難をする(bot.js の think から毎tick)。何かしたら true
  emergencyTick() {
    const step = this.emergencyStep()
    if (!step) return false
    const skills = this.skills
    skills.beginTick()
    // 掘りかけの物(木など)があれば捨てて、隠れ穴だけを掘る
    if (skills.dig && !this.shelter) skills.dig = null
    if (this.shelter && skills.continueDig()) return true
    step.run()
    return true
  }

  // 地下にいるか(頭の上に岩などがあって、地表より低い)
  // 頭の上(40ブロックまで)にブロックがあるか(葉と原木は空とみなす)。読み込まれていない所はないとみなす
  coveredAbove(f = this.skills.feet()) {
    for (let y = f.y + 2; y < f.y + 40; y++) {
      const block = this.world.getBlock(f.x, y, f.z)
      if (!block) return false
      if (block.boxes.length > 0 && !/leaves|_log$/.test(block.name)) return true
    }
    return false
  }

  isUnderground(f = this.skills.feet()) {
    if (f.y > 55) return false
    for (let y = f.y + 2; y < f.y + 40; y++) {
      const block = this.world.getBlock(f.x, y, f.z)
      if (!block) return false
      if (block.boxes.length > 0 && !/leaves|_log$/.test(block.name)) return true
    }
    return false
  }

  needsBed() {
    if (this.inventory.count(isBed) > 0) return false
    return this.findBed({ anywhere: true }) === null
  }

  maxWool() {
    const counts = {}
    for (const item of this.inventory.slots) {
      const name = this.inventory.name(item)
      if (name && isWool(name)) counts[name] = (counts[name] || 0) + item.count
    }
    return Math.max(0, ...Object.values(counts))
  }

  nightStep() {
    const bot = this.bot
    // ネザー・エンドでは寝られない(ベッドが爆発する)
    if (bot.dimension && bot.dimension !== 0) return null

    // 体力が少なく、近くに敵がいる: 穴にこもって体力を戻す(戦うより先。bot.js の emergency から)
    const emergency = this.emergencyStep()
    if (emergency) return emergency

    if (!bot.isHomeServer?.() && process.env.NIGHT_HIDE !== '1' && bot.health >= 12) {
      if (this.shelter && !this.isNight()) return { label: '隠れ家から出る', run: () => this.leaveShelter() }
      if (!this.shelter) return null
    }

    if (!this.isNight()) {
      // 夕方(敵がわき始める少し前): ベッドも家もなく、防具も弱ければ、暗くなる前に穴を掘り始める
      // (暗くなってから掘り始めると、掘っている途中で敵に囲まれる)
      const t = bot.timeOfDay
      const dusk = t >= this.duskStart() && t < NIGHT_START
      if (dusk && !this.shelter && this.inventory.totalArmor() < 16 && !this.isUnderground() && !this.findBed() && this.inventory.find(isBed) < 0 && !this.builder.done) {
        return { label: '暗くなる前に穴にこもる', run: () => this.shelterStep() }
      }
      if (this.shelter && dusk) return { label: '穴にこもって夜を越す', run: () => this.shelterStep() }
      // 朝になったら隠れ家から出る。ただし体力が少なく、お腹がいっぱい(自然に回復する)なら、回復するまで待つ(長くて2分)
      if (this.shelter && bot.health < 12 && (bot.hunger ?? 20) >= 18 && Date.now() - (this.shelter.dawnWait ||= Date.now()) < 120000) {
        return { label: '体力が戻るまで隠れ家で待つ', run: () => this.shelterStep() }
      }
      if (this.shelter) return { label: '隠れ家から出る', run: () => this.leaveShelter() }
      return null
    }

    if (bot.sleeping) return { label: '寝ている', run: () => {} }

    // 地下では昼も夜も同じ(暗くて敵はいつでも湧く)なので、近くにベッドがなければ作業を続ける
    // (自分で掘った隠れ穴の中も「地下」に見えるので、隠れている間は続ける)
    if (!this.shelter && this.isUnderground() && !this.findBlockNear(bot.pos, 'bed', 16)) {
      if (this.shelter) this.shelter = null
      return null
    }

    const bedBlocked = Date.now() < this.bedBlockedUntil

    // (たどり着けなかったベッドはしばらく使わず、持っているベッドをその場に置く)
    const bed = this.findBed()
    if (bed && !bedBlocked && !this.skills.isUnreachable(bed)) return { label: 'ベッドで寝る', run: () => this.sleepIn(bed) }

    // (地下の洞窟には置かない。そこが家と復活地点になって、溶岩や敵のそばで生き返ることになる)
    if (this.inventory.find(isBed) >= 0 && !bedBlocked && !this.isUnderground()) {
      return { label: 'ベッドを置く', run: () => this.placeBed() }
    }

    // 装備がそこそこ強ければ(鉄の防具一式以上)、隠れずに夜も作業を続ける
    if (this.inventory.totalArmor() >= 16 && bot.health > 12) {
      if (this.shelter) this.shelter = null
      return null
    }

    // 家があれば家の中で過ごす
    if (this.builder.done && distance3(this.builder.center(), bot.pos) < 96) {
      return {
        label: '家の中で夜を越す',
        run: () => {
          if (!this.builder.isInside(this.skills.feet())) this.skills.walkTo(this.builder.center(), 1)
          else bot.lookAround()
        }
      }
    }

    // ベッドも家もなければ穴にこもる
    return { label: '穴にこもって夜を越す', run: () => this.shelterStep() }
  }

  // 寝るベッド: 家のベッド(遠すぎなければ)、なければ近くのベッド
  findBed({ anywhere = false } = {}) {
    const centers = []
    if (this.builder.done) centers.push(this.builder.center())
    if (this.home) centers.push(this.home)

    for (const center of centers) {
      if (!anywhere && distance3(center, this.bot.pos) > 96) continue
      if (!this.world.isLoaded(center.x, center.z)) {
        // 遠くて見えないが、家にあるはず(覚えている家のベッド)
        if (anywhere) return center
        continue
      }
      const bed = this.findBlockNear(center, 'bed', 6)
      if (bed) return bed
    }
    return this.findBlockNear(this.bot.pos, 'bed', 12)
  }

  sleepIn(bed) {
    const skills = this.skills
    const center = { x: bed.x + 0.5, y: bed.y + 0.3, z: bed.z + 0.5 }

    if (distance3(this.bot.eyePos(), center) > 3.5) {
      skills.walkTo(bed, 2)
      return
    }
    if (!skills.aimAt(center)) return

    skills.runJob((async () => {
      this.bot.bedMessage = null
      const before = { ...this.bot.pos }
      const clickedAt = Date.now()
      skills.clickBlock(bed, 1)
      await this.inventory.waitFor(() => this.bot.bedMessage !== null || distance3(this.bot.pos, before) > 0.3, 2000)

      if (this.bot.bedMessage || distance3(this.bot.pos, before) <= 0.3) {
        const message = this.bot.bedMessage || '返事なし'
        console.log('🛏️ 寝られない:', message)
        // 近くに敵がいる(notSafe)なら少し待つ。それ以外はしばらく諦める
        this.bedBlockedUntil = Date.now() + (message.includes('notSafe') ? 8000 : 60000)
        return
      }

      console.log('😴 寝る')
      if ((this.bot.respawnSetAt || 0) >= clickedAt) this.onSpawnSet(bed)
      this.bot.sleeping = { bed: { x: bed.x, y: bed.y, z: bed.z }, since: Date.now() }
      if (!this.home) this.setHome(bed)
    })())
  }

  // 昼のうちにベッドをタップして、復活地点にする(Bedrock は昼でもタップすれば復活地点が決まる)
  // ベッドを持っていて家がなければ、地上なら昼でも置く
  spawnStep() {
    const bot = this.bot
    if (bot.dimension && bot.dimension !== 0) return null
    if (Date.now() < (this.spawnTryUntil || 0)) return null

    // 自分の家のベッドだけ(近くにある人のベッドは使わない)
    const found = this.home || this.builder.done ? this.findBed() : null
    const homes = [this.home, this.builder.done ? this.builder.center() : null].filter(Boolean)
    const bed = found && homes.some(h => distance3(h, found) <= 8) ? found : null
    if (!bed) {
      if (!this.home && this.inventory.find(isBed) >= 0 && !this.isUnderground() && Date.now() >= this.bedBlockedUntil) {
        return { label: 'ベッドを置く(復活地点にする)', run: () => this.placeBed() }
      }
      return null
    }
    const s = this.spawnBed
    if (s && s.x === bed.x && s.y === bed.y && s.z === bed.z) return null
    if (this.skills.isUnreachable(bed)) return null
    return { label: 'ベッドで復活地点を決める', run: () => this.setSpawnAt(bed) }
  }

  setSpawnAt(bed) {
    const skills = this.skills
    const center = { x: bed.x + 0.5, y: bed.y + 0.3, z: bed.z + 0.5 }

    if (distance3(this.bot.eyePos(), center) > 3.5) {
      skills.walkTo(bed, 2)
      return
    }
    if (!skills.aimAt(center)) return

    skills.runJob((async () => {
      const clickedAt = Date.now()
      skills.clickBlock(bed, 1)
      await this.inventory.waitFor(() => (this.bot.respawnSetAt || 0) >= clickedAt, 3000)
      if ((this.bot.respawnSetAt || 0) >= clickedAt) {
        this.onSpawnSet(bed)
      } else {
        // 返事がない(1.21 より前など): 何度もタップしないよう、しばらくやめる
        console.log('🛏️ 復活地点を決められなかった(返事なし)。10分後にまた試す')
        this.spawnTryUntil = Date.now() + 600000
      }
    })())
  }

  onSpawnSet(bed) {
    const s = this.spawnBed
    if (s && s.x === bed.x && s.y === bed.y && s.z === bed.z) return
    this.spawnBed = { x: bed.x, y: bed.y, z: bed.z }
    console.log(`🛏️ 復活地点をベッドにした: ${bed.x}, ${bed.y}, ${bed.z}`)
    this.save()
  }

  // ベッドを置く(足と頭の2マスが空いている所。向いている方向に頭が伸びる)
  placeBed() {
    const skills = this.skills
    const f = skills.feet()

    // 家が近ければ中に置く(遠い・行けないときは、その場に置く)
    const inHouse = this.builder.done && distance3(this.builder.center(), this.bot.pos) < 48 && !skills.isUnreachable(this.builder.center())
    if (inHouse && !this.builder.isInside(f)) {
      skills.walkTo(this.builder.center(), 1)
      return
    }

    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const foot = { x: f.x + dx, y: f.y, z: f.z + dz }
      const head = { x: foot.x + dx, y: f.y, z: foot.z + dz }
      if (inHouse && !(this.builder.isInside(foot) && this.builder.isInside(head))) continue
      const ok = [foot, head].every(p => skills.isAir(p) && skills.isSolid({ x: p.x, y: p.y - 1, z: p.z }) && !skills.isUnreachable(p))
      if (!ok) continue

      const result = skills.placeAt(foot, isBed)
      if (result === false) {
        skills.markUnreachable(foot, 30000)
        continue
      }
      if (result) {
        result.then(placed => {
          if (placed) {
            console.log('🛏️ ベッドを置いた')
            if (!this.builder.done) this.setHome(foot)
          } else {
            skills.markUnreachable(foot, 30000)
          }
        })
      }
      return
    }

    // 置ける場所がない: 少し歩く
    skills.exploreStep()
  }

  setHome(p) {
    this.home = { x: p.x, y: p.y, z: p.z }
    console.log(`🏠 家: ${p.x}, ${p.y}, ${p.z}`)
    this.save()
  }

  // 3マス掘り下がって、頭の上をふさぐ
  shelterStep({ urgent = false } = {}) {
    const skills = this.skills
    const f = skills.feet()
    this.checkPushedOut()

    if (!this.shelter) {
      if (!this.bot.body.onGround) return
      // 急ぐとき(瀕死)は、掘れる所まで歩かずに、その場でブロックで囲う
      if (!this.canShelterAt(f) && urgent && this.canBoxAt(f)) return this.startBox(f)
      if (!this.canShelterAt(f)) {
        // ここでは掘れない(水・砂利・空洞・人の建物のそば): 近くの掘れる所へ行く(夜にあてもなく歩き回らない)
        const now = Date.now()
        if (!this.shelterSpot || now > this.shelterSpot.until) {
          const spot = this.findShelterSpot(f)
          // 見つからなければ少し歩いてから探し直す(毎tick探すと重い)
          this.shelterSpot = spot ? { ...spot, until: now + 15000 } : { none: true, until: now + 3000 }
        }
        if (this.shelterSpot.none) {
          // 近くに掘れる所がない(砂漠・沼・建物の上など): ブロックがあれば、その場で囲う
          if (this.canBoxAt(f)) return this.startBox(f)
          skills.exploreStep()
          return
        }
        const s = this.shelterSpot
        if (!this.bot.navigate({ x: s.x + 0.5, y: s.y, z: s.z + 0.5 }, { sprint: true, range: 0.3 })) this.shelterSpot = { none: true, until: Date.now() + 3000 }
        return
      }
      this.shelterSpot = null
      this.shelter = { top: { ...f }, since: Date.now(), recover: !!this.pushedRecover }
      this.pushedRecover = false
      console.log('🕳️ 穴を掘って夜を越す')
    }

    const top = this.shelter.top
    if (this.shelter.box) return this.boxStep()
    const bottom = top.y - 3

    if (f.y > bottom) {
      if (f.x !== top.x || f.z !== top.z) {
        this.bot.navigate({ x: top.x + 0.5, y: f.y, z: top.z + 0.5 }, { sprint: false, range: 0.2 })
        return
      }
      skills.startDig({ x: f.x, y: f.y - 1, z: f.z })
      return
    }

    // 頭の上をふさぐ
    const cover = { x: top.x, y: top.y - 1, z: top.z }
    if (!skills.isSolid(cover)) {
      if (skills.hasBuildingBlocks()) skills.placeAt(cover, skills.buildingBlock())
      return
    }

    this.bot.lookAround()
  }

  // 穴から押し出された(横にずれた・洞窟に落ちた): 穴のことは忘れて、今いる所で掘り直す
  checkPushedOut() {
    const s = this.shelter
    if (!s) return
    // 朝に穴から出ていくとき(横に階段を掘る)は、押し出されたのではない
    const t = this.bot.timeOfDay
    if (!s.recover && !(t >= this.duskStart() && t <= NIGHT_END)) return
    const f = this.skills.feet()
    if (Math.hypot(f.x - s.top.x, f.z - s.top.z) <= 1.5 && f.y <= s.top.y + 1 && f.y >= s.top.y - 4) return
    // 30秒に2回押し出された(遠くから矢で撃たれている): 掘っても押し出されるので、10秒は走って離れる
    const now = Date.now()
    this.pushes = (this.pushes || []).filter(at => now - at < 30000).concat(now)
    if (this.pushes.length >= 2) {
      console.log('🏃 何度も穴から押し出される: 撃ってくる敵から走って離れてから隠れ直す')
      this.runFromRangedUntil = now + 10000
      this.pushes = []
    } else console.log('↩️ 隠れ穴から押し出された: 今いる所で隠れ直す')
    this.pushedRecover = s.recover
    this.shelter = null
    this.shelterSpot = null
  }

  // ---- ブロックで囲う(掘れない所の隠れ家): まわり4方向の足と頭の高さ + 屋根 = 9個 ----
  boxCells(t) {
    const cells = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      cells.push({ x: t.x + dx, y: t.y, z: t.z + dz }, { x: t.x + dx, y: t.y + 1, z: t.z + dz })
    }
    cells.push({ x: t.x, y: t.y + 2, z: t.z })
    return cells
  }

  canBoxAt(f) {
    const skills = this.skills
    const need = this.boxCells(f).filter(p => !skills.isSolid(p)).length
    return skills.isSolid({ x: f.x, y: f.y - 1, z: f.z }) && skills.hasBuildingBlocks(need) && !skills.isProtected(f)
  }

  startBox(f) {
    console.log('🧱 ここは掘れないので、ブロックで囲って隠れる')
    if (process.env.DEBUG) {
      const sk = this.skills
      const why = [1, 2, 3, 4].map(d => { const p = { x: f.x, y: f.y - d, z: f.z }; return `${d}:${sk.block(p)?.name}${sk.isSolid(p) ? '' : '(空)'}${d < 4 && sk.isDangerousToDig(p) ? '(危)' : ''}` }).join(' ')
      console.log(`[debug] 掘れない理由: ${f.x},${f.y},${f.z} ${why} 守る=${sk.isProtected({ x: f.x, y: f.y - 1, z: f.z })}`)
    }
    this.shelter = { top: { ...f }, since: Date.now(), box: true, recover: !!this.pushedRecover, failed: new Map() }
    this.pushedRecover = false
  }

  boxStep() {
    const skills = this.skills
    const s = this.shelter
    const f = skills.feet()
    if (f.x !== s.top.x || f.z !== s.top.z) {
      this.bot.navigate({ x: s.top.x + 0.5, y: s.top.y, z: s.top.z + 0.5 }, { sprint: false, range: 0.2 })
      return
    }
    // 置けなかった所は、しばらくあとまわし(置けないまま止まらない)
    const now = Date.now()
    const cell = this.boxCells(s.top).find(p => !skills.isSolid(p) && (s.failed.get(blockKeyOf(p)) || 0) < now)
    if (!cell) {
      this.bot.lookAround()
      return
    }
    if (!skills.hasBuildingBlocks()) return
    if (skills.placeAt(cell, skills.buildingBlock()) === false) s.failed.set(blockKeyOf(cell), now + 3000)
  }

  // その場所で、3マス掘り下がって隠れられるか
  canShelterAt(f) {
    const skills = this.skills
    const cells = [1, 2, 3].map(d => ({ x: f.x, y: f.y - d, z: f.z }))
    return cells.every(p => skills.isSolid(p) && !skills.isDangerousToDig(p)) && !skills.isProtected(cells[0]) && skills.isSolid({ x: f.x, y: f.y - 4, z: f.z })
  }

  // 近く(8ブロック以内)で隠れる穴を掘れる所
  findShelterSpot(f) {
    const skills = this.skills
    for (let r = 1; r <= 8; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
          for (const dy of [0, 1, -1, 2, -2]) {
            const q = { x: f.x + dx, y: f.y + dy, z: f.z + dz }
            if (skills.isAir(q) && skills.isAir({ x: q.x, y: q.y + 1, z: q.z }) && this.canShelterAt(q)) return q
          }
        }
      }
    }
    return null
  }

  leaveShelter() {
    const skills = this.skills
    const top = this.shelter.top
    const f = skills.feet()

    // ブロックの囲いは、横の壁(自分で置いた2個)を壊して出る
    if (this.shelter.box) {
      const wall = [{ x: top.x + 1, y: top.y, z: top.z }, { x: top.x + 1, y: top.y + 1, z: top.z }].find(p => skills.isSolid(p))
      if (wall) return skills.startDig(wall)
      this.shelter = null
      console.log('🌅 囲いから出る')
      return
    }

    if (f.y >= top.y) {
      this.shelter = null
      console.log('🌅 朝になった')
      return
    }

    // 横に階段を掘って地上へ
    const status = skills.digPathStep({ x: top.x + 4.5, y: top.y, z: top.z + 0.5 })
    if (status === 'failed') skills.digPathStep({ x: top.x + 0.5, y: top.y + 1, z: top.z + 0.5 })
  }

  // ==========================================================
  // 持ち物の整理
  // ==========================================================

  // 家のチェストに余った物をしまう
  // 物の種類(チェストを種類ごとに分けて整理する)
  itemCategory(name) {
    if (/^(raw_|.*_ingot$|diamond$|emerald$|coal$|charcoal$|lapis_lazuli$|redstone$|quartz$|gold_nugget$|iron_nugget$|netherite_scrap$|amethyst_shard$)/.test(name)) return '鉱石'
    if (/(_log|_planks|_wood|_stem|_sapling)$|^stick$/.test(name)) return '木材'
    if (/^(cobblestone|cobbled_deepslate|stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|gravel|sand|red_sand|sandstone|netherrack|blackstone|basalt|clay_ball|flint|dripstone_block|pointed_dripstone)$/.test(name)) return '石と土'
    if (name in FOODS || /seeds$|^(wheat|sugar_cane|egg|melon_slice|pumpkin|cocoa_beans)$/.test(name)) return '食べ物'
    if (/^(string|bone|bone_meal|gunpowder|rotten_flesh|spider_eye|arrow|feather|leather|ender_pearl|slime_ball|ink_sac|blaze_rod|phantom_membrane)$/.test(name)) return 'Mobの落とし物'
    if (toolInfo(name) || /_(helmet|chestplate|leggings|boots)$|^(bow|crossbow|shield|trident|mace)$/.test(name)) return '装備'
    return 'その他'
  }

  // 家のチェストに、種類ごとに分けてしまう
  storeStep() {
    if (!this.home || distance3(this.home, this.bot.pos) > 160) return null
    if (this.bot.dimension && this.bot.dimension !== 0) return null // 家のチェストはオーバーワールド
    const surplus = this.surplusSlots()
    this.needChest = false
    if (surplus.length === 0) return null

    // しまう物の種類ごとに、入れるチェストを選ぶ(同じ種類のチェスト > 種類の決まっていないチェスト)
    const inv = this.inventory
    const chests = this.world.findBlocks(this.home, {
      radius: 12, below: 6, above: 6, limit: 16,
      match: (n, x, y, z) => n === 'chest' && !((this.badChests.get(`${x},${y},${z}`) || 0) > Date.now()) && !this.skills.isUnreachable({ x, y, z })
    })
    if (chests.length === 0) return null
    const categories = [...new Set(surplus.map(({ index }) => this.itemCategory(inv.name(inv.slots[index]))))]

    for (const category of categories) {
      const memo = c => this.chestMemory.get(`${c.x},${c.y},${c.z}`)
      const chest = chests.find(c => memo(c)?.category === category && !memo(c).full) ||
        chests.find(c => !memo(c) || (!memo(c).category && !memo(c).full))
      if (!chest) {
        this.needChest = true // この種類を入れるチェストがない: 新しく置く
        continue
      }
      return this.storeInto(chest, category)
    }
    return null
  }

  storeInto(chest, category) {
    const key = `${chest.x},${chest.y},${chest.z}`
    return {
      label: `チェストにしまう(${category})`,
      run: () => {
        const opened = this.skills.openBlock(chest, 'container')
        if (!opened) return
        this.skills.runJob(opened.then(async ok => {
          if (!ok) {
            // すぐそばでも開けない(屋根の上で上がふさがっている等): 使わずに新しく置く
            this.badChests.set(key, Date.now() + 10 * 60000)
            return
          }
          const inv = this.inventory
          try {
            // 中身を覚える。種類が決まっていなければ、中身(なければ今しまう物)の種類にする
            const names = inv.container.slice(0, 27).filter(it => it?.network_id).map(it => inv.name(it))
            const counts = {}
            for (const n of names) counts[this.itemCategory(n)] = (counts[this.itemCategory(n)] || 0) + 1
            const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0]
            const memo = { category: top || category, full: false }
            this.chestMemory.set(key, memo)
            if (memo.category !== category) return // 思っていたのと違う種類のチェストだった(次の判断で選び直す)

            let stored = 0
            for (const { index, count } of this.surplusSlots()) {
              if (this.itemCategory(inv.name(inv.slots[index])) !== category) continue
              stored += await inv.deposit(index, count)
            }
            console.log(`📦 「${category}」のチェストに ${stored} 個しまった`)
            if (stored === 0) {
              console.log(`📦 「${category}」のチェストがいっぱい`)
              memo.full = true
            }
          } finally {
            inv.closeWindow()
          }
        }))
      }
    }
  }

  // 集めた物を、頼まれた場所の近くのチェストに全部入れる。チェストがなければ置く。入れ終わったら null
  stashStep(req) {
    const inv = this.inventory
    const skills = this.skills
    const match = {
      wood: isLog, stone: isStone, iron: n => n === 'raw_iron' || n === 'iron_ingot', coal: isFuel,
      diamond: n => n === 'diamond', food: n => n in FOODS
    }[req.what]
    const slots = inv.slots.map((item, index) => ({ item, index })).filter(({ item }) => item?.network_id && match(inv.name(item)))
    if (slots.length === 0) return null
    if (distance3(req.spot, this.bot.pos) > 6) return { label: 'チェストの所へ行く', run: () => skills.walkTo(req.spot, 3) }

    const chests = this.world.findBlocks(req.spot, {
      radius: 8, below: 4, above: 4, limit: 8,
      match: (n, x, y, z) => n === 'chest' && !((this.badChests.get(`${x},${y},${z}`) || 0) > Date.now()) && !skills.isUnreachable({ x, y, z })
    })
    if (chests.length === 0) {
      if (inv.count('chest') > 0) return { label: 'チェストを置く', run: () => this.placeNear('chest') }
      const step = this.craftStep('chest')
      return step && !step.blocked ? step : null
    }
    const chest = chests[0]
    const key = `${chest.x},${chest.y},${chest.z}`
    return {
      label: 'チェストに入れる',
      run: () => {
        const opened = skills.openBlock(chest, 'container')
        if (!opened) return
        skills.runJob(opened.then(async ok => {
          if (!ok) { this.badChests.set(key, Date.now() + 10 * 60000); return }
          let stored = 0
          try {
            for (const { index, item } of slots) stored += await inv.deposit(index, item.count)
          } finally {
            inv.closeWindow()
          }
          console.log(`📦 頼まれた物をチェストに ${stored} 個入れた(${key})`)
          if (stored === 0) this.badChests.set(key, Date.now() + 10 * 60000) // いっぱい: ほかのチェストか、新しく置く
        }))
      }
    }
  }

  // 決められたチェストに、決められた物を決められた数だけ入れる(一回だけ)
  returnStep() {
    const task = this.returnTask
    if (!task) return null
    const inv = this.inventory
    const left = Object.entries(task.items).filter(([name, count]) => count > 0 && inv.count(name) > 0)
    if (left.length === 0) {
      console.log('↩️ 返し終わった')
      this.returnTask = null
      return null
    }
    return {
      label: 'チェストに物を返す',
      run: () => {
        const opened = this.skills.openBlock(task.chest, 'container')
        if (!opened) return
        this.skills.runJob(opened.then(async ok => {
          if (!ok) return
          try {
            for (const [name, want] of left) {
              let rest = want
              for (let i = 0; i < inv.slots.length && rest > 0; i++) {
                if (inv.name(inv.slots[i]) !== name) continue
                const put = await inv.deposit(i, Math.min(rest, inv.slots[i].count))
                rest -= put
              }
              console.log(`↩️ ${name} を ${want - rest} 個返した`)
              task.items[name] = rest
            }
          } finally {
            inv.closeWindow()
          }
        }))
      }
    }
  }

  // エンチャントしていない装備(着ている防具・持っている武器と道具)
  unenchanted() {
    const inv = this.inventory
    const list = []
    inv.slots.forEach((item, slot) => {
      const name = inv.name(item) || ''
      // 道具・武器は一番いい物だけ(しまう予定の古い物はエンチャントしない)
      if (!inv.canEnchant(item)) return
      const info = toolInfo(name)
      if (info && tierLevel(name) < this.bestTier(info.type)) return
      list.push({ type: 'inventory', slot })
    })
    // 着ている防具は後(持ち物の武器・道具を先に)。持ち物にある防具も入る(脱いだ物)
    inv.armor.forEach((item, slot) => { if (inv.canEnchant(item)) list.push({ type: 'armor', slot }) })
    return list
  }

  // エンチャント台でエンチャントする(ラピスと経験値レベルがあるとき)
  enchantStep() {
    const inv = this.inventory
    const why = reason => {
      if (process.env.DEBUG && this.bot.ticks % 600 === 0) console.log('[debug] エンチャントしない: ' + reason)
      return null
    }
    if (inv.count('lapis_lazuli') === 0) return why('ラピスがない')
    if (Date.now() < this.enchantWaitUntil) return why('失敗したので待っている')
    const targets = this.unenchanted()
    if (targets.length === 0) return why('エンチャントする物がない')

    // レベルが足りなければ、経験値ボトルを投げて貯める(戦っていない時)
    const level = this.bot.xpLevel || 0
    if (level < 8 && inv.count('experience_bottle') > 0 && !this.bot.target) {
      return {
        label: '経験値ボトルでレベルを上げる',
        run: () => {
          const slot = inv.find('experience_bottle')
          if (!inv.hold(slot)) return
          this.bot.wantPitch = 90
          if (this.bot.sentPitch > 80 && this.bot.ticks % 6 === 0) inv.useHeldItem(this.bot.eyePos())
        }
      }
    }
    if (level < 1) return why(`レベルが足りない(${level})`)

    // エンチャント台(近くになければ、持っていれば置く。なければ作る)
    const table = this.nearbyEnchantingTable()
    if (!table) {
      if (inv.count('enchanting_table') > 0) return { label: 'エンチャント台を置く', run: () => this.placeEnchantingTable() }
      if (inv.count('book') > 0 && inv.count('obsidian') >= 4 && inv.count('diamond') >= 2) {
        const step = this.craftStep('enchanting_table')
        if (step && !step.blocked) return step
      }
      return why('エンチャント台がない')
    }

    // 着ている防具しか残っていなければ、先に脱ぐ(台の画面では防具を触れない)
    if (targets.every(t => t.type === 'armor')) {
      return { label: 'エンチャントのために防具を脱ぐ', run: () => inv.unequip(targets[0].slot) }
    }

    return {
      label: 'エンチャントする',
      run: () => {
        const opened = this.skills.openBlock(table, 'enchantment')
        if (!opened) return
        this.skills.runJob(opened.then(async ok => {
          if (!ok) return
          try {
            // 1回で1つ(レベルが減るので、次の判断で続ける)。防具は先に脱いである物
            const target = this.unenchanted().find(t => t.type === 'inventory')
            if (target) {
              const done = await inv.enchant(target, this.bot.xpLevel || 0)
              if (!done) this.enchantWaitUntil = Date.now() + 60000
              else this.bot.chatter.event('enchant')
            }
          } finally {
            inv.closeWindow()
          }
        }))
      }
    }
  }

  // 近くのエンチャント台(広く探すのは重いので、2秒に1回だけ探す)
  nearbyEnchantingTable() {
    if (!this.tableScan || this.bot.ticks - this.tableScan.tick > 40) {
      this.tableScan = { tick: this.bot.ticks, table: this.findBlockNear(this.bot.pos, 'enchanting_table', 64) }
    }
    const t = this.tableScan.table
    return t && this.world.getBlock(t.x, t.y, t.z)?.name === 'enchanting_table' ? t : null
  }

  // 砥石: 呪い付き・弱い素材のエンチャント付きの物から、エンチャントを落とす
  grindStep() {
    // 砥石の要求はまだ正しい形が分からず、送るとサーバーに切断される。GRIND=1 のときだけ試す
    if (!process.env.GRIND) return null
    const inv = this.inventory
    if (Date.now() < (this.grindWaitUntil || 0)) return null
    const slot = inv.slots.findIndex(item => item.network_id && inv.shouldGrind(item))
    if (slot < 0) return null

    if (!this.grindScan || this.bot.ticks - this.grindScan.tick > 40) {
      this.grindScan = { tick: this.bot.ticks, block: this.findBlockNear(this.bot.pos, 'grindstone', 32) }
    }
    const stone = this.grindScan.block && this.world.getBlock(this.grindScan.block.x, this.grindScan.block.y, this.grindScan.block.z)?.name === 'grindstone' ? this.grindScan.block : null
    if (!stone) {
      if (inv.count('grindstone') > 0) return { label: '砥石を置く', run: () => this.placeNear('grindstone') }
      const step = this.craftStep('grindstone')
      return step && !step.blocked && inv.canCraft('grindstone', { table: true }) ? step : null
    }

    return {
      label: '砥石でエンチャントを落とす',
      run: () => {
        const opened = this.skills.openBlock(stone, 'grindstone')
        if (!opened) return
        this.skills.runJob(opened.then(async ok => {
          if (!ok) return
          try {
            if (!(await inv.grind(slot))) this.grindWaitUntil = Date.now() + 60000
          } finally {
            inv.closeWindow()
          }
        }))
      }
    }
  }

  // エンチャント台を置く。本棚を周りに置けるよう、5x5 の平らな空き地(家の外)の真ん中に置く
  placeEnchantingTable() {
    const skills = this.skills
    if (!this.enchantSite || skills.isUnreachable(this.enchantSite)) this.enchantSite = this.findEnchantSite(this.home || this.bot.pos)
    const site = this.enchantSite
    if (!site) return this.placeNear('enchanting_table') // 平らな所がなければ、とりあえず近くに
    const result = skills.placeAt(site, 'enchanting_table')
    if (result === false) skills.markUnreachable(site, 60000)
    else if (result) result.then(ok => { if (ok) console.log(`📖 エンチャント台を置いた: ${site.x}, ${site.y}, ${site.z}`) })
  }

  // 真ん中から ±2 のマスが全部空いていて(2段)、下が固い所
  findEnchantSite(center) {
    const skills = this.skills
    const house = this.builder.house
    const inHouse = (x, z) => house && x >= house.x - 1 && x <= house.x + 7 && z >= house.z - 1 && z <= house.z + 7
    const cx = Math.floor(center.x)
    const cz = Math.floor(center.z)
    const best = []
    for (let r = 3; r <= 14; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
          const x = cx + dx
          const z = cz + dz
          const ground = this.builder.groundHeight(x, Math.floor(center.y) + 6, z)
          if (ground === null) continue
          let ok = true
          for (let ox = -2; ox <= 2 && ok; ox++) {
            for (let oz = -2; oz <= 2 && ok; oz++) {
              if (inHouse(x + ox, z + oz)) ok = false
              else if (!skills.isAir({ x: x + ox, y: ground, z: z + oz }) || !skills.isAir({ x: x + ox, y: ground + 1, z: z + oz })) ok = false
              else if (!skills.isSolid({ x: x + ox, y: ground - 1, z: z + oz })) ok = false
            }
          }
          if (ok) best.push({ x, y: ground, z })
        }
      }
      if (best.length) return best[0]
    }
    return null
  }

  // エンチャント台のまわり(±2 の輪)の本棚を置く場所。出入り口に1か所あける
  bookshelfSpots(table) {
    const spots = []
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== 2) continue
        if (dx === 0 && dz === 2) continue // 出入り口
        spots.push({ x: table.x + dx, y: table.y, z: table.z + dz })
      }
    }
    return spots
  }

  // あといくつ本棚がいるか(置いてある物を数えて、15個まで)
  bookshelvesNeeded() {
    const table = this.nearbyEnchantingTable()
    if (!table) return 0
    const placed = this.bookshelfSpots(table).filter(p => this.world.getBlock(p.x, p.y, p.z)?.name === 'bookshelf').length
    return Math.max(0, 15 - placed - this.inventory.count('bookshelf'))
  }

  // 本棚を用意して(作って)、エンチャント台のまわりに置く
  bookshelfStep() {
    const inv = this.inventory
    const table = this.nearbyEnchantingTable()
    if (!table) {
      // 台がなくて持っていれば、本棚を置ける平らな所に置く
      if (inv.count('enchanting_table') > 0 && inv.count('bookshelf') > 0) return { label: 'エンチャント台を置く', run: () => this.placeEnchantingTable() }
      return null
    }
    const skills = this.skills

    // 1. 持っている本棚を置く
    if (inv.count('bookshelf') > 0) {
      const spot = this.bookshelfSpots(table).find(p => skills.isAir(p) && !skills.isUnreachable(p))
      if (spot) {
        return {
          label: '本棚を置く',
          run: () => {
            const result = skills.placeAt(spot, 'bookshelf')
            if (result === false) skills.markUnreachable(spot, 60000)
            else if (result) result.then(ok => { if (ok) console.log('📚 本棚を置いた') })
          }
        }
      }
    }
    if (this.bookshelvesNeeded() === 0 || this.craftResting()) return null

    // 2. 作る: サトウキビ → 紙 → 本(紙3 + 革1) → 本棚(板材6 + 本3)
    if (inv.count('book') >= 3 && inv.count(isPlanks) >= 6) return this.craftStep('bookshelf')
    if (inv.count('paper') >= 3 && inv.count('leather') >= 1 && inv.count('book') < 3) return this.craftStep('book')
    if (inv.count('sugar_cane') >= 3 && inv.count('paper') < 3) return this.craftStep('paper')
    if (inv.count('book') >= 3 && inv.count(isPlanks) < 6) return this.obtain('planks', 6)

    // 3. サトウキビを刈る(根元は残して、また伸びるように)
    if (inv.count('sugar_cane') + inv.count('paper') < 9) {
      const [cane] = this.world.findBlocks(this.bot.pos, {
        radius: 24, below: 6, above: 6, limit: 1,
        match: (name, x, y, z) => name === 'reeds' && this.world.getBlock(x, y - 1, z)?.name === 'reeds' && !skills.isUnreachable({ x, y, z })
      })
      if (cane) return { label: 'サトウキビを刈る', run: () => skills.mine(cane) }
    }
    return null
  }

  // 家の中に家具を置く(作業台・かまど・チェスト・四隅のたいまつ)
  // 家は 7x7 で、中は (1〜5, 1〜5)。ドアは (3, 6) なので、(3, 5) と (3, 4) はあけておく
  interiorStep() {
    const builder = this.builder
    if (!builder.done || !builder.house) return null
    const c = builder.center()
    if (distance3(c, this.bot.pos) > 24 || !this.world.isLoaded(c.x, c.z)) return null

    const { x, y, z } = builder.house
    const LAYOUT = [
      { item: 'crafting_table', dx: 5, dz: 1 },
      { item: 'furnace', dx: 4, dz: 1 },
      { item: 'chest', dx: 5, dz: 3 },
      { item: 'torch', dx: 1, dz: 1 },
      { item: 'torch', dx: 1, dz: 5 },
      { item: 'torch', dx: 5, dz: 5 }
    ]
    const inv = this.inventory
    const skills = this.skills

    for (const { item, dx, dz } of LAYOUT) {
      const p = { x: x + dx, y, z: z + dz }
      const here = this.world.getBlock(p.x, p.y, p.z)?.name || ''
      if (here === item || (item === 'torch' && /torch/.test(here)) || (item === 'furnace' && here === 'lit_furnace')) continue
      if (!skills.isAir(p) || skills.isUnreachable(p)) continue // ベッドなど別の物がある
      // たいまつ以外は、家の中のどこかにもうあれば十分
      if (item !== 'torch' && builder.interior().some(q => {
        const n = this.world.getBlock(q.x, q.y, q.z)?.name
        return n === item || (item === 'furnace' && n === 'lit_furnace')
      })) continue

      // 持っていなければ作る(作業台・かまど)。たいまつ・チェストは別のところで作る
      if (inv.count(item) === 0) {
        if (item === 'crafting_table' || item === 'furnace') {
          const step = this.craftStep(item)
          if (step && !step.blocked) return step
        }
        continue
      }

      return {
        label: `家の中に ${item} を置く`,
        run: () => {
          if (!builder.isInside(skills.feet())) return skills.walkTo(c, 1)
          const result = skills.placeAt(p, item)
          if (result === false) skills.markUnreachable(p, 60000)
          else if (result) result.then(ok => { if (ok) { this.nearCache?.clear(); console.log(`🪑 家の中に ${item} を置いた`) } else skills.markUnreachable(p, 60000) })
        }
      }
    }
    return null
  }

  // 近くの溶岩(空気に接していて手が届く所)をブロックで埋める
  lavaStep() {
    const skills = this.skills
    if (!skills.hasBuildingBlocks()) return null
    if (!this.lavaScan || this.bot.ticks - this.lavaScan.tick > 10) {
      const f = skills.feet()
      const found = this.world.findBlocks(this.bot.pos, {
        radius: 5, below: 3, above: 2, limit: 8,
        match: (n, x, y, z) => /lava/.test(n) && !skills.isUnreachable({ x, y, z }) &&
          [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => skills.isAir({ x: x + dx, y: y + dy, z: z + dz }))
      })
      // 自分のいるマス(足・頭)には置けないので除く
      // 手が届く所だけ(埋めに行こうとして溶岩に近づかない)
      const eye = this.bot.eyePos()
      this.lavaScan = {
        tick: this.bot.ticks,
        cells: found.filter(p => !(p.x === f.x && p.z === f.z && (p.y === f.y || p.y === f.y + 1)) &&
          distance3(eye, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }) <= 4.3)
      }
    }
    const cell = this.lavaScan.cells[0]
    if (!cell) return null
    return {
      label: '溶岩を埋める',
      run: () => {
        const result = skills.placeAt(cell, skills.buildingBlock())
        if (result === false) skills.markUnreachable(cell, 30000)
        else if (result) result.then(ok => { if (ok) console.log('🧯 溶岩を埋めた') })
        this.lavaScan = null
      }
    }
  }

  // 探索で見つけた場所を記録する(5秒に1回、まわり24ブロック)
  discover() {
    if (this.bot.ticks % 100 !== 0) return
    this.discoveries = this.discoveries || []
    const MARKS = {
      bell: '村', mob_spawner: 'スポナー', end_portal_frame: '要塞(エンドポータル)', portal: 'ネザーポータル',
      budding_amethyst: '紫水晶の晶洞', prismarine: '海底神殿', sea_lantern: '海底神殿', bee_nest: '蜂の巣'
    }
    const found = this.world.findBlocks(this.bot.pos, { radius: 24, below: 8, above: 8, limit: 4, match: n => n in MARKS })
    for (const b of found) {
      const kind = MARKS[b.name]
      // 同じ種類が64ブロック以内にもう記録されていれば、同じ場所
      if (this.discoveries.some(d => d.kind === kind && Math.hypot(d.x - b.x, d.z - b.z) < 64)) continue
      this.discoveries.push({ kind, x: b.x, y: b.y, z: b.z, time: Date.now() })
      console.log(`🗺️ ${kind}を見つけた: ${b.x}, ${b.y}, ${b.z}`)
      if (!this.bot.quiet()) this.bot.say(`${kind}を見つけたよ! (${b.x}, ${b.y}, ${b.z})`)
      this.save()
    }
  }

  // 自分の家のまわり(仲間の拠点があることが多い)か、ほかのプレイヤーの近くか
  // (人の物・人の作った物かもしれないので、取ったり壊したりしない)
  nearSomeonesBase(p) {
    if (process.env.LOOT_ANYWHERE) return false // テスト用
    if (this.home && distance3(this.home, p) < 48) return true
    if (this.builder.house && distance3(this.builder.center(), p) < 48) return true
    for (const e of this.bot.entities.values()) {
      if (e.type === 'player' && distance3(e.pos, p) < 32) return true
    }
    return false
  }

  // スポナーを壊す(人の家・トラップの近くの物は壊さない)
  spawnerStep() {
    if (this.bestTier('pickaxe') < 1) return null
    const [spawner] = this.world.findBlocks(this.bot.pos, {
      radius: 16, below: 10, above: 10, limit: 1,
      match: (name, x, y, z) => name === 'mob_spawner' && !this.skills.isUnreachable({ x, y, z }) && !this.nearSomeonesBase({ x, y, z })
    })
    if (!spawner) return null
    return {
      label: 'スポナーを壊す',
      run: () => {
        if (this.skills.mine(spawner) === false) this.skills.markUnreachable(spawner, 120000)
      }
    }
  }

  // 地下の暗い所(近くにたいまつがない所)にたいまつを置く
  torchStep() {
    if (this.bot.dimension === 1) return null // ネザーは天井があるので「地下」に見えるが、たいまつはいらない
    if (this.inventory.count('torch') === 0 || !this.isUnderground()) return null
    if (!this.bot.body.onGround || Date.now() < this.torchWaitUntil) return null
    const f = this.skills.feet()
    const lit = this.world.findBlocks(f, {
      radius: 7, below: 4, above: 4, limit: 1,
      match: name => /torch|lantern|glowstone|shroomlight|lava|sea_lantern|campfire/.test(name)
    })
    if (lit.length > 0) return null

    // 足元のまわりで、空気で下が固い所
    const spot = [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]]
      .map(([dx, dz]) => ({ x: f.x + dx, y: f.y, z: f.z + dz }))
      .find(p => this.skills.isAir(p) && this.skills.isSolid({ x: p.x, y: p.y - 1, z: p.z }) && !this.skills.overlapsBody(p) && !this.skills.isUnreachable(p))
    if (!spot) return null

    return {
      label: 'たいまつを置く',
      run: () => {
        const result = this.skills.placeAt(spot, 'torch')
        if (result === false) {
          this.skills.markUnreachable(spot, 30000)
          this.torchWaitUntil = Date.now() + 3000
        } else if (result) {
          result.then(ok => {
            if (ok) console.log('🔥 たいまつを置いた')
            else this.torchWaitUntil = Date.now() + 3000
          })
        }
      }
    }
  }

  // 近くのチェスト・チェスト付きトロッコ(地下の物だけ)を開けて、中身を持ち物に入れる
  lootStep() {
    if (!this.lootEnabled || this.inventory.freeSlots() < 1) return null

    // 自分の家のまわり(仲間の拠点があることが多い)と、ほかのプレイヤーの近くは開けない
    const own = p => this.nearSomeonesBase(p)

    // 地下(洞窟・廃坑・ダンジョン)の物だけ。地上の家などのチェストは人の物かもしれない
    const [chest] = this.world.findBlocks(this.bot.pos, {
      radius: 16, below: 8, above: 8, limit: 1,
      match: (name, x, y, z) => /^(chest|trapped_chest)$/.test(name) &&
        !this.looted.has(`${x},${y},${z}`) && !this.skills.isUnreachable({ x, y, z }) && !own({ x, y, z }) &&
        this.isUnderground({ x, y: y - 1, z })
    })
    if (chest) {
      return {
        label: 'チェストを開けて物を取る',
        run: () => {
          const opened = this.skills.openBlock(chest, 'container')
          if (!opened) return
          this.skills.runJob(opened.then(ok => {
            this.looted.add(`${chest.x},${chest.y},${chest.z}`)
            return ok && this.takeAll('チェスト')
          }))
        }
      }
    }

    // チェスト付き・ホッパー付きトロッコ(廃坑によくある)
    const CARTS = { chest_minecart: 'minecart_chest', hopper_minecart: 'minecart_hopper' }
    const cart = this.bot.nearestEntity(e =>
      e.name in CARTS && !this.looted.has('cart:' + e.id) && !own(e.pos) &&
      (process.env.LOOT_ANYWHERE || this.isUnderground({ x: Math.floor(e.pos.x), y: Math.floor(e.pos.y) - 1, z: Math.floor(e.pos.z) })), 16)
    if (cart) {
      return {
        label: 'トロッコから物を取る',
        run: () => {
          const opened = this.skills.openEntity(cart, CARTS[cart.name])
          if (opened === false) return this.looted.add('cart:' + cart.id) // たどり着けない
          if (!opened) return
          this.skills.runJob(opened.then(ok => {
            this.looted.add('cart:' + cart.id)
            return ok && this.takeAll(cart.name === 'hopper_minecart' ? 'ホッパー付きトロッコ' : 'チェスト付きトロッコ')
          }))
        }
      }
    }

    return null
  }

  // 開いている箱の中身を、持ち物に入るだけ全部取る
  async takeAll(label) {
    const inv = this.inventory
    try {
      const slotType = inv.containerSlotType()
      if (process.env.DEBUG) console.log(`[debug] ${label}の中身(${inv.container.length}): ` + inv.container.map((it, i) => it?.network_id ? `${i}:${inv.name(it)}x${it.count}` : null).filter(Boolean).join(' ') + ` 空き=${inv.freeSlots()}`)
      const names = []
      let taken = 0
      for (let i = 0; i < inv.container.length; i++) {
        const item = inv.container[i]
        if (!item || !item.network_id) continue
        if (inv.freeSlots() === 0) break
        const name = inv.name(item)
        const got = await inv.withdraw(slotType, i, item.count)
        if (got > 0) {
          taken += got
          names.push(`${name}x${got}`)
        }
      }
      console.log(`🎁 ${label}から ${taken} 個取った: ${names.join(' ') || '(空)'}`)
    } finally {
      inv.closeWindow()
    }
  }

  // しまっていい分(スロットと個数)
  surplusSlots() {
    const inv = this.inventory
    const kept = {}
    const result = []

    // 道具は種類ごとに一番いい物だけ持つ(古いツルハシなどはしまう)
    const bestTool = {}
    inv.slots.forEach((item, index) => {
      const info = toolInfo(inv.name(item))
      if (!info) return
      const best = bestTool[info.type]
      if (best === undefined || tierLevel(inv.name(item)) > tierLevel(inv.name(inv.slots[best]))) bestTool[info.type] = index
    })

    inv.slots.forEach((item, index) => {
      const name = inv.name(item)
      if (!name || this.getter?.keeps(name)) return
      if (toolInfo(name)) {
        if (bestTool[toolInfo(name).type] !== index) result.push({ index, count: item.count })
        return
      }
      // 防具: 着ている物より良ければ(これから着るので)持つ。それ以外はしまう
      const piece = /_(helmet|chestplate|leggings|boots)$/.exec(name)
      if (piece) {
        const worn = inv.armor.map(a => inv.name(a)).find(n => n && n.endsWith(piece[0]))
        if (worn && inv.armorScore(item) <= inv.armorScore(inv.armor.find(a => inv.name(a) === worn))) result.push({ index, count: item.count })
        return
      }
      if (/^(shield|bow|crossbow|trident|mace|arrow|torch|bucket|water_bucket|lava_bucket|shears|flint_and_steel|ender_pearl|golden_apple|enchanted_golden_apple|totem_of_undying|experience_bottle|end_crystal|obsidian|respawn_anchor|glowstone|elytra|firework_rocket)$/.test(name)) return
      if (name in FOODS) return

      // 丸太・板材は種類をまとめて数える(木の種類が違っても同じように使える)
      const group = isLog(name) ? 'log' : isPlanks(name) ? 'planks' : name
      // KEEP にない物は全部しまう(銅・レールなど、使わない物を持ち歩かない)
      const keep = group === 'log' ? 16 : group === 'planks' ? 32 : KEEP[name] ?? 0
      const already = kept[group] || 0
      const room = Math.max(0, keep - already)
      kept[group] = already + Math.min(room, item.count)

      if (item.count > room) result.push({ index, count: item.count - room })
    })

    return result
  }

  dropJunkStep() {
    const inv = this.inventory
    const now = Date.now()
    const junk = inv.slots.findIndex(item => this.isJunk(inv.name(item)) && (this.lastDropped.get(inv.name(item)) || 0) + 20000 < now)
    if (junk < 0) return null
    this.lastDropped.set(inv.name(inv.slots[junk]), now)
    return { label: 'いらない物を捨てる', run: () => this.skills.runJob(inv.dropSlot(junk)) }
  }

  // 家に戻れないときは、余った安い石などを捨てる
  dropCheapStep() {
    const now = Date.now()
    const cheap = this.surplusSlots().filter(({ index }) => {
      const name = this.inventory.name(this.inventory.slots[index]) || ''
      return CHEAP.test(name) && (this.lastDropped.get(name) || 0) + 20000 < now
    })
    if (cheap.length === 0) return null
    const { index, count } = cheap[0]
    this.lastDropped.set(this.inventory.name(this.inventory.slots[index]), now)
    return { label: '余った石を捨てる', run: () => this.skills.runJob(this.inventory.dropSlot(index, count)) }
  }

  // 空きがどうしても要るとき(装備を作る)の最後の手段: 大事でない物を1山捨てる(安い物から)
  makeRoomStep() {
    const inv = this.inventory
    const keep = /_(pickaxe|sword|axe|shovel|hoe|helmet|chestplate|leggings|boots)$|diamond|iron_ingot|raw_iron|gold|emerald|netherite|lapis|_log$|_planks$|^stick$|crafting_table|torch|_bed$|^bed$|shield|^bow$|arrow|totem|golden_apple|ender_pearl|elytra|firework|obsidian|book|chest$/
    const now = Date.now()
    const candidates = inv.slots.map((item, index) => ({ name: inv.name(item), index }))
      .filter(({ name }) => name && !keep.test(name) && !this.getter?.keeps(name) && !(name in FOODS) && (this.lastDropped.get(name) || 0) + 5000 < now)
    if (candidates.length === 0) return null
    const pick = candidates.find(({ name }) => CHEAP.test(name)) || candidates[0]
    this.lastDropped.set(pick.name, now)
    return { label: `空きを作るために ${pick.name} を捨てる`, run: () => this.skills.runJob(inv.dropSlot(pick.index)) }
  }

  isCheap(name) {
    return CHEAP.test(name || '') && !this.getter?.keeps(name)
  }

  isJunk(name) {
    return JUNK.test(name || '') && !this.getter?.keeps(name)
  }

  // ==========================================================
  // 頼まれた仕事(commands.js から)
  // ==========================================================

  requestStep() {
    const request = this.request
    const inv = this.inventory

    // 終わったら、待っている次の頼み(!作って を続けて頼まれたとき)に移る
    const finish = message => {
      this.bot.say(message)
      this.request = this.requestQueue?.shift() || null
      return null
    }

    if (request.kind === 'stash') {
      const step = this.stashStep(request)
      if (!step) return finish(`${request.label} 終わりました。チェストに入れました`)
      return step
    }

    // 材料をたどって手に入れる(!get)
    if (request.kind === 'get') {
      if (this.bot.isCreative?.() && inv.count(request.item) < request.amount) {
        const supply = inv.count(request.item) === 0 ? this.creativeSupplyStep([request.item]) : null
        if (supply) return supply
        request.result = inv.count(request.item) > 0 || 'クリエイティブの持ち物にありません'
        this.request = this.requestQueue?.shift() || null
        return null
      }
      const step = this.getter.step(request.item, request.amount)
      if (step.done || step.failed) {
        request.result = step.done || step.failed
        this.request = this.requestQueue?.shift() || null
        return null
      }
      return step.blocked ? null : step
    }

    // 整地は数でなく、範囲が終わったら完了
    if (request.kind === 'flatten') {
      const step = this.work.requestedFlattenStep(request)
      if (!step) return finish(`${request.label} 終わりました`)
      return step
    }

    const have = {
      wood: () => inv.count(isLog),
      stone: () => inv.count(isStone),
      iron: () => inv.count('raw_iron') + inv.count('iron_ingot'),
      coal: () => inv.count(isFuel),
      diamond: () => inv.count('diamond'),
      food: () => this.foodCount(),
      craft: () => inv.count(request.item)
    }[request.kind]

    if (!have) return finish('その仕事はわかりません')
    if (have() >= request.amount) {
      // 集めたらチェストに入れる(!集めて … チェスト)
      if (request.chest) {
        this.request = { kind: 'stash', what: request.kind, spot: request.chest, label: request.label }
        return this.stashStep(this.request)
      }
      return finish(`${request.label} 終わりました(${have()}個)`)
    }

    let step = null
    switch (request.kind) {
      case 'wood': step = this.gatherWoodStep(); break
      case 'stone': step = this.obtain('stone', request.amount); break
      case 'iron': step = this.mineOreStep(['iron_ore', 'deepslate_iron_ore'], request.amount, '鉄'); break
      case 'coal': step = this.mineOreStep(['coal_ore', 'deepslate_coal_ore'], request.amount, '石炭'); break
      case 'diamond': step = this.mineOreStep(['diamond_ore', 'deepslate_diamond_ore'], request.amount, 'ダイヤ'); break
      case 'food': step = this.isUnderground() ? { label: '食べ物を探しに地上へ出る', run: () => this.skills.surfaceStep() } : { label: '食べ物を探す', run: () => this.skills.exploreStep() }; break
      case 'craft': step = this.craftStep(request.item); break
    }

    // 道具が足りずに今はできない仕事は、基本の道具作りを先にする
    if (!step || step.blocked) return null
    return step
  }

  // ==========================================================
  // 持ち物の確認
  // ==========================================================

  bestTier(type) {
    let best = 0
    for (const item of this.inventory.slots) {
      const name = this.inventory.name(item)
      if (toolInfo(name)?.type === type) best = Math.max(best, tierLevel(name))
    }
    return best
  }

  // 持っている鉄インゴット・ダイヤだけで作れる装備(良い物から)。材料を集めに行く必要があるものは選ばない
  // (棒・作業台は木があればすぐ作れるので、足りなくても選ぶ)
  //   quickOnly: 木を切りに行くなどの寄り道がいるときは選ばない(作業台・棒・作る、だけのとき)
  readyGearStep({ quickOnly = false } = {}) {
    const inv = this.inventory
    const have = { iron: inv.count('iron_ingot'), diamond: inv.count('diamond') }
    if (have.iron < 2 && have.diamond < 2) return null
    const goals = []
    for (const [metal, armorLevel, toolLevel] of [['diamond', 5, TIER_LEVEL.diamond], ['iron', 4, TIER_LEVEL.iron]]) {
      if (this.bestTier('sword') < toolLevel) goals.push(metal + '_sword')
      if (this.bestTier('pickaxe') < toolLevel) goals.push(metal + '_pickaxe')
      for (const piece of ['chestplate', 'leggings', 'helmet', 'boots']) {
        if (this.armorTier(piece) < armorLevel) goals.push(metal + '_' + piece)
      }
    }
    for (const goal of goals) {
      const need = RECIPES[goal]
      const metal = need.diamond ? 'diamond' : 'iron'
      if (have[metal] < need[metal]) continue
      // 持ち物がいっぱいだと作った物を受け取れない(クラフトが失敗し続ける)ので、先にいらない物を捨てる
      // (材料を作業台に移す間に空きが埋まることがあるので2つ。クラフトが「いっぱい」で失敗したあとも)
      if (inv.freeSlots() < 2 || Date.now() - (inv.fullCraftAt || 0) < 30000) {
        const room = this.dropJunkStep() || this.dropCheapStep() || this.makeRoomStep()
        if (room) return room
      }
      const step = this.craftStep(goal)
      if (!step || step.blocked) continue
      if (quickOnly && step.label !== `${goal} を作る`) continue
      return step
    }
    return null
  }

  // 防具の強さ(着ている物と持っている物の良い方。鉄 = 4)
  armorTier(piece) {
    const inv = this.inventory
    const materials = { leather: 1, golden: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6 }
    let best = 0
    for (const item of [...inv.armor, ...inv.slots]) {
      const name = inv.name(item)
      if (!name || !name.endsWith('_' + piece)) continue
      best = Math.max(best, materials[name.split('_')[0]] || 0)
    }
    return best
  }

  foodCount() {
    return this.inventory.slots.reduce((sum, item) => sum + (this.inventory.name(item) in FOODS ? item.count : 0), 0)
  }
}

module.exports = { Survival, RECIPES }
