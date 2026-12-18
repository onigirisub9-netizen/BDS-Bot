// ============================================================
// 持ち物(サーバーが正しい持ち物を持ち、プレイヤーの操作(item_stack_request)を確かめて当てはめる)
//   inv:     36 枠(0〜8 がホットバー)
//   armor:   4 枠、offhand: 1 枠
//   ui:      カーソル(0)・作業台の材料(28〜40)・できた物(50)など、画面の中の枠
//   chest:   開いているチェストの中身(Array(27)。ワールドの物をそのまま触る)
// アイテム: { name, network_id, count, metadata, block_runtime_id, stack_id }
// ============================================================

let nextStackId = 1

const EMPTY = Object.freeze({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0 })

function makeItem(registry, name, count = 1) {
  const it = registry.item(name, count)
  if (!it) return null
  return { ...it, stack_id: nextStackId++ }
}

// 通信の形(ItemV4)
function wire(item) {
  if (!item || !item.count) return { ...EMPTY }
  return {
    network_id: item.network_id,
    count: item.count,
    metadata: item.metadata || 0,
    has_stack_id: true,
    stack_id: item.stack_id,
    block_runtime_id: item.block_runtime_id || 0,
    extra: itemNbt(item) ? { has_nbt: true, nbt: { version: 1, nbt: itemNbt(item) }, can_place_on: [], can_destroy: [], blocking_tick: 0n } : { has_nbt: 0, can_place_on: [], can_destroy: [], blocking_tick: 0n }
  }
}

// アイテムの名前・説明文(スクリプトの nameTag・setLore で付ける)を、Minecraft に見せる NBT にする
function itemNbt(item) {
  if (!item || (!item.customName && !(item.lore && item.lore.length))) return null
  const display = {}
  if (item.customName) display.Name = { type: 'string', value: String(item.customName) }
  if (item.lore && item.lore.length) display.Lore = { type: 'list', value: { type: 'string', value: item.lore.map(String) } }
  return { type: 'compound', name: '', value: { display: { type: 'compound', value: display } } }
}

// 通信の形 -> 自前の形(クリエイティブの一覧やレシピの結果から作る)
function fromWire(registry, w, count) {
  if (!w || !w.network_id) return null
  return {
    name: registry.itemName(w.network_id) || ('#' + w.network_id),
    network_id: w.network_id,
    count: count ?? w.count,
    metadata: w.metadata || 0,
    block_runtime_id: w.block_runtime_id || 0,
    stack_id: nextStackId++
  }
}

function same(a, b) {
  return a && b && a.network_id === b.network_id && (a.metadata || 0) === (b.metadata || 0) && (a.block_runtime_id || 0) === (b.block_runtime_id || 0)
}

const INV = new Set(['hotbar_and_inventory', 'hotbar', 'inventory'])
const CHEST = new Set(['container', 'barrel', 'shulker'])

class Inventory {
  constructor(registry) {
    this.r = registry
    this.inv = new Array(36).fill(null)
    this.armor = new Array(4).fill(null)
    this.offhand = [null]
    this.ui = new Map()
    this.chest = null // 開いているチェストの中身の配列(ワールドのチェストと同じ配列。写しは作らない)
    this.chestKey = null // 開いているチェストの場所 "x,y,z"
    this.selected = 0
  }

  held() { return this.inv[this.selected] }

  // 枠の場所(container_id の名前と番号) -> [配列か Map, 番号]
  where(slotType, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) return null
    const id = slotType?.container_id
    if (INV.has(id)) return slot < 36 ? [this.inv, slot] : null
    if (id === 'armor') return slot < 4 ? [this.armor, slot] : null
    if (id === 'offhand') return [this.offhand, 0]
    if (CHEST.has(id)) return this.chest && slot < this.chest.length ? [this.chest, slot] : null
    // 画面の枠は、知っている物だけ(カーソル 0・作業台の材料 28〜40・できた物 50)。
    // ほかの名前で同じ番号を指して、材料の枠に物を入れる、をさせない
    if (id === 'cursor') return slot === 0 ? [this.ui, 0] : null
    if (id === 'crafting_input') return slot >= 28 && slot <= 40 ? [this.ui, slot] : null
    if (id === 'creative_output' || id === 'crafting_output') return slot === 50 ? [this.ui, 50] : null
    return null
  }

  get(slotType, slot) {
    const w = this.where(slotType, slot)
    if (!w) return undefined
    const [box, i] = w
    return (box instanceof Map ? box.get(i) : box[i]) || null
  }

  put(slotType, slot, item) {
    const w = this.where(slotType, slot)
    if (!w) return false
    const [box, i] = w
    if (item && item.count <= 0) item = null
    if (box instanceof Map) { if (item) box.set(i, item); else box.delete(i) } else box[i] = item
    return true
  }

  // 拾った物・もらった物を入れる。入りきらなかった数を返す。変わった枠の番号を changed に入れる
  add(item, changed = []) {
    let left = item.count
    const max = this.r.maxStack(item.name)
    const order = [...Array(36).keys()]
    for (const i of order) {
      const cur = this.inv[i]
      if (left > 0 && cur && same(cur, item) && cur.count < max) {
        const n = Math.min(max - cur.count, left)
        cur.count += n
        left -= n
        changed.push(i)
      }
    }
    for (const i of order) {
      if (left > 0 && !this.inv[i]) {
        const n = Math.min(max, left)
        this.inv[i] = { ...item, count: n, stack_id: nextStackId++ }
        left -= n
        changed.push(i)
      }
    }
    return left
  }

  // ---- item_stack_request を当てはめる。返事(item_stack_response の1つ分)を返す ----
  // hooks: { drop(item), creative: bool }
  // 途中で1つでもおかしな操作があれば、全部やめて元に戻す(捨てた物も、成功したときだけ外に出す)
  handle(request, hooks = {}) {
    const drops = []
    const crafts = [] // この要求で作ったレシピ(材料が本当に使われたかを最後に確かめる)
    const consumed = [] // この要求で「使った」(consume)と送られてきた材料
    const touched = new Map() // container_id -> Set(slot)
    const touch = (slotType, slot) => {
      const id = slotType.container_id
      if (!touched.has(id)) touched.set(id, { slotType, slots: new Set() })
      touched.get(id).slots.add(slot)
    }
    const fail = () => ({ status: 'error', request_id: request.request_id })
    // 失敗したら元に戻せるように、写しを取っておく
    const backup = this.snapshot()
    try {
      if (!Array.isArray(request.actions) || request.actions.length > 100) throw new Error('操作が多すぎる')
      for (const a of request.actions) {
        const type = a.type_id
        if ('count' in a && (!Number.isInteger(a.count) || a.count <= 0)) throw new Error('数がおかしい')
        if (type === 'take' || type === 'place') {
          const src = this.get(a.source.slot_type, a.source.slot)
          const dst = this.get(a.destination.slot_type, a.destination.slot)
          if (src === undefined || dst === undefined || !src || a.count <= 0 || a.count > src.count) throw new Error('移せない')
          this.checkStack(a.source, src)
          this.checkStack(a.destination, dst)
          if (dst && !same(src, dst)) throw new Error('違う物の上には置けない')
          if (!this.fits(a.destination.slot_type, a.destination.slot, src)) throw new Error('その枠には入らない')
          if (isOutput(a.destination.slot_type)) throw new Error('できた物の枠には置けない')
          const max = this.r.maxStack(src.name)
          if ((dst?.count || 0) + a.count > max) throw new Error('入りきらない')
          if (dst) dst.count += a.count
          else this.put(a.destination.slot_type, a.destination.slot, { ...src, count: a.count, stack_id: a.count === src.count ? src.stack_id : nextStackId++ })
          src.count -= a.count
          if (src.count <= 0) this.put(a.source.slot_type, a.source.slot, null)
          touch(a.source.slot_type, a.source.slot)
          touch(a.destination.slot_type, a.destination.slot)
        } else if (type === 'swap') {
          const src = this.get(a.source.slot_type, a.source.slot)
          const dst = this.get(a.destination.slot_type, a.destination.slot)
          if (src === undefined || dst === undefined) throw new Error('入れかえられない')
          this.checkStack(a.source, src)
          this.checkStack(a.destination, dst)
          if (!this.fits(a.destination.slot_type, a.destination.slot, src) || !this.fits(a.source.slot_type, a.source.slot, dst)) throw new Error('その枠には入らない')
          if (isOutput(a.source.slot_type) || isOutput(a.destination.slot_type)) throw new Error('できた物の枠とは入れかえられない')
          this.put(a.source.slot_type, a.source.slot, dst)
          this.put(a.destination.slot_type, a.destination.slot, src)
          touch(a.source.slot_type, a.source.slot)
          touch(a.destination.slot_type, a.destination.slot)
        } else if (type === 'drop' || type === 'destroy' || type === 'consume') {
          const src = this.get(a.source.slot_type, a.source.slot)
          if (!src || a.count <= 0 || a.count > src.count) throw new Error('減らせない')
          this.checkStack(a.source, src)
          if (type === 'destroy' && !hooks.creative) throw new Error('クリエイティブでないと消せない')
          if (type === 'consume') {
            if (!isCraftingInput(a.source.slot_type, a.source.slot, hooks.workbench)) throw new Error('材料の枠でない所は使えない')
            consumed.push({ ...src, count: a.count })
          }
          src.count -= a.count
          if (type === 'drop') drops.push({ ...src, count: a.count, stack_id: nextStackId++ })
          if (src.count <= 0) this.put(a.source.slot_type, a.source.slot, null)
          touch(a.source.slot_type, a.source.slot)
        } else if (type === 'craft_creative') {
          if (!hooks.creative) throw new Error('クリエイティブでない')
          const w = this.r.creative.get(a.item_id)
          if (!w) throw new Error('クリエイティブの一覧にない')
          const item = fromWire(this.r, w, 1)
          item.count = this.r.maxStack(item.name)
          this.ui.set(50, item)
        } else if (type === 'craft_recipe' || type === 'craft_recipe_auto') {
          const recipe = this.r.recipes.get(a.recipe_network_id)
          const out = recipe?.output?.[0] ?? recipe?.output
          if (!out?.network_id) throw new Error('レシピがない')
          // 材料は、このあとに来る consume で減らす。数が合っているかは、材料の枠(ui)の中身で確かめる
          const times = Math.max(1, Math.min(64, a.times_crafted || 1))
          // 作業台を開いていないときは、2×2 で作れるものだけ
          if (!hooks.workbench && !fitsTwoByTwo(recipe)) throw new Error('作業台が要る')
          if (!this.hasIngredients(recipe, times, hooks.workbench)) throw new Error('材料が足りない')
          crafts.push({ recipe, times })
          this.ui.set(50, fromWire(this.r, out, out.count * times))
        } else if (type === 'results_deprecated' || type === 'create' || type === 'mine_block' || type === 'non_implemented' || type === 'optional') {
          // (結果の知らせ・道具の傷みなど。サーバー側では使わない)
        } else {
          throw new Error('まだ対応していない操作: ' + type)
        }
      }
      // 作ったなら、その分の材料が作業台の枠から本当に減っていること(consume を送らずに結果だけ取る、のを止める)
      if (crafts.length && !this.consumedFor(crafts, consumed)) throw new Error('材料が使われていない')
    } catch (e) {
      this.restore(backup)
      return { response: fail(), why: e.message }
    }
    for (const d of drops) hooks.drop?.(d)
    // 作った物を取り出さずに終わったら消す(作業台の「できた物」の枠に残さない)
    this.ui.delete(50)
    const containers = [...touched.values()].map(({ slotType, slots }) => ({
      slot_type: slotType,
      slots: [...slots].map(slot => {
        const item = this.get(slotType, slot)
        return { slot, hotbar_slot: slot, count: item?.count || 0, item_stack_id: item?.stack_id || 0, custom_name: '', filtered_custom_name: '', durability_correction: 0 }
      })
    }))
    return { response: { status: 'ok', request_id: request.request_id, containers } }
  }

  // 材料の枠(作業台 32〜40・2×2 は 28〜31)の中身が、レシピの材料を times 回分持っているか(ざっくり: 種類と数の合計)
  hasIngredients(recipe, times, workbench) {
    const inputs = (recipe.input || []).filter(i => i && i.type !== 'invalid' && i.count > 0)
    if (!inputs.length) return true
    if (recipe.type === 'shaped_recipes' && recipe.width && recipe.height) return this.shapeMatches(recipe, times, workbench)
    const have = []
    for (const [slot, item] of this.ui) if (item && (workbench ? slot >= 32 && slot <= 40 : slot >= 28 && slot <= 31)) have.push({ ...item })
    for (const want of inputs) {
      let need = want.count * times
      for (const h of have) {
        if (need <= 0) break
        if (!this.matches(want, h)) continue
        const n = Math.min(h.count, need)
        h.count -= n
        need -= n
      }
      if (need > 0) return false
    }
    return true
  }

  matches(want, item) {
    if (!item.count) return false
    // (名前の後ろに「:0」のような番号が付くことがある: minecraft:bamboo:0)
    if (want.descriptor_type === 'name' || want.name) return String(want.name || '').replace(/^minecraft:/, '').replace(/:\d+$/, '') === item.name
    if (want.descriptor_type === 'item_tag') return tagMatch(want.tag, item.name)
    if (want.network_id) return want.network_id === item.network_id
    return false // 分からない書き方の材料は、合わないことにする(何でも材料にできてしまわないように)
  }

  // 形のあるレシピ: 材料の枠の並びが、レシピの形(左右反対も可)と合っているか
  shapeMatches(recipe, times, workbench) {
    const size = workbench ? 3 : 2
    const first = workbench ? 32 : 28
    const grid = []
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) grid.push(this.ui.get(first + r * size + c) || null)
    const used = grid.map((it, i) => (it ? i : -1)).filter(i => i >= 0)
    if (!used.length) return false
    const rows = used.map(i => Math.floor(i / size)), cols = used.map(i => i % size)
    const top = Math.min(...rows), left = Math.min(...cols)
    const h = Math.max(...rows) - top + 1, w = Math.max(...cols) - left + 1
    if (w !== recipe.width || h !== recipe.height) return false
    const cell = (r, c) => grid[(top + r) * size + (left + c)]
    const tryShape = mirror => {
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const want = recipe.input[r * w + (mirror ? w - 1 - c : c)]
          const have = cell(r, c)
          const empty = !want || want.type === 'invalid' || !(want.count > 0)
          if (empty) { if (have) return false; continue }
          if (!have || have.count < want.count * times || !this.matches(want, have)) return false
        }
      }
      return true
    }
    return tryShape(false) || tryShape(true)
  }

  // 「使った」(consume)と送られてきた材料が、作ったレシピの材料の分をまかなっているか
  // (材料の枠から持ち物に戻しただけのものは数えない)
  consumedFor(crafts, consumed) {
    const removed = consumed.map(c => ({ ...c }))
    for (const { recipe, times } of crafts) {
      for (const want of (recipe.input || []).filter(i => i && i.type !== 'invalid' && i.count > 0)) {
        let need = want.count * times
        for (const r of removed) {
          if (need <= 0) break
          if (!this.matches(want, r)) continue
          const n = Math.min(r.count, need)
          r.count -= n
          need -= n
        }
        if (need > 0) return false
      }
    }
    return true
  }

  // 要求に書かれた束の番号が、今その枠にある物と合っているか(正の番号のときだけ。負の番号は同じ要求の中の予想の番号)
  checkStack(info, item) {
    const id = info?.stack_id
    if (!(id > 0) || !item) return
    if (item.stack_id !== id) throw new Error('枠の中身が変わっている(古い操作)')
  }

  // 防具の枠には防具だけ
  fits(slotType, slot, item) {
    if (!item) return true
    if (slotType?.container_id !== 'armor') return true
    const kinds = [/helmet|carved_pumpkin|_head$|skull/, /chestplate|elytra/, /leggings/, /boots/]
    return !!kinds[slot]?.test(item.name)
  }

  snapshot() {
    const copy = a => a.map(x => (x ? { ...x } : null))
    return { inv: copy(this.inv), armor: copy(this.armor), offhand: copy(this.offhand), ui: new Map([...this.ui].map(([k, v]) => [k, { ...v }])), chest: this.chest ? copy(this.chest) : null }
  }

  // 画面の枠(カーソル・作業台の材料)に残った物を持ち物に戻す。入りきらなかった物の一覧を返す
  returnUi(changed = []) {
    const overflow = []
    for (const [slot, item] of this.ui) {
      if (item && slot !== 50) {
        const left = this.add(item, changed)
        if (left > 0) overflow.push({ ...item, count: left })
      }
      this.ui.delete(slot)
    }
    return overflow
  }

  restore(s) {
    this.inv.splice(0, 36, ...s.inv)
    this.armor.splice(0, 4, ...s.armor)
    this.offhand[0] = s.offhand[0]
    this.ui = s.ui
    if (this.chest && s.chest) this.chest.splice(0, this.chest.length, ...s.chest)
  }

  // 保存の形
  toJSON() {
    const save = a => a.map(x => (x ? { name: x.name, count: x.count, metadata: x.metadata || 0, block: x.block_runtime_id || 0 } : null))
    // (カーソル・作業台の上の物も保存する。落ちても消えないように。読み込むときは持ち物に戻す)
    const ui = save([...this.ui].filter(([slot, x]) => slot !== 50 && x).map(([, x]) => x))
    return { inv: save(this.inv), armor: save(this.armor), offhand: save(this.offhand), ui, selected: this.selected }
  }

  load(data) {
    if (!data) return
    const load = x => {
      if (!x) return null
      const it = this.r.item(x.name, x.count, x.metadata)
      if (!it) return null
      if (x.block) it.block_runtime_id = x.block
      return { ...it, stack_id: nextStackId++ }
    }
    if (data.inv) data.inv.forEach((x, i) => { if (i < 36) this.inv[i] = load(x) })
    if (data.armor) data.armor.forEach((x, i) => { if (i < 4) this.armor[i] = load(x) })
    if (data.offhand) this.offhand[0] = load(data.offhand[0])
    this.selected = Number.isInteger(data.selected) && data.selected >= 0 && data.selected <= 8 ? data.selected : 0
    // (前に画面の上にあった物は、持ち物に戻す。入りきらない分は返して、呼ぶ側が足もとに落とす)
    const overflow = []
    for (const x of data.ui || []) {
      const it = load(x)
      if (!it) continue
      const left = this.add(it)
      if (left > 0) overflow.push({ ...it, count: left })
    }
    return overflow
  }
}

function isOutput(slotType) {
  return slotType?.container_id === 'creative_output' || slotType?.container_id === 'crafting_output'
}

// 作業台の材料の枠: 2×2 は 28〜31、作業台(3×3)は 32〜40
function isCraftingInput(slotType, slot, workbench) {
  if (slotType?.container_id !== 'crafting_input') return false
  return workbench ? slot >= 32 && slot <= 40 : slot >= 28 && slot <= 31
}

// 2×2 の枠で作れるレシピか
function fitsTwoByTwo(recipe) {
  if (recipe.width !== undefined || recipe.height !== undefined) return (recipe.width || 1) <= 2 && (recipe.height || 1) <= 2
  return (recipe.input || []).filter(i => i && i.type !== 'invalid' && i.count > 0).length <= 4
}

// アイテムのタグ(よく使うものだけ。名前の形で見分ける)
function tagMatch(tag, name) {
  const t = String(tag).replace(/^minecraft:/, '')
  if (t === 'planks') return /_planks$/.test(name)
  if (t === 'logs' || t === 'logs_that_burn') return /(_log|_wood|_stem|_hyphae)$/.test(name) && (t === 'logs' || !/crimson|warped/.test(name))
  if (t === 'wooden_slabs') return /_slab$/.test(name) && !/stone|brick|quartz|sandstone|deepslate|tuff|blackstone|copper|purpur|prismarine|mud|nether|cobble|andesite|diorite|granite|concrete|wool/.test(name)
  if (t === 'wool') return /_wool$/.test(name)
  if (t === 'coals') return name === 'coal' || name === 'charcoal'
  if (t === 'stone_tool_materials' || t === 'stone_crafting_materials') return /^(cobblestone|cobbled_deepslate|blackstone)$/.test(name)
  if (t === 'soul_fire_base_blocks') return name === 'soul_sand' || name === 'soul_soil'
  if (t === 'arrow') return name === 'arrow'
  return name.includes(t.replace(/s$/, ''))
}

module.exports = { Inventory, makeItem, wire, fromWire, same, EMPTY }
