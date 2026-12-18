// ============================================================
// 基本動作(スキル)
//
// 掘る・置く・ブロックをクリックする・向く・道を掘って進む など、
// サバイバルの判断(survival.js)から使う道具箱。
//
// どれも「毎tick呼ばれる」前提で、少しずつ進める。
// ============================================================

// 道具の素材ごとの採掘速度と強さ
const TIER_SPEED = { wooden: 2, stone: 4, copper: 5, iron: 6, diamond: 8, netherite: 9, golden: 12 }
const TIER_LEVEL = { wooden: 1, golden: 1, stone: 2, copper: 2, iron: 3, diamond: 4, netherite: 5 }

const REACH = 4.5 // ブロックに手が届く距離(目から)

const LIQUID = /water|lava|bubble_column/
const LAVA = /lava/
const FALLING = /^(sand|red_sand|gravel|.*concrete_powder)$/
// 自然にできるブロック(通り道として掘っていい)
const NATURAL = /^(stone|mossy_cobblestone|dirt|coarse_dirt|rooted_dirt|grass_block|grass_path|podzol|mycelium|mud|clay|sand|red_sand|sandstone|red_sandstone|gravel|granite|diorite|andesite|tuff|calcite|dripstone_block|pointed_dripstone|deepslate|smooth_basalt|basalt|blackstone|netherrack|soul_sand|soul_soil|end_stone|obsidian|snow|snow_layer|ice|packed_ice|moss_block|moss_carpet|glow_lichen|vine|short_grass|tall_grass|fern|large_fern|dead_bush|bamboo|bamboo_sapling|sugar_cane|.*_leaves|.*_ore|(?!.*glazed).*terracotta|amethyst_block|budding_amethyst|magma|infested_.*)$/

// 置いて足場や壁にしていいブロック
const BUILDING_BLOCKS = ['cobblestone', 'dirt', 'cobbled_deepslate', 'stone', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'blackstone', 'sandstone']

// 面の番号: 0=下 1=上 2=北(-z) 3=南(+z) 4=西(-x) 5=東(+x)
const FACE_DIRS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]

function toolInfo(name) {
  const match = /^([a-z]+)_(pickaxe|axe|shovel|hoe|sword)$/.exec(name || '')
  if (!match || !(match[1] in TIER_SPEED)) return null
  return { tier: match[1], type: match[2] }
}

function tierLevel(name) {
  const info = toolInfo(name)
  return info ? TIER_LEVEL[info.tier] : 0
}

function blockKey(p) {
  return `${p.x},${p.y},${p.z}`
}

// 掘ってはいけない場所(bot.conf / 環境変数 NO_DIG="x,z,半径;x,z,半径")
const NO_DIG = (process.env.NO_DIG || '').split(';').map(z => z.split(',').map(Number)).filter(z => z.length === 3 && z.every(Number.isFinite)).map(([x, z, r]) => ({ x, z, r }))
const isTeamName = (bot, name) => !!bot.team?.members?.includes(name)

class Skills {
  constructor(bot) {
    this.bot = bot
    this.reset()
  }

  reset() {
    this.dig = null // 掘っている途中のブロック
    this.job = null // 時間のかかる処理(クラフト・設置など)の Promise
    this.unreachable = new Map() // ブロック -> この時刻まで狙わない
    this.placedByMe = this.placedByMe || new Set() // 自分で置いたブロック(掘ってもいい)
    this.lastTick = 0
    this.goal = null
    this.explore = null
    this.pillar = null
  }

  get world() {
    return this.bot.world
  }

  get inventory() {
    return this.bot.inventory
  }

  feet() {
    const p = this.bot.pos
    return { x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) }
  }

  // 毎tick最初に呼ぶ。中断されていたら掘りかけをやめる
  beginTick() {
    if (this.bot.ticks - this.lastTick > 1) this.dig = null
    this.lastTick = this.bot.ticks
  }

  busy() {
    if (this.inventory.locked || this.job !== null) return true
    return this.dig !== null && this.bot.ticks - this.lastTick <= 1
  }

  // 時間のかかる処理を走らせる(終わるまで他のことをしない)
  runJob(promise) {
    this.job = promise
    promise
      .catch(err => console.log('⚠️ エラー:', err.message))
      // 入れ子(openBlock の後に続きの job)のとき、先に終わった方が後の job を消さない
      .finally(() => { if (this.job === promise) this.job = null })
    return promise
  }

  // ==========================================================
  // ブロックの判定
  // ==========================================================

  block(p) {
    return this.world.getBlock(p.x, p.y, p.z)
  }

  isAir(p) {
    const block = this.block(p)
    return block !== null && block.boxes.length === 0 && !LIQUID.test(block.name)
  }

  isSolid(p) {
    return this.world.isSolid(p.x, p.y, p.z)
  }

  isLiquid(p) {
    const block = this.block(p)
    return block !== null && LIQUID.test(block.name)
  }

  // 空気に接している(=見える)か
  isExposed(p) {
    for (const [dx, dy, dz] of FACE_DIRS) {
      if (this.isAir({ x: p.x + dx, y: p.y + dy, z: p.z + dz })) return true
    }
    return false
  }

  // 通り道として壊していいブロック(自然のもの + 自分の足場に使う丸石・土)
  // 人が建てた物(板材・ガラス・ドア・チェストなど)は壊さない
  isNatural(p) {
    const name = this.block(p)?.name || ''
    if (NATURAL.test(name)) return true
    // ベッドウォーズの試合中は、自分のベッド以外は何でも壊してよい(相手のベッドを守る羊毛など)
    if (this.bot.bedwars?.active) return !this.bot.isOwnBed?.(p)
    // 真上の丸石・土(自分の穴のふたなど)は、閉じ込められないように掘っていい
    const f = this.feet()
    if (p.x === f.x && p.z === f.z && p.y > f.y && p.y <= f.y + 4 && /^(cobblestone|cobbled_deepslate|dirt)$/.test(name)) return true
    // 自分で置いたブロック(穴のふた・足場など)は掘っていい。ただし自分の家の壁・屋根は除く
    if (this.placedByMe.has(blockKey(p))) {
      const builder = this.bot.survival?.builder
      const house = builder?.house
      const inHouse = house && p.x >= house.x && p.x < house.x + 7 && p.z >= house.z && p.z < house.z + 7 && p.y >= house.y && p.y <= house.y + 3
      return !inHouse
    }
    return false
  }

  // 道を作るために掘ってはいけない所か
  //   - 人(仲間でないプレイヤー)のすぐ近く(10ブロック)
  //   - 仲間の家のまわり(12ブロック。庭や畑の土も掘らない)
  //   - bot.conf の NO_DIG="x,z,半径;x,z,半径" で決めた場所(スポーン地点・人の村など)
  // サーバーに「ここは○○さんの保護です」と言われた所(ほかの人の土地)か
  inClaim(p) {
    const bot = this.bot
    const now = Date.now()
    return (bot.claimZones || []).some(zone => zone.until > now && (zone.dimension ?? 0) === (bot.dimension || 0) && Math.hypot(p.x + 0.5 - zone.x, p.z + 0.5 - zone.z) <= zone.r)
  }

  isProtected(p) {
    const bot = this.bot
    if (bot.bedwars?.active) return !!bot.isOwnBed?.(p) // ベッドウォーズ中は、自分のベッドだけ守る
    for (const zone of NO_DIG) {
      if (Math.hypot(p.x + 0.5 - zone.x, p.z + 0.5 - zone.z) <= zone.r) return true
    }
    if (this.inClaim(p)) return true
    for (const e of bot.entities?.values?.() || []) {
      // (チャットを記録するだけの ChatLog は、建物を持たないので気にしない。
      //  持ち主のそばも掘ってよい(自分のワールドで持ち主のそばにいると、穴から出る階段も掘れなかった)。
      //  人が置いたブロックは isNatural で別に守っている)
      if (e.type === 'player' && !isTeamName(bot, e.name) && e.name !== (process.env.CHATLOG_NAME || 'ChatLog') && !bot.owners?.includes(e.name) && distance3(e.pos, p) < 10) return true
    }
    for (const mate of bot.team?.mates?.values?.() || []) {
      const h = mate.home
      // (家と同じくらいの高さだけ。家の真下の地下を掘っても家は壊れない)
      if (h && (mate.dimension || 0) === (bot.dimension || 0) && Math.hypot(p.x - h.x, p.z - h.z) < 12 && Math.abs(p.y - h.y) <= 6) return true
    }
    return false
  }

  // 掘ると水や溶岩が流れてくる・上から砂利が落ちてくるか
  // ほかのプレイヤーがこのブロックの上(1〜2段上)に立っている(掘ると落としてしまう)。
  // entity.pos は足もと。体の幅(0.3)の分、隣のブロックにかかっていても数える
  playerStandsOn(p) {
    for (const e of this.bot.entities.values()) {
      if (e.type !== 'player' || !e.pos) continue
      const fy = Math.floor(e.pos.y + 0.01)
      if (fy < p.y + 1 || fy > p.y + 2) continue
      if (Math.abs(e.pos.x - (p.x + 0.5)) < 0.8 && Math.abs(e.pos.z - (p.z + 0.5)) < 0.8) return true
    }
    return false
  }

  isDangerousToDig(p) {
    for (const [dx, dy, dz] of FACE_DIRS) {
      const block = this.block({ x: p.x + dx, y: p.y + dy, z: p.z + dz })
      if (block && LIQUID.test(block.name)) return true
    }
    // 上の砂利・砂は落ちてくるので掘らない。ただし地上へ出たいのに砂利で止まっているときは、落ちてきた分もまた掘る
    const above = this.block({ x: p.x, y: p.y + 1, z: p.z })
    if (above && FALLING.test(above.name) && Date.now() >= (this.allowFallingUntil || 0)) return true
    // 人が上に立っているブロック(持ち主の足場など)は掘らない
    if (this.playerStandsOn(p)) return true
    const name = this.block(p)?.name
    return name === 'bedrock' || name === 'barrier'
  }

  // ==========================================================
  // 視点
  // ==========================================================

  // そっちを向く。サーバーに送った向きでも合っていれば true
  // (ブロック操作は送った向きで判定されるので、回し終わるまで待つ)
  aimAt(point) {
    const bot = this.bot
    const eye = bot.eyePos()
    const horizontal = Math.hypot(point.x - eye.x, point.z - eye.z)

    bot.wantYaw = yawTo(eye, point)
    bot.wantPitch = -Math.atan2(point.y - eye.y, horizontal) * 180 / Math.PI

    const ok = (yaw, pitch) => Math.abs(wrapDegrees(bot.wantYaw - yaw)) < 10 && Math.abs(bot.wantPitch - pitch) < 10
    return ok(bot.yaw, bot.pitch) && ok(bot.sentYaw, bot.sentPitch)
  }

  // ブロックに手が届いて、間に邪魔なブロックがないか
  canReach(p) {
    const eye = this.bot.eyePos()
    const center = { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }
    const distance = distance3(eye, center)
    if (distance > REACH) return false

    const steps = Math.ceil(distance / 0.2)
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      const x = Math.floor(eye.x + (center.x - eye.x) * t)
      const y = Math.floor(eye.y + (center.y - eye.y) * t)
      const z = Math.floor(eye.z + (center.z - eye.z) * t)
      if (x === p.x && y === p.y && z === p.z) return true
      if (this.world.isSolid(x, y, z)) return false
    }
    return true
  }

  // 目から見て、ブロックのどの面を叩くか
  faceToward(p) {
    const eye = this.bot.eyePos()
    const dx = eye.x - (p.x + 0.5)
    const dy = eye.y - (p.y + 0.5)
    const dz = eye.z - (p.z + 0.5)
    const ax = Math.abs(dx)
    const ay = Math.abs(dy)
    const az = Math.abs(dz)

    if (ay >= ax && ay >= az) return dy > 0 ? 1 : 0
    if (ax >= az) return dx > 0 ? 5 : 4
    return dz > 0 ? 3 : 2
  }

  // ==========================================================
  // 掘る
  // ==========================================================

  // 掘り始める(以後は continueDig を毎tick)
  startDig(p) {
    const block = this.block(p)
    if (!block || block.name === 'air') return // もう壊れている
    // ほかの人の土地は掘らない(そこの木・鉱石は、しばらく行けない物にして、別の所を探す)
    if (this.inClaim(p)) { this.markUnreachable(p, 3600000); return }
    this.lastTarget = { x: p.x, y: p.y, z: p.z }
    this.bot.path = null
    this.dig = { pos: { x: p.x, y: p.y, z: p.z }, name: block.name, ticks: -1, need: 0, retries: 0, waitTicks: 0 }
  }

  // 掘っている途中なら進める。掘っていれば true
  continueDig() {
    if (!this.dig) return false

    const bot = this.bot
    const dig = this.dig
    const { pos } = dig
    const block = this.block(pos)

    // もう壊れた
    if (!block || (block.name !== dig.name && (block.boxes.length === 0 || LIQUID.test(block.name)))) {
      this.lastProgress = bot.ticks // 作業が進んだ(見張り用)
      this.dig = null
      return false
    }

    const center = { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }
    if (distance3(bot.eyePos(), center) > REACH + 0.5) {
      this.dig = null
      return false
    }

    if (dig.ticks < 0) {
      // 準備(着地・持ち替え・向き)に2秒以上かかったら諦める
      // (ベッドの上などで、着地したことにならず永遠に待つことがある)
      dig.prep = (dig.prep || 0) + 1
      if (dig.prep > 40) {
        if (process.env.DEBUG) console.log(`[debug] 掘る準備ができない: ${block.name} ground=${bot.body.onGround}`)
        this.markUnreachable(pos, 20000)
        this.dig = null
        return false
      }
      // 空中だと掘るのが5倍遅いので、着地を待つ
      if (!bot.body.onGround && !bot.body.inWater) return true
      if (!this.holdToolFor(block.name)) return true
      if (!this.aimAt(center)) return true

      dig.face = this.faceToward(pos)
      dig.need = this.breakTicks(block.name) + 1
      dig.ticks = 0

      if (!isFinite(dig.need) || dig.need > 600) {
        console.log('🚫 壊せない:', block.name)
        this.markUnreachable(pos)
        this.dig = null
        return false
      }

      bot.blockActions.push({ action: 'start_break', position: pos, face: dig.face })
      this.legacyBreak('start_break', pos, dig.face)
      bot.swingArm()
      return true
    }

    this.aimAt(center)

    // 壊したと伝えた後: サーバーの返事待ち
    if (dig.ticks >= dig.need) {
      if (++dig.waitTicks > 10) {
        // まだ残っている = 早すぎた。少し長めにやり直す
        if (++dig.retries > 2) {
          console.log('⚠️ 壊せなかった:', block.name)
          this.markUnreachable(pos)
          this.dig = null
          return false
        }
        dig.need = Math.ceil(dig.need * 1.4)
        dig.ticks = 0
        dig.waitTicks = 0
        bot.blockActions.push({ action: 'start_break', position: pos, face: dig.face })
        this.legacyBreak('start_break', pos, dig.face)
      }
      return true
    }

    dig.ticks++
    if (dig.ticks % 4 === 0) bot.swingArm()

    // 掘り続けは continue_break(27 = BLOCK_CONTINUE_DESTROY、今のバニラのクライアントと同じ)。
    // 古い crack_break(18)は BDS なら通るが、Geyser は「Invalid block breaking action received!」で蹴る
    bot.blockActions.push({ action: dig.ticks >= dig.need ? 'predict_break' : 'continue_break', position: pos, face: dig.face })
    if (dig.ticks >= dig.need) this.legacyBreak('break', pos, dig.face)
    return true
  }

  // ブロックを壊すのをクライアントが決めるサーバー(start_game の server_authoritative_block_breaking が false。
  // 1.20 までの BDS の既定)では、入力の印(block_actions)を見ないので、昔のやり方で伝える:
  // 掘り始め・やめは player_action、壊し終わりは inventory_transaction の break_block
  // (1.20.81 の BDS で、何も壊せなかった)
  legacyBreak(what, pos, face) {
    const bot = this.bot
    if (bot.serverAuthBreaking !== false) return
    const action = (name) => bot.client.queue('player_action', {
      runtime_entity_id: BigInt(bot.runtimeId), action: name, position: pos, result_position: pos, face
    })
    if (what === 'start_break') return action('start_break')
    bot.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'break_block',
          trigger_type: 'player_input',
          block_position: pos,
          face,
          hotbar_slot: this.inventory.selected,
          hand: 'main_hand',
          held_item: this.inventory.held(),
          player_pos: bot.eyePos(),
          click_pos: { x: 0, y: 0, z: 0 },
          block_runtime_id: (this.world.getHash(pos.x, pos.y, pos.z) || 0) >>> 0,
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
    action('stop_break')
  }

  // ブロックに合った一番いい道具を持つ。持てたら true
  holdToolFor(blockName) {
    const type = this.toolTypeFor(blockName)
    const inv = this.inventory

    if (!type) return true
    const slot = inv.findBestTool(type, tierLevel)
    if (slot < 0 || slot === inv.selected) return true
    if (inv.isBusy()) return false

    return inv.hold(slot)
  }

  toolTypeFor(blockName) {
    const material = this.bot.registry.blocksByName[blockName]?.material || ''
    if (material.includes('incorrect_for_')) return 'pickaxe'
    const match = /mineable\/(pickaxe|axe|shovel|hoe)/.exec(material)
    return match ? match[1] : null
  }

  // 必要なツルハシの強さ(0 = 素手でも取れる)
  // 統合版の harvestTools は「壊したときにアイテムが取れる道具のアイテムID」の一覧。
  // その中でいちばん弱い道具の強さが、必要な強さ(例: 黒曜石=ダイヤ4、ダイヤ鉱石=鉄3、鉄鉱石=石2、石=木1)。
  // (前は Java 版の material 文字列(incorrect_for_○_tool)を見ていたが、統合版のデータには無く、
  //  いつも 1 になっていた。木のツルハシで黒曜石やダイヤ鉱石を掘ろうとして、何も取れていなかった)
  requiredLevel(blockName) {
    const block = this.bot.registry.blocksByName[blockName]
    if (!block || !block.harvestTools) return 0
    let min = Infinity
    for (const id of Object.keys(block.harvestTools)) {
      const lvl = this.toolLevelById(Number(id))
      if (lvl && lvl < min) min = lvl
    }
    return Number.isFinite(min) ? min : 1
  }

  // 道具のアイテムID → 強さ(TIER_LEVEL)。registry から1回だけ作って覚える
  toolLevelById(id) {
    if (!this._toolLevels) {
      this._toolLevels = {}
      const reg = this.bot.registry
      for (const tier in TIER_LEVEL) {
        for (const type of ['pickaxe', 'axe', 'shovel', 'hoe', 'sword']) {
          const item = reg.itemsByName?.[`${tier}_${type}`]
          if (item) this._toolLevels[item.id] = TIER_LEVEL[tier]
        }
      }
    }
    return this._toolLevels[id] || 0
  }

  // 今持っている道具で、壊したときにアイテムが取れるか
  canHarvest(blockName) {
    const need = this.requiredLevel(blockName)
    if (need === 0) return true
    const type = this.toolTypeFor(blockName)
    const slot = this.inventory.findBestTool(type || 'pickaxe', tierLevel)
    return slot >= 0 && tierLevel(this.inventory.name(this.inventory.slots[slot])) >= need
  }

  // 壊すのにかかる tick 数(プレイヤーと同じ計算)
  breakTicks(blockName) {
    const bot = this.bot
    const block = bot.registry.blocksByName[blockName]
    if (!block) return 20

    const hardness = block.hardness
    if (hardness < 0) return Infinity
    if (hardness === 0) return 1

    const tool = toolInfo(this.inventory.name(this.inventory.held()))
    const correct = tool && tool.type === this.toolTypeFor(blockName)
    const need = this.requiredLevel(blockName)
    const harvest = need === 0 || (correct && TIER_LEVEL[tool.tier] >= need)

    let speed = correct ? TIER_SPEED[tool.tier] : 1
    if (!bot.body.onGround) speed /= 5
    if (bot.body.inWater) speed /= 5

    const damage = speed / hardness / (harvest ? 30 : 100)
    if (damage >= 1) return 1
    return Math.ceil(1 / damage)
  }

  // 届けば掘り始める、届かなければ近づく
  mine(p) {
    if (this.canReach(p)) {
      this.startDig(p)
      return true
    }
    // すぐそばなのに間に邪魔なブロックがある: それを掘って鉱石まで進む
    const blocker = this.blockerTo(p)
    if (blocker && this.isNatural(blocker) && !this.isDangerousToDig(blocker) && !this.isUnreachable(blocker)) {
      this.startDig(blocker)
      return true
    }
    return this.walkTo(p, 2.5)
  }

  // 目から p までの間で最初にぶつかるブロック(手が届く距離のときだけ)
  blockerTo(p) {
    const eye = this.bot.eyePos()
    const center = { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }
    const distance = distance3(eye, center)
    if (distance > REACH) return null

    const steps = Math.ceil(distance / 0.2)
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      const q = {
        x: Math.floor(eye.x + (center.x - eye.x) * t),
        y: Math.floor(eye.y + (center.y - eye.y) * t),
        z: Math.floor(eye.z + (center.z - eye.z) * t)
      }
      if (q.x === p.x && q.y === p.y && q.z === p.z) return null
      if (this.world.isSolid(q.x, q.y, q.z)) return q
    }
    return null
  }

  // ==========================================================
  // クリック(設置・開く・寝る)
  // ==========================================================

  clickBlock(position, face, clickPos) {
    const bot = this.bot
    const inv = this.inventory

    bot.swingArm()
    bot.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'click_block',
          trigger_type: 'player_input',
          block_position: position,
          face,
          hotbar_slot: inv.selected,
          hand: 'main_hand',
          held_item: inv.held(),
          player_pos: bot.eyePos(),
          click_pos: clickPos || { x: 0.5, y: face === 1 ? 1 : face === 0 ? 0 : 0.5, z: 0.5 },
          block_runtime_id: (this.world.getHash(position.x, position.y, position.z) || 0) >>> 0,
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
  }

  // 箱・かまど・作業台などを開く。開けたら true(Promise)
  openBlock(p, windowType) {
    const bot = this.bot
    const center = { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }

    if (distance3(bot.eyePos(), center) > REACH - 0.3) {
      this.walkTo(p, 2)
      return null
    }
    if (!this.aimAt(center)) return null

    return this.runJob((async () => {
      if (this.inventory.window) this.inventory.closeWindow()
      // 別の画面を閉じた直後に開くと、サーバーが前の画面のつもりでいて
      // 作業台のクラフトが InvalidCraftRequest(status 7) で断られる
      const wait = (this.inventory.closedAt || 0) + 600 - Date.now()
      if (wait > 0) await this.inventory.waitFor(() => false, wait)
      // アドオンの独自アイテム(名前に「:」が付く。MegaEnchant の MINE PHONE など)を持ったままクリックすると、
      // アドオンの「使う」処理が先に動いて、作業台・箱が開かない(作業台を置いては開けず、木を集め直すのをくり返していた)。
      // 開く前に、ホットバーの空き枠か普通のアイテムの枠に持ち替える
      // (使うと何か起きる物(バケツ・火打石・骨粉・スポーンエッグなど)は選ばない。開き終わったら元の枠に戻す)
      let restore = null
      if (this.inventory.name(this.inventory.held())?.includes(':')) {
        const risky = name => !name || name.includes(':') || /bucket|flint_and_steel|fire_charge|bone_meal|spawn_egg|_boat|minecart|shears|_hoe$|_shovel$|_axe$|_seeds$|ender_eye|potion/.test(name)
        const plain = [...Array(9).keys()].sort((a, b) => Number(!!this.inventory.slots[a]?.network_id) - Number(!!this.inventory.slots[b]?.network_id))
          .find(i => !this.inventory.slots[i]?.network_id || !risky(this.inventory.name(this.inventory.slots[i])))
        if (plain !== undefined) {
          restore = { from: this.inventory.selected, to: plain }
          this.inventory.hold(plain)
          await this.inventory.waitFor(() => false, 150)
        }
      }
      this.clickBlock(p, this.faceToward(p))
      const opened = await this.inventory.waitFor(() => this.inventory.window?.type === windowType, 2000)
      // (待つ間にほかの所が持ち替えていたら、そちらを残す)
      if (restore && this.inventory.selected === restore.to && restore.from !== restore.to) this.inventory.hold(restore.from)
      // 開いた直後にサーバーが持ち物の全体を送ってくるので、それを待つ
      if (opened) await this.inventory.waitFor(() => false, 300)
      if (!opened) {
        console.log(`⚠️ ${windowType} を開けない`)
        if (process.env.DEBUG) console.log(`[debug]   ${this.block(p)?.name} @${p.x},${p.y},${p.z} 距離=${distance3(bot.eyePos(), center).toFixed(2)} 面=${this.faceToward(p)} 開いている画面=${this.inventory.window?.type ?? 'なし'} 地面=${bot.body.onGround} 水=${bot.body.inWater} 上=${this.block({ x: p.x, y: p.y + 1, z: p.z })?.name}`)
        this.inventory.closeWindow()
        this.markUnreachable(p)
      }
      return opened
    })())
  }

  // エンティティ(チェスト付きトロッコなど)を開ける。開いたら Promise が true
  // 遠ければ近づく(null)
  openEntity(entity, windowType) {
    const bot = this.bot
    const center = { x: entity.pos.x, y: entity.pos.y + (entity.height || 0.7) / 2, z: entity.pos.z }
    const feet = { x: Math.floor(entity.pos.x), y: Math.floor(entity.pos.y + 0.01), z: Math.floor(entity.pos.z) }

    if (distance3(bot.eyePos(), center) > REACH - 0.8) {
      if (this.walkTo(feet, 1.5) === false) return false
      return null
    }
    if (!this.aimAt(center)) return null

    return this.runJob((async () => {
      if (this.inventory.window) this.inventory.closeWindow()
      const wait = (this.inventory.closedAt || 0) + 600 - Date.now()
      if (wait > 0) await this.inventory.waitFor(() => false, wait)

      // 本物のクライアントと同じ順番: カーソルを合わせる(mouse_over_entity) → 使う(interact)
      const hit = { x: center.x - entity.pos.x, y: center.y - entity.pos.y, z: center.z - entity.pos.z }
      bot.client.queue('interact', {
        action_id: 'mouse_over_entity',
        target_entity_id: BigInt(entity.id),
        has_position: true,
        position: hit
      })
      await this.inventory.waitFor(() => false, 100)
      bot.swingArm()
      bot.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use_on_entity',
          actions: [],
          transaction_data: {
            entity_runtime_id: BigInt(entity.id),
            action_type: 'interact',
            hotbar_slot: this.inventory.selected,
            held_item: this.inventory.held(),
            player_pos: { x: bot.pos.x, y: bot.pos.y + 1.62, z: bot.pos.z },
            click_pos: hit
          }
        }
      })
      const opened = await this.inventory.waitFor(() => this.inventory.window?.type === windowType, 2000)
      if (opened) await this.inventory.waitFor(() => false, 300)
      else {
        console.log(`⚠️ ${entity.name} を開けない(開いた画面: ${this.inventory.window?.type ?? 'なし'})`)
        this.inventory.closeWindow()
      }
      return opened
    })())
  }

  // 手に持っている物をエンティティに使う(エサやりなど)。送ったら true
  openEntityUse(entity) {
    const bot = this.bot
    const center = { x: entity.pos.x, y: entity.pos.y + (entity.height || 1) / 2, z: entity.pos.z }
    if (!this.aimAt(center)) return false
    const hit = { x: center.x - entity.pos.x, y: center.y - entity.pos.y, z: center.z - entity.pos.z }
    bot.client.queue('interact', { action_id: 'mouse_over_entity', target_entity_id: BigInt(entity.id), has_position: true, position: hit })
    bot.swingArm()
    bot.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: BigInt(entity.id),
          action_type: 'interact',
          hotbar_slot: this.inventory.selected,
          held_item: this.inventory.held(),
          player_pos: bot.eyePos(),
          click_pos: hit
        }
      }
    })
    return true
  }

  // target にブロックを置く(match = 置くアイテム)。置き終わると Promise が true
  // 置けないと判断したら false を返す。準備中(歩く・向く)は null
  placeAt(target, match) {
    const bot = this.bot
    const inv = this.inventory

    if (!this.isAir(target) && !this.isLiquid(target)) return false
    this.lastTarget = { x: target.x, y: target.y, z: target.z }

    const slot = inv.find(match)
    if (slot < 0) return false

    // 自分の体と重なる場所には置けない
    if (this.overlapsBody(target)) return false

    // クリックする隣のブロック(固いもの)
    let support = null
    for (let face = 0; face < 6; face++) {
      const [dx, dy, dz] = FACE_DIRS[face]
      const neighbor = { x: target.x + dx, y: target.y + dy, z: target.z + dz }
      if (!this.isSolid(neighbor)) continue
      const name = this.block(neighbor)?.name || ''
      if (/crafting_table|furnace|chest|bed|door|barrel/.test(name)) continue
      // 隣のブロックの、target 側の面
      support = { pos: neighbor, face: face ^ 1 }
      const point = { x: target.x + 0.5 + dx * 0.5, y: target.y + 0.5 + dy * 0.5, z: target.z + 0.5 + dz * 0.5 }
      if (distance3(bot.eyePos(), point) <= REACH) {
        support.point = point
        break
      }
    }

    if (!support) {
      // くっつける所がない(下も空気): 先に真下に足場を置く(丸石・土)
      const below = { x: target.x, y: target.y - 1, z: target.z }
      const scaffold = this.buildingBlock()
      if ((this.isAir(below) || this.isLiquid(below)) && this.hasBuildingBlocks() && !this._scaffolding) {
        this._scaffolding = true
        try {
          return this.placeAt(below, scaffold) === false ? false : null
        } finally {
          this._scaffolding = false
        }
      }
      return false
    }
    if (!support.point) {
      this.walkTo(target, 2.5)
      return null
    }

    if (!inv.hold(slot)) return null
    if (!this.aimAt(support.point)) return null

    const clickPos = {
      x: support.point.x - support.pos.x,
      y: support.point.y - support.pos.y,
      z: support.point.z - support.pos.z
    }

    return this.runJob((async () => {
      this.clickBlock(support.pos, support.face, clickPos)
      const placed = await this.inventory.waitFor(() => {
        const name = this.block(target)?.name || ''
        // (当たり判定のない物: 作物・苗木・花などは名前で確かめる)
        return this.isSolid(target) || /bed|torch|door|sapling|wheat|carrots|potatoes|beetroot|reeds|flower|nether_wart/.test(name)
      }, 1500)
      if (placed) {
        this.lastProgress = this.bot.ticks
        this.placedByMe.add(blockKey(target))
        if (this.placedByMe.size > 5000) this.placedByMe.clear()
      }
      return placed
    })())
  }

  overlapsBody(p) {
    const pos = this.bot.pos
    const r = 0.3
    return (
      p.x < pos.x + r && p.x + 1 > pos.x - r &&
      p.z < pos.z + r && p.z + 1 > pos.z - r &&
      p.y < pos.y + 1.8 && p.y + 1 > pos.y
    )
  }

  buildingBlock() {
    // (ベッドウォーズの羊毛・エンドストーン・板材・テラコッタも使う)
    return name => BUILDING_BLOCKS.includes(name) || /_wool$|^end_stone$|_planks$|terracotta$/.test(name)
  }

  hasBuildingBlocks(count = 1) {
    return this.inventory.count(this.buildingBlock()) >= count
  }

  // ==========================================================
  // 移動
  // ==========================================================

  // ブロックのそばまで歩く。行けなければ掘って進む
  walkTo(p, range = 2.5) {
    const bot = this.bot

    this.lastTarget = { x: p.x, y: p.y, z: p.z }
    // 少し前にたどり着けなかった場所には、しばらく行こうとしない(毎tick失敗をくり返さない)
    if (this.isUnreachable(p) && (!this.goal || blockKey(this.goal) !== blockKey(p))) return false

    if (!this.goal || blockKey(this.goal) !== blockKey(p)) {
      this.goal = { x: p.x, y: p.y, z: p.z, since: bot.ticks, digging: false }
      if (process.env.DEBUG) console.log(`[debug] walkTo ${p.x},${p.y},${p.z} (${this.block(p)?.name}) 距離=${distance3(bot.pos, p).toFixed(1)}`)
    }

    // 戦闘などで中断していた時間は数えない
    const gap = bot.ticks - (this.goal.lastCall ?? bot.ticks)
    if (gap > 5) {
      this.goal.since += gap
      if (this.goal.bestTick !== undefined) this.goal.bestTick += gap
    }
    this.goal.lastCall = bot.ticks

    // 15秒近づけないか、長く着かなければ諦める
    const d = distance3(bot.pos, p)
    if (this.goal.best === undefined || d < this.goal.best - 0.5) {
      this.goal.best = d
      this.goal.bestTick = bot.ticks
      this.lastProgress = bot.ticks
    }
    if (bot.ticks - this.goal.bestTick > 300 || bot.ticks - this.goal.since > 1200) {
      if (process.env.DEBUG) console.log(`[debug] walkTo 諦める(近づけない) ${p.x},${p.y},${p.z}`)
      this.markUnreachable(p)
      this.goal = null
      return false
    }

    const target = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }

    if (!this.goal.digging) {
      const result = bot.pathfinder.find(bot.pos, target, { maxNodes: 2000, range })
      if (result.complete || result.path.length > 2) {
        if (bot.navigate(target, { sprint: false, range })) return true
      }
      // 普通には行けない → 掘って進む(人のワールド・クリエイティブでは掘らない。歩ける所まで行くだけ)
      if (bot.mayDigToMove && !bot.mayDigToMove()) return bot.navigate(target, { sprint: false, range }) || false
      this.goal.digging = true
    }

    const status = this.digPathStep(target)
    if (status === 'failed') {
      if (process.env.DEBUG) console.log(`[debug] walkTo 失敗(掘って進めない) ${p.x},${p.y},${p.z}`)
      this.markUnreachable(p)
      this.goal = null
      return false
    }
    if (status === 'arrived') this.goal.digging = false
    return true
  }

  // 目的地へ1歩ずつ、ブロックを掘ったり置いたりしながら進む
  // 'moving' | 'working' | 'arrived' | 'failed'
  digPathStep(goal) {
    const bot = this.bot
    const f = this.feet()
    const gx = Math.floor(goal.x)
    const gy = Math.floor(goal.y)
    const gz = Math.floor(goal.z)

    const dx = gx - f.x
    const dz = gz - f.z
    const dy = gy - f.y

    if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && Math.abs(dy) <= 1) return 'arrived'

    // 真上に行きたい: 柱を立てて登る
    if (dx === 0 && dz === 0) {
      if (dy > 0) return this.pillarStep() ? 'working' : 'failed'
      // 真下: 足元を掘る
      const below = { x: f.x, y: f.y - 1, z: f.z }
      if (this.isDangerousToDig(below) || this.isDangerousToDig({ x: f.x, y: f.y - 2, z: f.z })) return this.digFail('1')
      // 足元の下が空洞(空に浮いた床・洞窟の天井)なら掘らない(落ちる)
      if (!this.isSolid({ x: f.x, y: f.y - 2, z: f.z })) return this.digFail('1b')
      if (!this.isNatural(below)) return this.digFail('2')
      if (this.isProtected(below)) return this.digFail('p')
      this.startDig(below)
      return 'working'
    }

    // 1歩の向き(差が大きい方の軸)
    const step = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)]
    const n = { x: f.x + step[0], z: f.z + step[1] }
    // 上に行きたくても、隣が同じ高さで歩ける(穴の底のまん中など)なら、まず横に1歩
    const up = dy > 0 && !(this.isAir({ x: n.x, y: f.y, z: n.z }) && this.isSolid({ x: n.x, y: f.y - 1, z: n.z }))
    const down = dy < 0

    let clear
    let floor
    if (up) {
      clear = [{ x: f.x, y: f.y + 2, z: f.z }, { x: n.x, y: f.y + 1, z: n.z }, { x: n.x, y: f.y + 2, z: n.z }]
      floor = { x: n.x, y: f.y, z: n.z }
    } else if (down) {
      clear = [{ x: n.x, y: f.y + 1, z: n.z }, { x: n.x, y: f.y, z: n.z }, { x: n.x, y: f.y - 1, z: n.z }]
      floor = { x: n.x, y: f.y - 2, z: n.z }
    } else {
      clear = [{ x: n.x, y: f.y + 1, z: n.z }, { x: n.x, y: f.y, z: n.z }]
      floor = { x: n.x, y: f.y - 1, z: n.z }
    }

    // 横に掘れなくても、上に行きたくて真上が空いていれば柱を立てて登る
    const climb = reason => (up && this.isAir({ x: f.x, y: f.y + 2, z: f.z }) && this.pillarStep()) ? 'working' : this.digFail(reason)

    for (const p of clear) {
      const block = this.block(p)
      if (block === null) return 'moving' // 未読み込み
      if (LIQUID.test(block.name)) return climb('3')
      if (block.boxes.length === 0) continue
      if (this.isDangerousToDig(p)) return climb('4')
      if (this.isProtected(p)) return climb('p')
      if (this.isUnreachable(p)) return climb('5')
      if (!this.isNatural(p)) return climb('6')
      this.startDig(p)
      return 'working'
    }

    // 足場がなければ置く(なければ諦める)
    if (!this.isSolid(floor)) {
      const block = this.block(floor)
      if (block && LAVA.test(block.name)) return this.digFail('7')
      // 2段以上の落差なら足場を置く
      const deep = !this.isSolid({ x: floor.x, y: floor.y - 1, z: floor.z })
      if (deep || up) {
        if (!this.hasBuildingBlocks()) return this.digFail('8')
        // 体が足場の場所にはみ出していると置けないので、今のマスの真ん中に寄る
        if (this.overlapsBody(floor)) {
          const center = { x: f.x + 0.5, y: f.y, z: f.z + 0.5 }
          bot.moveToward(yawTo(bot.pos, center), { sprint: false })
          return 'moving'
        }
        const placed = this.placeAt(floor, this.buildingBlock())
        if (placed === false) return this.digFail('9')
        return 'working'
      }
    }

    // 1歩進む
    const target = { x: n.x + 0.5, y: f.y, z: n.z + 0.5 }
    bot.wantYaw = yawTo(bot.pos, target)
    bot.wantPitch = 20
    bot.moveToward(yawTo(bot.pos, target), { sprint: false })
    if (up && bot.body.onGround) bot.controls.jump = true
    return 'moving'
  }

  // digPathStep が失敗した理由(デバッグ用)
  digFail(reason) {
    this.lastDigFail = reason // 掘れなかった理由(あきらめたときに表示する)
    if (process.env.DEBUG) {
      const f = this.feet()
      const around = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => [0, 1, -1].map(dy => this.block({ x: f.x + dx, y: f.y + dy, z: f.z + dz })?.name || '?').join('/')).join(' | ')
      console.log(`[debug] digPathStep 失敗#${reason} 足=${f.x},${f.y},${f.z} 周り(足/頭/下) ${around} 上=${this.block({ x: f.x, y: f.y + 2, z: f.z })?.name}`)
    }
    return 'failed'
  }

  // ジャンプして足元にブロックを置き、1段上がる
  pillarStep() {
    const bot = this.bot
    const f = this.feet()

    if (!this.hasBuildingBlocks()) return false

    // 頭上を空ける(人が上に立っているブロックは isDangerousToDig が止める)
    const head = { x: f.x, y: f.y + 2, z: f.z }
    if (this.isSolid(head)) {
      if (this.isDangerousToDig(head)) return false
      this.startDig(head)
      return true
    }

    if (!this.pillar || this.pillar.y !== f.y) this.pillar = { y: f.y, jumped: false }

    bot.wantPitch = 90

    if (bot.body.onGround && !this.pillar.jumped) {
      bot.controls.jump = true
      this.pillar.jumped = true
      return true
    }

    // 十分上がったら、さっきまで立っていた場所に置く
    if (bot.pos.y > f.y + 0.2 || !bot.body.onGround) {
      const spot = { x: f.x, y: Math.floor(bot.pos.y - 0.01) , z: f.z }
      if (this.isAir(spot) && !this.overlapsBody(spot)) {
        const slot = this.inventory.find(this.buildingBlock())
        if (slot >= 0 && this.inventory.hold(slot)) {
          this.clickBlock({ x: spot.x, y: spot.y - 1, z: spot.z }, 1)
        }
      }
    }

    if (bot.body.onGround && bot.pos.y > this.pillar.y + 0.5) this.pillar = null
    else if (bot.body.onGround && this.pillar.jumped) this.pillar.jumped = false

    return true
  }

  exploreStep() {
    const bot = this.bot

    if (!this.explore || bot.ticks > this.explore.until || horizontalDistance(this.explore, bot.pos) < 3) {
      const angle = Math.random() * Math.PI * 2
      this.explore = {
        x: bot.pos.x + Math.cos(angle) * 40,
        y: bot.pos.y,
        z: bot.pos.z + Math.sin(angle) * 40,
        until: bot.ticks + 800
      }
    }

    // 歩いて行けなければ掘って進む(穴の底・隠れ家に閉じこもったままにならない)。だめなら別の方へ
    if (!bot.goFar(this.explore, { sprint: false, range: 3 })) this.explore = null
  }

  // 地上へ出る(地下で木が要るときなど): 斜めに階段を掘って上がる
  // 掘れない方向(水・溶岩・人の建物)なら、別の方向にする
  surfaceStep() {
    const bot = this.bot
    const f = this.feet()
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    const next = dir => ({ x: f.x + dir[0] * 6, y: f.y + 6, z: f.z + dir[1] * 6, dir, until: bot.ticks + 1200 })
    const s = this.surface
    if (!s || bot.ticks > s.until || (Math.abs(f.x - s.x) <= 1 && Math.abs(f.z - s.z) <= 1 && Math.abs(f.y - s.y) <= 1)) {
      if (!s) console.log('⛏️ 階段を掘って地上へ出る')
      this.surface = next(s?.dir || dirs[Math.floor(Math.random() * 4)])
    }
    // 60秒たっても高くなれない(どの向きも掘れない): 10秒だけ横に歩いて、場所を変えてから掘り直す
    const progress = this.surfaceProgress
    if (!progress || f.y > progress.y) this.surfaceProgress = { y: f.y, at: Date.now() }
    else if (Date.now() - progress.at > 60000) {
      if (!progress.wander) {
        console.log('⛏️ 地上へ出られないので、少し歩いて場所を変える')
        progress.wander = Date.now() + 10000
      }
      if (Date.now() < progress.wander) return this.exploreStep()
      this.surfaceProgress = { y: f.y, at: Date.now() }
    }
    const status = this.digPathStep({ x: this.surface.x + 0.5, y: this.surface.y, z: this.surface.z + 0.5 })
    // 砂利・砂で止まった: しばらくは落ちてくる分も掘る
    if (status === 'failed' && this.lastDigFail === '4') this.allowFallingUntil = Date.now() + 30000
    if (status === 'failed') {
      const others = dirs.filter(d => d.join() !== this.surface.dir.join())
      this.surface = next(others[Math.floor(Math.random() * others.length)])
    }
  }

  markUnreachable(p, ms = 60000) {
    this.unreachable.set(blockKey(p), Date.now() + ms)
  }

  isUnreachable(p) {
    // (ほかの人の土地のブロックも、行けない物とみなす。木・石・鉱石を探すときに外れる)
    return (this.unreachable.get(blockKey(p)) || 0) > Date.now() || this.inClaim(p)
  }
}

// ============================================================
// 計算
// ============================================================

function yawTo(from, to) {
  return -Math.atan2(to.x - from.x, to.z - from.z) * 180 / Math.PI
}

function wrapDegrees(angle) {
  angle %= 360
  if (angle >= 180) angle -= 360
  if (angle < -180) angle += 360
  return angle
}

function distance3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function horizontalDistance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

module.exports = { Skills, toolInfo, tierLevel, TIER_LEVEL, REACH, FACE_DIRS, blockKey, distance3, horizontalDistance, yawTo, wrapDegrees }
