// ============================================================
// インベントリ
//
// 持ち物を覚えておき、一番強い武器・防具を装備したり、
// 食べ物を食べたりする。
// ============================================================

// 武器の攻撃力 (Bedrock)
const WEAPONS = {
  netherite_sword: 8, diamond_sword: 7, iron_sword: 6, stone_sword: 5, golden_sword: 4, wooden_sword: 4,
  netherite_axe: 7, diamond_axe: 6, iron_axe: 5, stone_axe: 4, golden_axe: 3, wooden_axe: 3,
  mace: 6, trident: 8,
  netherite_pickaxe: 6, diamond_pickaxe: 5, iron_pickaxe: 4, stone_pickaxe: 3,
  netherite_shovel: 5, diamond_shovel: 4, iron_shovel: 3
}

const ARMOR_MATERIALS = {
  leather: 1, golden: 2, chainmail: 3, iron: 4, turtle: 4, diamond: 5, netherite: 6
}

const ARMOR_SLOTS = { helmet: 0, chestplate: 1, leggings: 2, boots: 3 }

// 食べ物の回復量 (満腹度)
const FOODS = {
  enchanted_golden_apple: 4, golden_apple: 4, golden_carrot: 6,
  cooked_beef: 8, cooked_porkchop: 8, rabbit_stew: 10, mushroom_stew: 6, beetroot_soup: 6,
  cooked_mutton: 6, cooked_chicken: 6, cooked_salmon: 6,
  bread: 5, baked_potato: 5, cooked_cod: 5, cooked_rabbit: 5, pumpkin_pie: 8,
  apple: 4, carrot: 3, beef: 3, porkchop: 3, mutton: 2, rabbit: 3, cod: 2, salmon: 2,
  sweet_berries: 2, glow_berries: 2, melon_slice: 2, cookie: 2, beetroot: 1, potato: 1, dried_kelp: 1
}

const GOLDEN_APPLES = new Set(['golden_apple', 'enchanted_golden_apple'])

// 最大耐久(素材 -> 種類 -> 耐久)
const MAX_DURABILITY = {
  netherite: { helmet: 407, chestplate: 592, leggings: 555, boots: 481, sword: 2031, pickaxe: 2031, axe: 2031, shovel: 2031, hoe: 2031 },
  diamond: { helmet: 363, chestplate: 528, leggings: 495, boots: 429, sword: 1561, pickaxe: 1561, axe: 1561, shovel: 1561, hoe: 1561 },
  iron: { helmet: 165, chestplate: 240, leggings: 225, boots: 195, sword: 250, pickaxe: 250, axe: 250, shovel: 250, hoe: 250 },
  other: { mace: 500, trident: 250, bow: 384, crossbow: 465, shield: 336, elytra: 432 }
}

const EMPTY = { network_id: 0 }

// レシピの材料に使われるタグ(必要なものだけ)
const STONE_MATERIALS = ['cobblestone', 'cobbled_deepslate', 'blackstone']
const TAGS = {
  'minecraft:planks': name => name.endsWith('_planks'),
  'minecraft:logs': name => /_(log|wood|stem|hyphae)$/.test(name),
  'minecraft:stone_tool_materials': name => STONE_MATERIALS.includes(name),
  'minecraft:stone_crafting_materials': name => STONE_MATERIALS.includes(name),
  'minecraft:coals': name => name === 'coal' || name === 'charcoal'
}

// レシピの材料1つがこのアイテムに合うか
// 古い版(1.20.0 など)では、種類ちがいが同じ名前で、番号(metadata)で分かれていた物。今の名前に読みかえる
// (1.20.0 の BDS で、板材が planks という名前で、レシピが見つからずに何も作れなかった)
const WOODS6 = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak']
const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
const LEGACY_VARIANTS = {
  planks: WOODS6.map(w => w + '_planks'),
  log: ['oak_log', 'spruce_log', 'birch_log', 'jungle_log'],
  log2: ['acacia_log', 'dark_oak_log'],
  fence: WOODS6.map(w => w + '_fence'),
  wooden_slab: WOODS6.map(w => w + '_slab'),
  leaves: ['oak_leaves', 'spruce_leaves', 'birch_leaves', 'jungle_leaves'],
  leaves2: ['acacia_leaves', 'dark_oak_leaves'],
  sapling: WOODS6.map(w => w + '_sapling'),
  stone: ['stone', 'granite', 'polished_granite', 'diorite', 'polished_diorite', 'andesite', 'polished_andesite'],
  wool: COLORS.map(c => c + '_wool'),
  carpet: COLORS.map(c => c + '_carpet'),
  concrete: COLORS.map(c => c + '_concrete'),
  stained_glass: COLORS.map(c => c + '_stained_glass')
}
const LEGACY_OF = new Map()
for (const [base, list] of Object.entries(LEGACY_VARIANTS)) list.forEach((name, meta) => { if (!LEGACY_OF.has(name)) LEGACY_OF.set(name, { base, meta }) })
// (番号 32767 は「どれでも」)
const legacyName = (name, meta) => (LEGACY_VARIANTS[name] && meta !== undefined && meta !== 32767 && meta >= 0 ? LEGACY_VARIANTS[name][meta] || name : name)

function ingredientMatches(ingredient, name) {
  if (!ingredient || ingredient.type !== 'valid' || !name) return false
  if (ingredient.descriptor_type === 'name') {
    if (ingredient.name === 'minecraft:' + name) return true
    // 古い名前(planks など)の材料: 番号が「どれでも」なら種類ちがいはどれでも、番号があればその種類だけ
    const base = (ingredient.name || '').replace(/^minecraft:/, '')
    if (!LEGACY_VARIANTS[base]) return false
    const meta = ingredient.metadata
    return meta === undefined || meta === 32767 || meta < 0 ? LEGACY_VARIANTS[base].includes(name) : LEGACY_VARIANTS[base][meta] === name
  }
  if (ingredient.descriptor_type === 'item_tag') return TAGS[ingredient.tag]?.(name) ?? false
  return false
}

function isEmptyIngredient(ingredient) {
  return !ingredient || ingredient.type !== 'valid' || ingredient.descriptor_type === 'empty'
}

const NO_EXTRA = { has_nbt: 0, can_place_on: [], can_destroy: [] }

// エンチャントの選択肢から、出来上がりの物の NBT(ench の一覧)を作る
function enchantedExtra(option) {
  const list = [...(option.equip_enchants || []), ...(option.held_enchants || []), ...(option.self_enchants || [])]
  if (list.length === 0) return NO_EXTRA
  return {
    has_nbt: 'true',
    nbt: {
      version: 1,
      nbt: {
        type: 'compound',
        name: '',
        value: {
          ench: {
            type: 'list',
            value: {
              type: 'compound',
              value: list.map(e => ({ id: { type: 'short', value: e.id }, lvl: { type: 'short', value: e.level } }))
            }
          }
        }
      }
    },
    can_place_on: [],
    can_destroy: []
  }
}

// クリスタル PvP の道具を入れるホットバーの枠(0 始まり)
const HOTBAR_PLACE = { end_crystal: 7, obsidian: 6, respawn_anchor: 5, glowstone: 4 }

class Inventory {
  constructor(client, getRuntimeId, blockHashOf = () => 0) {
    this.client = client
    this.getRuntimeId = getRuntimeId
    this.blockHashOf = blockHashOf

    this.itemNames = new Map() // network_id -> 名前
    this.itemIds = new Map() // 名前 -> network_id
    this.recipes = [] // 作業台で作れるレシピ
    this.window = null // 開いている画面 { id, type, position }
    this.container = [] // 開いている箱・かまどの中身
    this.ui = [] // カーソル・クラフト枠(失敗したクラフトの材料がここに残る)
    this.dynamic = new Map() // バンドルなどの中身: dynamic_container_id -> { items, storage(入れ物のアイテム), at }
    this.locked = false // クラフト中は他の操作をしない
    this.droppedNames = new Map() // 捨てた物の名前 -> この時刻まで拾わない
    this.slots = new Array(36).fill(EMPTY) // 0-8 = ホットバー
    this.armor = new Array(4).fill(EMPTY)
    this.offhand = EMPTY // 左手(トーテムを持つ)
    this.selected = 0

    this.nextRequestId = -1
    this.pending = new Map() // request_id -> 成功時の処理
    this.badSlots = new Map() // スロット番号 -> この時刻まで置き先にしない(サーバーとずれている)
    this.stuckGrid = new Map() // クラフト枠の番号 -> この時刻まで使わない(何か残っているかもしれない)
    this.busyUntil = 0 // 移動リクエストの応答待ち

    this.bind()
  }

  // クラフト結果の書き方(1.26.40 からは名前で、それより前は番号で書く。両方入れておく)
  resultItem(name, count, extra) {
    const { id, meta } = this.idOf(name)
    const legacy = LEGACY_OF.get(name)
    const sentName = this.itemIds.has(name) || !legacy ? name : legacy.base
    return { type: 'name', legacy_type: 1, name: 'minecraft:' + sentName, network_id: id, metadata: meta, count, block_runtime_id: 0, extra }
  }

  // 古い材料の書き方(番号・タグ・名前)を今の形 { type: 'valid', descriptor_type, ... } にする
  modernIngredient(i) {
    if (!i || i.type === 'invalid') return { type: 'invalid' }
    if (i.type === 'int_id_meta') {
      if (!i.network_id) return { type: 'valid', descriptor_type: 'empty' }
      const name = this.itemNames.get(i.network_id)
      return name ? { type: 'valid', descriptor_type: 'name', name: 'minecraft:' + name, metadata: i.metadata } : { type: 'invalid' }
    }
    if (i.type === 'item_tag') return { type: 'valid', descriptor_type: 'item_tag', tag: i.tag }
    if (i.type === 'string_id_meta') return { type: 'valid', descriptor_type: 'name', name: i.name, metadata: i.metadata }
    return { type: 'invalid' }
  }

  bind() {
    const client = this.client

    // アイテムの番号表(1.21.60 からは item_registry、それより前は start_game に入っている)
    const readItemStates = itemstates => {
      for (const state of itemstates || []) {
        const name = state.name.replace('minecraft:', '')
        this.itemNames.set(state.runtime_id, name)
        this.itemIds.set(name, state.runtime_id)
      }
    }
    client.on('item_registry', packet => readItemStates(packet.itemstates))
    client.on('start_game', packet => readItemStates(packet.itemstates))

    client.on('crafting_data', packet => {
      // 「前のレシピを消す」でなければ足していく。Geyser(Java 版のサーバー)は、手に入れた物に合わせて
      // 解放したレシピだけを少しずつ送ってくる(毎回作り直していて、板材の1個しか知らず、何も作れなかった)
      if (packet.clear_recipes !== false || !this.recipes) this.recipes = []
      const before = this.recipes.length

      // 1.26 より前は recipes: [{ type, recipe }] の1本の一覧で、材料の書き方も違う。今の形にそろえる
      if (packet.recipes) {
        const shaped = []
        const shapeless = []
        for (const { type, recipe } of packet.recipes) {
          if (type === 'shaped') shaped.push({ ...recipe, input: recipe.input.flat().map(i => this.modernIngredient(i)) })
          if (type === 'shapeless') shapeless.push({ ...recipe, input: recipe.input.map(i => this.modernIngredient(i)) })
        }
        packet = { shaped_recipes: shaped, shapeless_recipes: shapeless }
      }

      for (const recipe of packet.shaped_recipes) {
        if (recipe.block !== 'crafting_table') continue
        this.recipes.push({ id: recipe.recipe_id, networkId: recipe.network_id, width: recipe.width, height: recipe.height, input: recipe.input, output: recipe.output[0] })
      }

      for (const recipe of packet.shapeless_recipes) {
        if (recipe.block !== 'crafting_table') continue
        const input = recipe.input.filter(i => !isEmptyIngredient(i))
        this.recipes.push({ id: recipe.recipe_id, networkId: recipe.network_id, shapeless: true, width: Math.min(3, input.length), height: Math.ceil(input.length / 3), input, output: recipe.output[0] })
      }
      // 同じレシピ(番号)が2回届いたら、新しい方だけ残す
      const seen = new Map()
      for (const r of this.recipes) seen.set(r.networkId, r)
      this.recipes = [...seen.values()]
      if (process.env.DEBUG) console.log(`[debug] レシピが届いた: ${before} → ${this.recipes.length} 個(消す=${packet.clear_recipes})`)
    })

    // エンチャント台に物を置くと、選べるエンチャントが届く
    client.on('player_enchant_options', packet => {
      this.enchantOptions = packet.options
    })

    client.on('container_open', packet => {
      this.window = { id: packet.window_id, type: packet.window_type, position: packet.coordinates }
      this.container = []
    })

    client.on('container_close', () => {
      this.window = null
    })

    client.on('inventory_content', packet => {
      // バンドルの中身(dynamic コンテナ)。画面の中身とは別に、番号ごとに覚える
      if (process.env.DEBUG_DUPE && packet.container?.dynamic_container_id) console.log('[dupe] content', packet.window_id, JSON.stringify(packet.container), packet.input.map(it => it.network_id ? `${this.itemNames.get(it.network_id)}x${it.count}#${it.stack_id}` : '-').join(','))
      if (packet.container?.container_id === 'dynamic') {
        this.dynamic.set(packet.container.dynamic_container_id, { items: packet.input.slice(), storage: packet.storage_item, at: Date.now() })
        this.onDynamic?.(packet.container.dynamic_container_id)
        return
      }
      if (process.env.DEBUG && packet.window_id === 'ui') {
        const items = packet.input.map((item, i) => item.network_id ? `${i}:${this.itemNames.get(item.network_id)}x${item.count}` : null).filter(Boolean)
        if (items.length) console.log('[debug] ui(カーソル・クラフト枠)に残っている物: ' + items.join(' '))
      }

      // 画面(チェスト型のメニューなど)が開いたら、中身の名前を1回ログに出す(Duel の受け方などを調べる)
      if (this.window && packet.window_id === this.window.id && !this.window.logged) {
        this.window.logged = true
        const label = item => {
          const nbt = JSON.stringify(item.extra?.nbt || '')
          const custom = /"Name"[^}]*?"value":"([^"]+)"/.exec(nbt)?.[1]
          return `${this.itemNames.get(item.network_id)}${custom ? `「${custom.replace(/§./g, '')}」` : ''}`
        }
        const items = packet.input.map((item, i) => item.network_id ? `${i}:${label(item)}` : null).filter(Boolean)
        console.log(`📦 画面が開いた(${this.window.type}): ${items.join(' ').slice(0, 600)}`)
        // bot.js が中身を見て選ぶ(キット選択など)
        const list = packet.input.map((item, i) => item.network_id ? { slot: i, label: label(item) } : null).filter(Boolean)
        setTimeout(() => this.onMenu?.(list, packet.input), 0)
      }
      if (this.window && packet.window_id === this.window.id) {
        this.container = packet.input.slice()
      }

      if (packet.window_id === 'ui') this.ui = packet.input.slice()

      if (packet.window_id === 'inventory') {
        this.lastContentAt = Date.now()
        packet.input.forEach((item, i) => {
          if (i < 36) this.slots[i] = item
        })
      } else if (packet.window_id === 'armor') {
        packet.input.forEach((item, i) => {
          if (i < 4) this.armor[i] = item
        })
      } else if (packet.window_id === 'offhand') {
        this.offhand = packet.input[0] || EMPTY
      }
    })

    client.on('inventory_slot', packet => {
      if (process.env.DEBUG_DUPE && packet.container?.dynamic_container_id) console.log('[dupe] slot', packet.window_id, JSON.stringify(packet.container), packet.slot, packet.item?.network_id ? `${this.itemNames.get(packet.item.network_id)}x${packet.item.count}` : '-')
      if (packet.container?.container_id === 'dynamic') {
        const id = packet.container.dynamic_container_id
        const d = this.dynamic.get(id) || { items: [], storage: packet.storage_item }
        d.items[packet.slot] = packet.item
        d.at = Date.now()
        this.dynamic.set(id, d)
        this.onDynamic?.(id)
        return
      }
      if (this.window && packet.window_id === this.window.id) {
        this.container[packet.slot] = packet.item
      }
      if (packet.window_id === 'ui') this.ui[packet.slot] = packet.item

      if (packet.window_id === 'inventory' && packet.slot < 36) {
        this.slots[packet.slot] = packet.item
      } else if (packet.window_id === 'armor' && packet.slot < 4) {
        this.armor[packet.slot] = packet.item
      } else if (packet.window_id === 'offhand') {
        this.offhand = packet.item
      }
    })

    // 公式BDSは、拾った物などを inventory_slot ではなく
    // サーバーからの inventory_transaction(normal)で知らせてくることがある
    // (窓の書き方は版によって inventory_id: 'inventory' か window_id: 0)
    const WINDOW_NAMES = { 0: 'inventory', 119: 'offhand', 120: 'armor', 124: 'ui' }
    client.on('inventory_transaction', packet => {
      const t = packet.transaction
      if (t?.transaction_type !== 'normal') return
      for (const a of t.actions || []) {
        if (a.source_type !== 'container' || !a.new_item) continue
        const window = a.inventory_id ?? WINDOW_NAMES[a.window_id] ?? a.window_id
        // stack_id が { type: 'item_stack_net_id', id } の形で来る版がある
        const item = typeof a.new_item.stack_id === 'object' ? { ...a.new_item, stack_id: a.new_item.stack_id?.id ?? 0 } : a.new_item
        client.emit('inventory_slot', { window_id: window, slot: a.slot, item })
      }
    })

    client.on('item_stack_response', packet => {
      for (const response of packet.responses) {
        const pending = this.pending.get(response.request_id) || {}
        this.pending.delete(response.request_id)
        this.busyUntil = 0

        if (response.status !== 'ok') {
          // どの操作が断られたか(種類 と 元→先)
          const what = (pending.actions || []).map(a => a.type_id + (a.source ? ` ${a.source.slot_type.container_id}[${a.source.slot}]#${a.source.stack_id}` : '') + (a.destination ? `→${a.destination.slot_type.container_id}[${a.destination.slot}]#${a.destination.stack_id}` : '')).join(', ')
          console.log('⚠️ インベントリ操作失敗 (status ' + response.status + ') ' + what)
          if (process.env.DEBUG) {
            for (const a of pending.actions || []) {
              const ref = a.source && this.slotRef(a.source.slot_type.container_id, a.source.slot)
              if (ref) console.log(`[debug]   元スロット(手元の記録): ${this.name(ref)} x${ref.count} stack_id=${ref.stack_id} / 最後の全体同期 ${this.lastContentAt ? Date.now() - this.lastContentAt + 'ms前' : 'なし'} 持ち手=${this.selected}`)
            }
          }
          // 持ち物の情報がサーバーとずれている。更新(inventory_slot)が届くまで少し待つ
          this.cooldownUntil = Date.now() + 2000
          // 持ち物の記録がずれているので、あとで画面を開け閉めして受け取り直す
          if (response.status === 49 || response.status === 50) this.needsSync = true
          // 置き先がずれている(status 50)スロットは、しばらく置き先に使わない
          if (response.status === 50) {
            for (const a of pending.actions || []) {
              if (a.destination && /hotbar|inventory/.test(a.destination.slot_type.container_id)) this.badSlots.set(a.destination.slot, Date.now() + 60000)
            }
          }
          pending.resolve?.(null)
          continue
        }

        if (pending.apply) pending.apply()
        this.applyResponse(response, pending.expect || {})
        if (process.env.DEBUG) console.log('[debug] response', JSON.stringify(response.containers?.map(c => [c.slot_type.container_id, c.slots.map(s => [s.slot, s.count, s.item_stack_id])])))
        pending.resolve?.(response)
      }
    })
  }

  // サーバーが決めた個数と stack_id を反映する
  // expect: 空だったスロットに入るはずのアイテム(クラフト結果など)
  applyResponse(response, expect) {
    for (const container of response.containers || []) {
      const type = container.slot_type.container_id
      if (type === 'dynamic') {
        // バンドルの中身: 個数と stack_id だけ直す(0 個なら空)
        const d = this.dynamic.get(container.slot_type.dynamic_container_id)
        if (!d) continue
        for (const slot of container.slots) {
          if (slot.count === 0) d.items[slot.slot] = EMPTY
          else if (d.items[slot.slot]?.network_id) { d.items[slot.slot].count = slot.count; if (slot.item_stack_id !== undefined) d.items[slot.slot].stack_id = slot.item_stack_id }
        }
        d.at = Date.now()
        continue
      }
      const list = type === 'armor' ? this.armor : (type === 'hotbar' || type === 'inventory' || type === 'hotbar_and_inventory') ? this.slots : type === 'crafting_input' ? this.ui : this.container
      if (!list) continue

      for (const slot of container.slots) {
        if (slot.slot >= list.length && list !== this.ui) continue

        if (slot.count === 0) {
          list[slot.slot] = EMPTY
          continue
        }

        const item = list[slot.slot] || EMPTY
        if (list === this.ui) {
          // クラフト枠: 置いた物の個数と stack_id を覚える(中身の種類は持ち物から推測しない)
          list[slot.slot] = { ...item, network_id: item.network_id || -1, count: slot.count, stack_id: slot.item_stack_id ?? 0 }
          continue
        }
        if (item.network_id) {
          item.count = slot.count
          if (slot.item_stack_id !== undefined) item.stack_id = slot.item_stack_id
        } else if (list === this.slots && expect[slot.slot]) {
          list[slot.slot] = { ...expect[slot.slot], count: slot.count, stack_id: slot.item_stack_id ?? 0 }
        }
      }
    }
  }

  // ==========================================================
  // 参照
  // ==========================================================

  name(item) {
    if (!item || !item.network_id) return null
    const name = this.itemNames.get(item.network_id) || null
    return name && LEGACY_VARIANTS[name] ? legacyName(name, item.metadata) : name
  }

  // 名前 → { id, meta }(古い版で、今の名前が無ければ昔の名前と番号)
  idOf(name) {
    if (this.itemIds.has(name)) return { id: this.itemIds.get(name), meta: 0 }
    const legacy = LEGACY_OF.get(name)
    if (legacy && this.itemIds.has(legacy.base)) return { id: this.itemIds.get(legacy.base), meta: legacy.meta }
    return { id: 0, meta: 0 }
  }

  held() {
    return this.slots[this.selected]
  }

  // match は名前か、名前を受け取る関数
  customName(item) {
    const v = item?.extra?.nbt?.nbt?.value?.display?.value?.Name?.value
    return typeof v === 'string' ? v.replace(/§./g, '').trim() : ''
  }

  matcher(match) {
    return typeof match === 'function' ? match : name => name === match
  }

  count(match) {
    const test = this.matcher(match)
    return this.slots.reduce((sum, item) => sum + (test(this.name(item) || '') && item.network_id ? item.count : 0), 0)
  }

  find(match) {
    const test = this.matcher(match)
    return this.slots.findIndex(item => item.network_id && test(this.name(item) || ''))
  }

  freeSlots() {
    return this.slots.filter(item => !item.network_id).length
  }

  // 手に持てる一番いい道具(type = pickaxe, axe, shovel)
  findBestTool(type, tierOf) {
    let best = -1
    let bestTier = 0

    this.slots.forEach((item, i) => {
      const name = this.name(item)
      if (!name || !name.endsWith('_' + type)) return
      const tier = tierOf(name)
      if (tier > bestTier) {
        best = i
        bestTier = tier
      }
    })

    return best
  }

  slotRef(type, slot) {
    if (type === 'armor') return this.armor[slot]
    if (type === 'hotbar' || type === 'inventory' || type === 'hotbar_and_inventory') return this.slots[slot]
    return null
  }

  weaponDamage(item) {
    return WEAPONS[this.name(item)] || 1
  }

  armorInfo(item) {
    const name = this.name(item)
    if (!name) return null

    const [material, piece] = name.split('_')
    if (!(piece in ARMOR_SLOTS) || !(material in ARMOR_MATERIALS)) return null

    return { slot: ARMOR_SLOTS[piece], score: ARMOR_MATERIALS[material] }
  }

  armorScore(item) {
    const info = this.armorInfo(item)
    return info ? info.score : 0
  }

  totalArmor() {
    return this.armor.reduce((sum, item) => sum + this.armorScore(item), 0)
  }

  findBestWeapon() {
    let best = -1
    let bestDamage = 1

    this.slots.forEach((item, i) => {
      const damage = this.weaponDamage(item)
      if (damage > bestDamage) {
        best = i
        bestDamage = damage
      }
    })

    return best
  }

  // 一番回復する食べ物(金リンゴは緊急用なので urgent の時だけ)
  findFood({ urgent = false } = {}) {
    let best = -1
    let bestScore = 0

    this.slots.forEach((item, i) => {
      const name = this.name(item)
      if (!(name in FOODS)) return

      let score = FOODS[name]
      if (GOLDEN_APPLES.has(name)) score = urgent ? 100 : 0

      if (score > bestScore) {
        best = i
        bestScore = score
      }
    })

    return best
  }

  // アイテムの NBT(Damage・エンチャントなど)。なければ {}
  itemTags(item) {
    try {
      return require('prismarine-nbt').simplify(item.extra.nbt.nbt) || {}
    } catch (_) {
      return {}
    }
  }

  // すり減り具合(0〜1)。最大耐久が分からない物は 0
  wearOf(item) {
    const name = this.name(item) || ''
    const max = MAX_DURABILITY[name.split('_')[0]]?.[name.split('_').slice(1).join('_')] ?? MAX_DURABILITY.other[name]
    if (!max) return 0
    return (this.itemTags(item).Damage || 0) / max
  }

  // エンチャント(統合版の番号)が付いているか。修繕(Mending)は 26
  hasEnchant(item, id) {
    const list = this.itemTags(item).ench || []
    return list.some(e => e.id === id)
  }

  // 修繕付きで、すり減った装備(着ている防具・持っている武器と道具)があるか
  needsMending() {
    const items = [...this.armor, this.held(), this.slots[this.findBestWeapon()] || EMPTY]
    return items.some(item => item.network_id && this.hasEnchant(item, 26) && this.wearOf(item) > 0.3)
  }

  hasFood() {
    return this.findFood({ urgent: true }) >= 0
  }

  isBusy() {
    return this.locked || Date.now() < this.busyUntil || Date.now() < (this.cooldownUntil || 0)
  }

  // ==========================================================
  // 操作
  // ==========================================================

  // ホットバーの何番目を持つか
  // 手に持っている枠を、サーバーに伝え直す(入ったとき・別のサーバーへ移ったとき。サーバーは前のログインの枠を覚えていて、
  // 持ち替えずに使うと、サーバーでは別の枠(空など)を使ったことになり、食べられなかった)
  syncSelected() {
    const slot = this.selected
    this.selected = -1
    this.select(slot >= 0 && slot <= 8 ? slot : 0)
  }

  select(slot) {
    // キット選びで空の手にしている間は、物の入った枠には持ち替えない
    if (Date.now() < (this.emptyHandUntil || 0) && this.slots[slot]?.network_id) return
    if (slot < 0 || slot > 8) return

    if (this.selected !== slot) this.selectedAt = Date.now() // (Java 版は持ち替えると攻撃のクールダウンがはじめからになる)
    this.selected = slot

    // 持ち物の番号(stack_id)は付けずに送る。26.x の Geyser は番号の書き方が違い、
    // 付けると "Not oneOf<ItemStackNetId, ...>" で読めずに切断する(/give された剣に持ち替えたときに起きた)
    const item = this.slots[slot] || { network_id: 0 }
    // (BDS には今までどおり番号を付けて送る。stripStackIds はブロックが通し番号で届く(Geyser の)サーバーで bot.js が立てる)
    const sent = this.stripStackIds && item.network_id && item.has_stack_id ? { ...item, has_stack_id: false, stack_id: undefined } : item
    if (process.env.DEBUG) console.log(`[debug] 持ち替え ${slot}: ${JSON.stringify(sent, (k, v) => (typeof v === 'bigint' ? String(v) : k === 'extra' ? undefined : v))}`)
    this.client.queue('mob_equipment', {
      runtime_entity_id: BigInt(this.getRuntimeId()),
      item: sent,
      slot,
      selected_slot: slot,
      window_id: 'inventory'
    })
  }

  slotInfo(index) {
    if (index === 'armor') return null
    return {
      slot_type: { container_id: index < 9 ? 'hotbar' : 'inventory' },
      slot: index,
      stack_id: this.slots[index].network_id ? (this.slots[index].stack_id ?? 0) : 0
    }
  }

  // 持ち物の移動。公式BDSはインベントリ画面を開いていないと受け付けないので、
  // 開いて → 動かして → 閉じる
  // action は関数でもいい(画面を開いた後の最新の持ち物で中身を作る)
  sendRequest(action, apply) {
    this.busyUntil = Date.now() + 4000
    return this.withInventory(() => {
      const built = typeof action === 'function' ? action() : action
      if (!built) return null
      return this.request([built], { apply })
    })
  }

  async withInventory(fn) {
    if (this.locked || Date.now() < (this.cooldownUntil || 0)) return null
    this.locked = true

    try {
      if (!(await this.openInventory())) return null
      return await fn()
    } finally {
      this.closeWindow()
      this.locked = false
      this.busyUntil = 0
    }
  }

  // 返事(失敗・時間切れなら null)を待つ Promise を返す
  request(actions, { apply, expect, build } = {}) {
    const requestId = this.nextRequestId
    this.nextRequestId -= 2

    if (build) actions = build(requestId)

    this.busyUntil = Date.now() + 1500

    const promise = new Promise(resolve => {
      this.pending.set(requestId, { apply, expect, resolve, actions })
      setTimeout(() => {
        if (this.pending.delete(requestId)) resolve(null)
      }, 3000)
    })

    this.client.queue('item_stack_request', {
      requests: [{
        request_id: requestId,
        actions,
        custom_names: [],
        cause: 'chat_public'
      }]
    })

    return promise
  }

  slotFor(index) {
    const item = this.slots[index]
    return {
      slot_type: { container_id: index < 9 ? 'hotbar' : 'inventory' },
      slot: index,
      stack_id: item.network_id ? (item.stack_id ?? 0) : 0
    }
  }

  // インベントリの2つの場所を入れ替える
  swapSlots(from, to) {
    if (from === to) return

    const source = this.slotInfo(from)
    const destination = this.slotInfo(to)
    const moving = { ...this.slots[from] }
    const other = this.slots[to].network_id ? { ...this.slots[to] } : EMPTY
    const apply = () => {
      this.slots[to] = moving
      this.slots[from] = other
    }

    if (this.slots[to].network_id) {
      this.sendRequest({ type_id: 'swap', legacy_type_id: 2, source, destination }, apply)
    } else {
      const count = this.slots[from].count
      this.sendRequest({ type_id: 'place', legacy_type_id: 1, count, source, destination }, apply)
    }
  }

  // 好きな場所から好きな場所へ動かす(アプリの持ち物の画面から)。場所: { kind: 'slot' 0〜35 | 'armor' 0〜3 | 'offhand', index }
  // 動かす先に物があれば入れ替える。動かせない(空の枠・同じ枠・忙しい)なら false、送ったら返事を待つ Promise(断られたら null)
  moveItem(from, to) {
    if (this.isBusy()) return false
    const ref = loc => {
      if (loc.kind === 'slot' && loc.index >= 0 && loc.index < 36) {
        return { get: () => this.slots[loc.index], set: v => { this.slots[loc.index] = v }, info: () => this.slotInfo(loc.index) }
      }
      if (loc.kind === 'armor' && loc.index >= 0 && loc.index < 4) {
        return {
          get: () => this.armor[loc.index], set: v => { this.armor[loc.index] = v },
          info: () => ({ slot_type: { container_id: 'armor' }, slot: loc.index, stack_id: this.armor[loc.index].network_id ? (this.armor[loc.index].stack_id ?? 0) : 0 })
        }
      }
      if (loc.kind === 'offhand') {
        // (アイテム操作では左手は offhand の 1 番)
        return { get: () => this.offhand, set: v => { this.offhand = v }, info: () => ({ slot_type: { container_id: 'offhand' }, slot: 1, stack_id: this.offhand.network_id ? (this.offhand.stack_id ?? 0) : 0 }) }
      }
      return null
    }
    const a = ref(from)
    const b = ref(to)
    if (!a || !b || !a.get().network_id || (from.kind === to.kind && from.index === to.index)) return false
    // 防具の欄・左手には1つずつ
    const count = to.kind === 'slot' ? a.get().count : 1
    const moving = { ...a.get(), count: to.kind === 'slot' ? a.get().count : 1 }
    const other = b.get().network_id ? { ...b.get() } : EMPTY
    const rest = a.get().count - count
    console.log(`🎒 動かす: ${this.name(moving)} ${from.kind}${from.index ?? ''} → ${to.kind}${to.index ?? ''}`)
    const apply = () => {
      b.set(moving)
      a.set(other.network_id ? other : rest > 0 ? { ...moving, count: rest } : EMPTY)
    }
    if (other.network_id) return this.sendRequest(() => ({ type_id: 'swap', legacy_type_id: 2, source: a.info(), destination: b.info() }), apply)
    return this.sendRequest(() => ({ type_id: 'place', legacy_type_id: 1, count, source: a.info(), destination: b.info() }), apply)
  }

  // クリエイティブの持ち物の一覧から1つ(1スタック)取り出して、持ち物の slot に置く。返事を待つ Promise(断られたら null)
  takeCreative(entry, slot) {
    if (!entry?.item?.network_id || !(slot >= 0 && slot < 36)) return false
    const count = this.maxStack(entry.item) || 64
    const before = this.slots[slot]
    this.busyUntil = Date.now() + 4000
    console.log(`🎨 クリエイティブから取り出す: ${this.name(entry.item)} x${count} → 枠${slot}`)
    const template = { ...this.itemTemplate(entry.item), count }
    return this.withInventory(() => this.request(null, {
      // (取り出せたら、持ち物の記録にも入れる。サーバーは改めて知らせてこないことがある)
      apply: () => { this.slots[slot] = template },
      build: requestId => [
        { type_id: 'craft_creative', legacy_type_id: 14, item_id: entry.entry_id, times_crafted: 1 },
        // (できあがりの欄は、クラフトと同じく名前つきの形で書く)
        { type_id: 'results_deprecated', legacy_type_id: 19, result_items: [this.resultItem(this.name(entry.item), count, entry.item.extra || NO_EXTRA)], times_crafted: 1 },
        {
          // (前に物があれば消す。本物のクリエイティブも、取り出した物で置きかえる)
          type_id: before?.network_id ? 'swap' : 'place',
          legacy_type_id: before?.network_id ? 2 : 1,
          ...(before?.network_id ? {} : { count }),
          source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: requestId },
          destination: this.slotFor(slot)
        }
      ]
    }))
  }

  // 持ち物の全部(アプリの持ち物の画面に出す)。箱・メニューが開いていればその中身も(名前の付いた物は名前も)
  snapshot() {
    const one = item => {
      if (!item?.network_id) return null
      const custom = /"Name"[^}]*?"value":"([^"]+)"/.exec(JSON.stringify(item.extra?.nbt || ''))?.[1]
      return { name: this.name(item) || '?', count: item.count || 1, ...(custom && { label: custom.replace(/§./g, '') }) }
    }
    const win = this.window && this.window.type !== 'inventory' ? { type: this.window.type, items: this.container.map(one) } : null
    return { slots: this.slots.slice(0, 36).map(one), armor: this.armor.map(one), offhand: one(this.offhand), selected: this.selected, window: win }
  }

  // 持ち物を防具スロットに着る(着ていた物は持ち物へ)
  equipArmor(from, armorSlot) {
    const source = this.slotInfo(from)
    const current = this.armor[armorSlot]
    const destination = {
      slot_type: { container_id: 'armor' },
      slot: armorSlot,
      stack_id: current.network_id ? (current.stack_id ?? 0) : 0
    }

    // (返事より先に変化の通知が来ることがあるので、送る前の中身を覚えておいて写す)
    const wearing = { ...this.slots[from] }
    const taking = current.network_id ? { ...current } : EMPTY
    const apply = () => {
      this.armor[armorSlot] = wearing
      this.slots[from] = taking
    }

    if (current.network_id) {
      this.sendRequest({ type_id: 'swap', legacy_type_id: 2, source, destination }, apply)
    } else {
      this.sendRequest({ type_id: 'place', legacy_type_id: 1, count: 1, source, destination }, apply)
    }
  }

  // インベントリ画面を開け閉めして、サーバーから持ち物の全体を受け取り直す
  // (記録がずれて操作が失敗したとき)。何かしたら true
  resync() {
    if (!this.needsSync || this.locked || Date.now() < (this.cooldownUntil || 0)) return false
    this.needsSync = false
    this.withInventory(async () => {
      await this.waitFor(() => false, 300)
      this.badSlots.clear()
      if (process.env.DEBUG) console.log('[debug] 持ち物を受け取り直した')
    })
    return true
  }

  // トーテムを持っていたら左手(オフハンド)に持つ。何か操作したら true
  equipTotem({ urgent = false } = {}) {
    if (this.isBusy()) return false
    if (this.name(this.offhand) === 'totem_of_undying') return false
    const from = this.find('totem_of_undying')
    if (from < 0) return false
    // うまくいかずに何度も繰り返さない(Geyser のサーバーで7回続いた)。
    // ただし緊急(consume_totem 直後・CPvP 中)は回数制限で止めない
    const now = Date.now()
    this.totemTries = (this.totemTries || []).filter(t => now - t < 30000)
    if (!urgent && this.totemTries.length >= 6) return false
    this.totemTries.push(now)

    // 左手に別の物を持っていたら入れ替える
    const current = this.offhand
    // (アイテム操作では左手は offhand の 1 番)
    const destination = { slot_type: { container_id: 'offhand' }, slot: 1, stack_id: current.network_id ? (current.stack_id ?? 0) : 0 }
    console.log('🗿 トーテムを左手に持つ')
    const apply = () => {
      const tmp = this.offhand
      this.offhand = this.slots[from]
      this.slots[from] = tmp.network_id ? tmp : EMPTY
    }
    if (current.network_id) {
      this.sendRequest(() => ({ type_id: 'swap', legacy_type_id: 2, source: this.slotInfo(from), destination }), apply)
    } else {
      this.sendRequest(() => ({ type_id: 'place', legacy_type_id: 1, count: 1, source: this.slotInfo(from), destination }), apply)
    }
    return true
  }

  // 防具を脱いで持ち物に入れる(エンチャントのため。エンチャント台の画面では防具を触れないので、
  // インベントリ画面で脱いでおく)。しばらく着直さない
  unequip(armorSlot) {
    const worn = this.armor[armorSlot]
    const free = this.slots.findIndex((other, i) => !other.network_id && (this.badSlots.get(i) || 0) < Date.now())
    if (!worn.network_id || free < 0 || this.isBusy()) return false
    this.holdArmorUntil = Date.now() + 60000
    console.log('🧥 エンチャントのために脱ぐ:', this.name(worn))
    this.sendRequest(() => ({
      type_id: 'place', legacy_type_id: 1, count: 1,
      source: { slot_type: { container_id: 'armor' }, slot: armorSlot, stack_id: this.armor[armorSlot].stack_id ?? 0 },
      destination: this.slotFor(free)
    }), () => {
      // (返事より先に「防具欄が空になった」通知が来ることがあるので、送る前に覚えた物を写す)
      this.slots[free] = { ...worn }
      this.armor[armorSlot] = EMPTY
    })
    return true
  }

  // 一番いい防具を着る。何か操作したら true
  equipBestArmor() {
    if (this.isBusy() || Date.now() < (this.holdArmorUntil || 0)) return false

    for (let i = 0; i < 36; i++) {
      const info = this.armorInfo(this.slots[i])
      if (!info) continue

      if (info.score > this.armorScore(this.armor[info.slot])) {
        console.log('🛡️ 防具を装備:', this.name(this.slots[i]))
        this.equipArmor(i, info.slot)
        return true
      }
    }

    return false
  }

  // 指定のアイテムを持つ。ホットバーになければ移動させる。持てたら true
  hold(index) {
    if (index < 0) return false

    if (index < 9) {
      if (this.selected !== index) this.select(index)
      return true
    }

    if (this.isBusy()) return false

    // 左手のトーテムが空なら、ほかの入れ替えより先に入れ直す(入れ替えが続いて、トーテムを入れ直せずに死んでいた)
    if (this.name(this.offhand) !== 'totem_of_undying' && this.find('totem_of_undying') >= 0 && this.name(this.slots[index]) !== 'totem_of_undying') {
      this.equipTotem()
      return false
    }

    // 武器・食べ物以外が入っているホットバーの枠と入れ替える
    const ok = i => (this.badSlots.get(i) || 0) < Date.now()
    // クリスタル PvP の道具は、決まった枠に入れる(同じ枠を取り合って、入れ替えを繰り返していた)
    const preferred = HOTBAR_PLACE[this.name(this.slots[index])]
    let target = preferred !== undefined && ok(preferred) ? preferred : this.slots.findIndex((item, i) => i < 9 && !item.network_id && ok(i))
    if (target < 0) target = [8, 7, 6, 5].find(ok) ?? 8

    this.swapSlots(index, target)
    return false
  }

  // ホットバーの外にあるクリスタル PvP の道具を、決まった枠に先に入れておく(1回に1つ。何かしたら true)
  prepareHotbar() {
    if (this.isBusy()) return false
    for (const [name, slot] of Object.entries(HOTBAR_PLACE)) {
      if (this.name(this.slots[slot]) === name) continue
      const from = this.find(name)
      if (from < 0 || from < 9) continue
      console.log(`🎒 ${name} をホットバーの ${slot + 1} 番に入れておく`)
      this.swapSlots(from, slot)
      return true
    }
    return false
  }

  // 一番強い武器を持つ
  holdBestWeapon() {
    const best = this.findBestWeapon()
    if (best < 0) return false

    // 今持っている物と同じ強さならそのまま
    if (this.weaponDamage(this.held()) >= this.weaponDamage(this.slots[best])) return true

    return this.hold(best)
  }

  // スロットのアイテムを全部捨てる
  // スロットのアイテムを捨てる(count を省くと全部)
  dropSlot(index, count) {
    const item = this.slots[index]
    if (!item.network_id) return Promise.resolve(null)
    count = Math.min(count ?? item.count, item.count)

    const name = this.name(item)
    console.log(`🗑️ 投げる: ${name} x${count}`)
    this.droppedNames.set(name, Date.now() + 5 * 60000)
    // ブロックを置いた分などで個数が減っていることがあるので、画面を開いてから数え直す
    return this.sendRequest(
      () => {
        const now = this.slots[index]
        if (!now.network_id || this.name(now) !== name) return null
        count = Math.min(count, now.count)
        return { type_id: 'drop', legacy_type_id: 3, count, source: this.slotFor(index), randomly: false }
      },
      () => { if (count >= this.slots[index].count) this.slots[index] = EMPTY }
    )
  }

  // ==========================================================
  // 箱・かまど
  // ==========================================================

  // 開いている箱の slot_type(チェストは container、樽は barrel)
  containerSlotType() {
    // チェスト付き・ホッパー付きトロッコの中身も、アイテム操作では container として扱う
    if (/^(container|minecart_chest|minecart_hopper)$/.test(this.window?.type || '')) return 'container'
    return this.window?.type
  }

  itemTemplate(item) {
    return {
      network_id: item.network_id,
      metadata: item.metadata || 0,
      has_stack_id: true,
      block_runtime_id: item.block_runtime_id || 0,
      extra: item.extra || NO_EXTRA
    }
  }

  // 持ち物 → 開いている箱(同じアイテムの山か空きへ)。入れた数を返す
  async deposit(index, count) {
    const item = this.slots[index]
    if (!item.network_id || !this.window) return 0
    count = Math.min(count ?? item.count, item.count)

    const size = this.window.type === 'container' ? 27 : this.container.length
    let target = -1
    for (let i = 0; i < size; i++) {
      const other = this.container[i]
      if (other && other.network_id === item.network_id && other.count + count <= this.maxStack(item)) { target = i; break }
    }
    if (target < 0) {
      for (let i = 0; i < size; i++) {
        if (!this.container[i] || !this.container[i].network_id) { target = i; break }
      }
    }
    if (target < 0) return 0

    const before = this.container[target]
    const response = await this.request([{
      type_id: 'place',
      legacy_type_id: 1,
      count,
      source: this.slotFor(index),
      destination: {
        slot_type: { container_id: this.containerSlotType() },
        slot: target,
        stack_id: before && before.network_id ? (before.stack_id ?? 0) : 0
      }
    }])
    if (!response) return 0

    if (!before || !before.network_id) this.container[target] = { ...this.itemTemplate(item), count: 0 }
    for (const c of response.containers || []) {
      if (c.slot_type.container_id === this.containerSlotType()) {
        for (const slot of c.slots) {
          if (this.container[slot.slot]) {
            this.container[slot.slot].count = slot.count
            this.container[slot.slot].stack_id = slot.item_stack_id
          }
        }
      }
    }
    return count
  }

  // 画面(チェスト型のメニュー)のアイテムを、本物のクライアントのタップと同じく指(カーソル)で持ち上げる。
  // Geyser はこれを Java 版のクリックにして、サーバーのメニュー(キット選択など)に伝える。返事(失敗なら null)
  async clickMenuSlot(slotType, slot) {
    const item = this.container[slot]
    if (!item || !item.network_id) return null
    return this.request([{
      type_id: 'take',
      legacy_type_id: 0,
      count: item.count || 1,
      source: { slot_type: { container_id: slotType }, slot, stack_id: item.stack_id ?? 0 },
      destination: { slot_type: { container_id: 'cursor' }, slot: 0, stack_id: 0 }
    }])
  }

  // 開いている箱・かまどのスロット → 持ち物。取った数を返す
  async withdraw(slotType, slot, count) {
    const item = this.container[slot]
    if (!item || !item.network_id) return 0
    count = Math.min(count ?? item.count, item.count)

    let destination = this.slots.findIndex(other => other.network_id === item.network_id && other.count + count <= this.maxStack(item))
    if (destination < 0) destination = this.slots.findIndex(other => !other.network_id)
    if (destination < 0) return 0

    const response = await this.request([{
      type_id: 'take',
      legacy_type_id: 0,
      count,
      source: { slot_type: { container_id: slotType }, slot, stack_id: item.stack_id ?? 0 },
      destination: this.slotFor(destination)
    }], { expect: { [destination]: this.itemTemplate(item) } })

    if (!response) return 0
    item.count -= count
    if (item.count <= 0) this.container[slot] = EMPTY
    return count
  }

  // 持ち物 → かまどなどの決まったスロット
  async putInto(index, slotType, slot, count) {
    const item = this.slots[index]
    if (!item.network_id) return 0
    count = Math.min(count ?? item.count, item.count)

    const before = this.container[slot]
    const sameItem = before && before.network_id === item.network_id
    if (before && before.network_id && !sameItem) return 0

    const response = await this.request([{
      type_id: 'place',
      legacy_type_id: 1,
      count,
      source: this.slotFor(index),
      destination: { slot_type: { container_id: slotType }, slot, stack_id: sameItem ? (before.stack_id ?? 0) : 0 }
    }])
    if (!response) return 0

    this.container[slot] = { ...this.itemTemplate(item), count: (sameItem ? before.count : 0) + count }
    return count
  }

  maxStack(item) {
    const name = this.name(item) || ''
    if (/_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$|^(shield|bed|bow|bucket|.*_bed)$|(^|_)bundle$/.test(name)) return 1
    if (/^(ender_pearl|snowball|egg|sign|.*_sign)$/.test(name)) return 16
    return 64
  }

  // 持ち物の中身を「名前 x個数」でまとめる
  summary() {
    const counts = new Map()
    for (const item of this.slots) {
      const name = this.name(item)
      if (name) counts.set(name, (counts.get(name) || 0) + item.count)
    }
    return [...counts].map(([name, count]) => `${name}x${count}`).join(' ')
  }

  // ==========================================================
  // クラフト
  //
  // 公式BDSでは、画面(インベントリか作業台)を開いて、
  // 材料をクラフト枠に置いてからクラフトしないと受け付けられない。
  // ==========================================================

  // この材料に使える物の名前の一覧(「どの板材でもよい」なら全部の板材)
  ingredientNames(ingredient) {
    if (this.ingredientCache?.size !== this.itemNames.size) this.ingredientCache = { size: this.itemNames.size, map: new Map() }
    const key = `${ingredient.descriptor_type}|${ingredient.tag || ingredient.name}|${ingredient.metadata ?? ''}`
    let names = this.ingredientCache.map.get(key)
    if (!names) {
      names = [...this.itemNames.values()].filter(name => ingredientMatches(ingredient, name))
      this.ingredientCache.map.set(key, names)
    }
    return names
  }

  // 作れるレシピと、材料をどのスロットから取るかを決める
  planCraft(match, { table }) {
    const test = this.matcher(match)
    const columns = table ? 3 : 2
    const base = table ? 32 : 28

    for (const recipe of this.recipes) {
      const outputName = this.name(recipe.output)
      if (!outputName || !test(outputName)) continue
      if (recipe.width > columns || recipe.height > columns) continue

      const remaining = this.slots.map(item => (item.network_id ? item.count : 0))
      const placements = []
      let ok = true

      recipe.input.forEach((ingredient, i) => {
        if (!ok || isEmptyIngredient(ingredient)) return

        // 1マスのレシピ・形のないレシピは、怪しい枠(何か残っているかも)を避けて置く
        const free = []
        for (let g = base; g < base + columns * columns; g++) if ((this.stuckGrid.get(g) || 0) < Date.now()) free.push(g)
        const loose = recipe.shapeless || (recipe.width === 1 && recipe.height === 1)
        const position = recipe.shapeless ? placements.length : i
        const row = Math.floor(position / (recipe.shapeless ? columns : recipe.width))
        const col = position % (recipe.shapeless ? columns : recipe.width)
        const grid = loose ? free[placements.length] : base + row * columns + col
        if (grid === undefined) { ok = false; return }

        const from = this.slots.findIndex((item, k) => remaining[k] > 0 && ingredientMatches(ingredient, this.name(item)))
        if (from < 0) {
          ok = false
          return
        }

        remaining[from]--
        placements.push({ from, grid })
      })

      if (ok && placements.length > 0) return { recipe, outputName, placements }
    }

    return null
  }

  canCraft(match, { table = false } = {}) {
    return this.planCraft(match, { table }) !== null
  }

  // クラフトが1分に3回失敗したら、1分休む(同じ失敗を連打しない)
  noteCraftFailure() {
    const now = Date.now()
    this.craftFailures = (this.craftFailures || []).filter(t => now - t < 60000)
    this.craftFailures.push(now)
    this.needsSync = true
    if (this.craftFailures.length >= 3) {
      console.log('⚠️ クラフトが続けて失敗したので、1分休む')
      this.craftBlockedUntil = now + 60000
      this.craftFailures = []
    }
  }

  // インベントリ画面を開く
  async openInventory() {
    if (this.window?.type === 'inventory') return true

    // サーバーが開いた別の画面が残っていたら、先に閉じる(開いたままだと持ち物の画面が開かない)
    if (this.window && this.window.type !== 'inventory') {
      console.log(`📦 開いたままの画面(${this.window.type})を閉じてから、持ち物を開く`)
      this.closeWindow()
      await this.waitFor(() => false, 200)
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      this.client.queue('interact', {
        action_id: 'open_inventory',
        target_entity_id: BigInt(this.getRuntimeId()),
        has_position: false
      })

      const before = this.lastContentAt || 0
      if (await this.waitFor(() => this.window !== null, 1500)) {
        // 開くと持ち物の全体(inventory_content)が届くので、少し待って最新にする
        // (記録がずれているときは、届くまで待つ)
        if (this.needsSync) {
          await this.waitFor(() => (this.lastContentAt || 0) > before, 1500)
          this.needsSync = false
          this.badSlots.clear()
        } else {
          await this.waitFor(() => false, 150)
        }
        return this.window?.type === 'inventory'
      }

      if (process.env.DEBUG) console.log(`[debug] 持ち物の画面が開かない(${attempt + 1}回目)`)
      // サーバーがまだ開いていると思っているかもしれないので、一度閉じてからやり直す
      this.window = this.lastInventoryWindow || null
      this.closeWindow()
      await this.waitFor(() => false, 300)
    }

    return false
  }

  closeWindow() {
    if (!this.window) return

    if (this.window.type === 'inventory') this.lastInventoryWindow = this.window

    this.client.queue('container_close', {
      window_id: this.window.id,
      window_type: this.window.type,
      server: false
    })
    this.window = null
    this.closedAt = Date.now()
  }

  waitFor(condition, timeout) {
    return new Promise(resolve => {
      const started = Date.now()
      const check = () => {
        if (condition()) return resolve(true)
        if (Date.now() - started > timeout) return resolve(false)
        setTimeout(check, 50)
      }
      check()
    })
  }

  // 1回クラフトする。table = 作業台の画面を開いている
  async craft(match, { table = false } = {}) {
    if (this.locked || Date.now() < (this.cooldownUntil || 0) || Date.now() < (this.craftBlockedUntil || 0)) {
      if (process.env.DEBUG) console.log(`[debug] クラフトしない: ${this.locked ? '操作中' : Date.now() < (this.cooldownUntil || 0) ? '待ち時間' : '失敗が続いた'}`)
      return false
    }
    this.locked = true

    try {
      const plan = this.planCraft(match, { table })
      if (!plan) {
        if (process.env.DEBUG) console.log(`[debug] クラフトのレシピがない(${table ? '作業台' : '持ち物'}、レシピ ${this.recipes?.length ?? '?'} 個)`)
        return false
      }

      if (table) {
        if (this.window?.type !== 'workbench') return false
      } else if (!(await this.openInventory())) {
        console.log('⚠️ インベントリを開けない')
        return false
      }

      const { recipe, outputName, placements } = plan
      const outputCount = recipe.output.count

      // 前に失敗したクラフトの材料が枠に残っていたら、持ち物に戻す
      if (!(await this.clearGrid())) return false

      // 1. 材料をクラフト枠に置く
      const placed = await this.request(placements.map(p => ({
        type_id: 'place',
        legacy_type_id: 1,
        count: 1,
        source: this.slotFor(p.from),
        destination: { slot_type: { container_id: 'crafting_input' }, slot: p.grid, stack_id: 0 }
      })))
      if (!placed) {
        this.noteCraftFailure()
        return false
      }

      const gridStacks = new Map()
      for (const container of placed.containers || []) {
        if (container.slot_type.container_id !== 'crafting_input') continue
        for (const slot of container.slots) gridStacks.set(slot.slot, slot.item_stack_id ?? 0)
      }

      // 2. 出来上がりを入れる場所(同じアイテムの山か空きスロット)
      const { id: outputId, meta: outputMeta } = this.idOf(outputName)
      // (前に失敗したスロットは、サーバーとずれているかもしれないので避ける)
      const suspect = this.suspectSlots || (this.suspectSlots = new Set())
      let destination = this.slots.findIndex(item => this.name(item) === outputName && item.count + outputCount <= this.maxStack(item))
      if (destination < 0) destination = this.slots.findIndex((item, i) => !item.network_id && !suspect.has(i))
      if (destination < 0) destination = this.slots.findIndex(item => !item.network_id)
      if (destination < 0) {
        console.log(`⚠️ 持ち物がいっぱいでクラフトできない(スロット${this.slots.length} 空き${this.slots.filter(it => !it.network_id).length} 怪しい${suspect.size} 出来上がり=${outputName})`)
        this.fullCraftAt = Date.now() // survival が先にいらない物を捨てる
        return false
      }

      const expect = {
        [destination]: {
          network_id: outputId,
          metadata: outputMeta,
          has_stack_id: true,
          block_runtime_id: this.blockHashOf(outputName),
          extra: NO_EXTRA
        }
      }

      // 3. クラフトして、出来上がりを取り出す
      const crafted = await this.request(null, {
        expect,
        build: requestId => [
          { type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: recipe.networkId, times_crafted: 1 },
          {
            type_id: 'results_deprecated',
            legacy_type_id: 19,
            result_items: [this.resultItem(outputName, outputCount, NO_EXTRA)],
            times_crafted: 1
          },
          ...placements.map(p => ({
            type_id: 'consume',
            legacy_type_id: 5,
            count: 1,
            source: { slot_type: { container_id: 'crafting_input' }, slot: p.grid, stack_id: gridStacks.get(p.grid) ?? 0 }
          })),
          {
            type_id: 'place',
            legacy_type_id: 1,
            count: outputCount,
            source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: requestId },
            destination: this.slotFor(destination)
          }
        ]
      })

      if (!crafted) {
        console.log(`⚠️ クラフト失敗: ${recipe.id} → スロット${destination} (${this.name(this.slots[destination]) || '空'})`)
        this.noteCraftFailure()
        suspect.add(destination)

        // クラフト枠に残った材料は、画面を閉じれば持ち物に戻る
        // (取り出そうとしても、失敗の後は status 49 で断られる)
        this.desynced = true
        return false
      }

      console.log(`🔨 クラフト: ${outputName} x${outputCount}`)
      return true
    } finally {
      // 失敗してクラフト枠に残った材料は、画面を閉じれば持ち物に戻る
      this.closeWindow()
      this.locked = false
    }
  }

  // クラフト枠(28〜40)に残っている物を持ち物に戻す。空にできたら true
  async clearGrid() {
    for (let slot = 28; slot <= 40; slot++) {
      const item = this.ui[slot]
      if (!item || !item.network_id || item.count <= 0) continue

      const back = this.slots.findIndex((other, i) => !other.network_id && (this.badSlots.get(i) || 0) < Date.now())
      if (back < 0) return false
      const template = item.network_id > 0 ? this.itemTemplate(item) : null
      const response = await this.request([{
        type_id: 'take',
        legacy_type_id: 0,
        count: item.count,
        source: { slot_type: { container_id: 'crafting_input' }, slot, stack_id: item.stack_id ?? 0 },
        destination: this.slotFor(back)
      }], template ? { expect: { [back]: template } } : {})
      if (!response) {
        // 取り出せない(入れ先の記録がずれている): 入れ先のいらない「捨てる」で足元に落として拾い直す
        await this.waitFor(() => false, 300)
        const dropped = await this.request([{
          type_id: 'drop', legacy_type_id: 3, count: item.count,
          source: { slot_type: { container_id: 'crafting_input' }, slot, stack_id: item.stack_id ?? 0 },
          randomly: false
        }])
        if (dropped) console.log(`🧹 クラフト枠に残っていた物を足元に落とした(枠${slot})`)
        else this.stuckGrid.set(slot, Date.now() + 10 * 60000) // 落とせもしない: 記録が古いので、しばらく使わない
        this.ui[slot] = EMPTY
        continue
      }
      this.ui[slot] = EMPTY
      console.log(`🧹 クラフト枠に残っていた物を戻した (枠${slot} → スロット${back})`)
    }
    return true
  }

  // まだエンチャントされていない(エンチャントできる)装備か
  canEnchant(item) {
    const name = this.name(item) || ''
    // 弱い素材(革・木・石・金)はエンチャントしない(レベルがもったいない)
    if (!/^(diamond|netherite|iron)_(helmet|chestplate|leggings|boots|sword|pickaxe|axe|shovel)$|^(bow|crossbow|trident|mace)$/.test(name)) return false
    return (this.itemTags(item).ench || []).length === 0
  }

  // 砥石にかける物か: 呪い(束縛27・消滅28)付き、または弱い素材なのにエンチャントが付いている物
  shouldGrind(item) {
    const name = this.name(item) || ''
    const ench = this.itemTags(item).ench || []
    if (ench.length === 0) return false
    if (ench.some(e => e.id === 27 || e.id === 28)) return true
    return /^(leather|golden|chainmail|wooden|stone)_/.test(name) && !/_(book)$/.test(name)
  }

  // 砥石の画面が開いている状態で、slot の物のエンチャントを落として、同じ場所に戻す
  async grind(slot) {
    if (this.window?.type !== 'grindstone') return false
    const item = this.slots[slot]
    if (!item.network_id) return false
    const name = this.name(item)

    const placed = await this.request([{
      type_id: 'place', legacy_type_id: 1, count: 1, source: this.slotFor(slot),
      destination: { slot_type: { container_id: 'grindstone_input' }, slot: 16, stack_id: 0 }
    }])
    if (!placed) return false
    let inputStack = 0
    for (const c of placed.containers || []) {
      if (c.slot_type.container_id === 'grindstone_input') for (const s of c.slots) if (s.slot === 16) inputStack = s.item_stack_id ?? 0
    }

    const template = this.itemTemplate(item)
    const done = await this.request(null, {
      expect: { [slot]: { ...template, extra: NO_EXTRA } },
      build: requestId => [
        { type_id: 'craft_grindstone_request', legacy_type_id: 14, recipe_network_id: 0, times_crafted: 1, cost: 0 },
        {
          type_id: 'results_deprecated', legacy_type_id: 19,
          result_items: [this.resultItem(name, 1, NO_EXTRA)],
          times_crafted: 1
        },
        { type_id: 'consume', legacy_type_id: 5, count: 1, source: { slot_type: { container_id: 'grindstone_input' }, slot: 16, stack_id: inputStack } },
        {
          type_id: 'place', legacy_type_id: 1, count: 1,
          source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: requestId },
          destination: this.slotFor(slot)
        }
      ]
    })
    if (!done) {
      console.log(`⚠️ 砥石で落とせなかった: ${name}`)
      // 砥石に置いたままの物を戻す
      await this.request([{
        type_id: 'take', legacy_type_id: 0, count: 1,
        source: { slot_type: { container_id: 'grindstone_input' }, slot: 16, stack_id: inputStack },
        destination: this.slotFor(slot)
      }], { expect: { [slot]: template } })
      return false
    }
    console.log(`🪨 砥石でエンチャントを落とした: ${name}`)
    return true
  }

  // エンチャント台の画面が開いている状態で、1つエンチャントする
  // from = { type: 'armor', slot } か { type: 'inventory', slot }。エンチャント後は同じ場所に戻す
  // level = 今の経験値レベル。うまくいったら true
  async enchant(from, level) {
    const lapisSlot = this.find('lapis_lazuli')
    if (lapisSlot < 0 || this.window?.type !== 'enchantment') return false

    const item = from.type === 'armor' ? this.armor[from.slot] : this.slots[from.slot]
    if (!item.network_id) return false
    const itemName = this.name(item)
    const source = from.type === 'armor'
      ? { slot_type: { container_id: 'armor' }, slot: from.slot, stack_id: item.stack_id ?? 0 }
      : this.slotFor(from.slot)

    // 1. 台に置く(エンチャントする物・ラピス)
    this.enchantOptions = null
    const placed = await this.request([{
      type_id: 'place', legacy_type_id: 1, count: 1, source,
      destination: { slot_type: { container_id: 'enchanting_input' }, slot: 14, stack_id: 0 }
    }])
    if (!placed) return false
    const lapisCount = Math.min(3, this.slots[lapisSlot].count)
    const lapisPlaced = await this.request([{
      type_id: 'place', legacy_type_id: 1, count: lapisCount, source: this.slotFor(lapisSlot),
      destination: { slot_type: { container_id: 'enchanting_lapis' }, slot: 15, stack_id: 0 }
    }])

    const stackOf = (response, type, slot) => {
      for (const c of response?.containers || []) {
        if (c.slot_type.container_id !== type) continue
        for (const s of c.slots) if (s.slot === slot) return s.item_stack_id ?? 0
      }
      return 0
    }
    const inputStack = stackOf(placed, 'enchanting_input', 14)
    const lapisStack = stackOf(lapisPlaced, 'enchanting_lapis', 15)

    // 台から持ち物へ戻す(失敗したとき・余ったラピス)
    const takeBack = async (type, slot, stack, count, template) => {
      const back = this.slots.findIndex(other => !other.network_id)
      if (back < 0 || count <= 0) return
      await this.request([{
        type_id: 'take', legacy_type_id: 0, count,
        source: { slot_type: { container_id: type }, slot, stack_id: stack },
        destination: this.slotFor(back)
      }], { expect: { [back]: template } })
    }
    const itemTemplate = this.itemTemplate(item)
    const lapisTemplate = this.itemTemplate(this.slots[lapisSlot].network_id ? this.slots[lapisSlot] : item)

    // 2. 選べるエンチャントを待って、払えるうちで一番強いものを選ぶ
    await this.waitFor(() => this.enchantOptions && this.enchantOptions.length > 0, 2000)
    const options = this.enchantOptions || []
    let choice = -1
    options.forEach((option, i) => {
      if (option.cost <= level && i + 1 <= (lapisPlaced ? lapisCount : 0)) choice = i
    })
    if (choice < 0) {
      if (process.env.DEBUG) console.log(`[debug] エンチャントを選べない(レベル ${level}、選択肢 ${options.map(o => o.cost).join('/') || 'なし'})`)
      await takeBack('enchanting_input', 14, inputStack, 1, itemTemplate)
      if (lapisPlaced) await takeBack('enchanting_lapis', 15, lapisStack, lapisCount, lapisTemplate)
      return false
    }
    const option = options[choice]
    if (process.env.DEBUG) console.log('[debug] エンチャントの選択肢: ' + JSON.stringify(options.map(o => ({ cost: o.cost, id: o.option_id, name: o.name, e: [...o.equip_enchants, ...o.held_enchants, ...o.self_enchants] }))))

    // 3. エンチャントする(ゲームと同じく、出来上がりはエンチャント台の枠に残る)
    const destination = { slot_type: { container_id: 'enchanting_input' }, slot: 14, stack_id: 0 }
    const done = await this.request(null, {
      build: requestId => [
        // option_id は定義では zigzag だが、実際はただの番号(-3241, 3241, -3242 = 6481, 6482, 6483)
        { type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: option.option_id >= 0 ? option.option_id * 2 : -option.option_id * 2 - 1, times_crafted: 1 },
        {
          type_id: 'results_deprecated', legacy_type_id: 19,
          result_items: [this.resultItem(itemName, 1, enchantedExtra(option))],
          times_crafted: 1
        },
        { type_id: 'consume', legacy_type_id: 5, count: 1, source: { slot_type: { container_id: 'enchanting_input' }, slot: 14, stack_id: inputStack } },
        { type_id: 'consume', legacy_type_id: 5, count: choice + 1, source: { slot_type: { container_id: 'enchanting_lapis' }, slot: 15, stack_id: lapisStack } },
        {
          type_id: 'place', legacy_type_id: 1, count: 1,
          source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: requestId },
          destination
        }
      ]
    })
    if (!done) {
      console.log(`⚠️ エンチャント失敗: ${itemName}`)
      await takeBack('enchanting_input', 14, inputStack, 1, itemTemplate)
      if (lapisPlaced) await takeBack('enchanting_lapis', 15, lapisStack, lapisCount, lapisTemplate)
      return false
    }
    console.log(`✨ エンチャントした: ${itemName} (${option.name || '選択肢' + (choice + 1)}、レベル ${option.cost})`)
    this.holdArmorUntil = 0 // 脱いでいた防具を着直してよい

    // 4. 台の枠から元の場所(防具なら着る)へ取り出す
    const resultStack = stackOf(done, 'enchanting_input', 14)
    const back = from.type === 'armor'
      ? { slot_type: { container_id: 'armor' }, slot: from.slot, stack_id: 0 }
      : this.slotFor(from.slot)
    await this.request([{
      type_id: 'take', legacy_type_id: 0, count: 1,
      source: { slot_type: { container_id: 'enchanting_input' }, slot: 14, stack_id: resultStack },
      destination: back
    }], from.type === 'armor' ? {} : { expect: { [from.slot]: itemTemplate } })
    // 余ったラピスを持ち物に戻す
    if (lapisPlaced && lapisCount > choice + 1) {
      const left = stackOf(done, 'enchanting_lapis', 15) || lapisStack
      await takeBack('enchanting_lapis', 15, left, lapisCount - choice - 1, lapisTemplate)
    }
    return true
  }

  // ==========================================================
  // アイテム使用 (食べる)
  // ==========================================================

  useHeldItem(playerPos) {
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'click_air',
          trigger_type: 'player_input',
          block_position: { x: 0, y: 0, z: 0 },
          face: 255,
          hotbar_slot: this.selected,
          hand: 'main_hand',
          held_item: this.held(),
          player_pos: playerPos,
          click_pos: { x: 0, y: 0, z: 0 },
          block_runtime_id: 0,
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
  }

  // 弓を引き終わって放す
  releaseHeldItem(playerPos) {
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_release',
        actions: [],
        transaction_data: {
          action_type: 'release',
          hotbar_slot: this.selected,
          held_item: this.held(),
          head_pos: playerPos
        }
      }
    })
  }

  consumeHeldItem(playerPos) {
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_release',
        actions: [],
        transaction_data: {
          action_type: 'consume',
          hotbar_slot: this.selected,
          held_item: this.held(),
          head_pos: playerPos
        }
      }
    })
  }
}

module.exports = { Inventory, FOODS, GOLDEN_APPLES }
