// ============================================================
// 1.16.201・1.16.210 の通信の形を、bot が使う形(1.16.220 以降)に読みかえる
//
// 1.16.220 より前は、アイテムの書き方がまったく違う:
//   今:   { network_id, count, metadata, has_stack_id, stack_id, block_runtime_id, extra: { has_nbt, nbt, ... } }
//   古い: { network_id, auxiliary_value(= metadata << 8 | count), has_nbt, nbt, can_place_on, can_destroy }
//         持ち物の一覧は { stack_id(1.16.201 は runtime_id), item } で包まれている
// ほかにも、復活(respawn)の位置が x・y・z、持ち物の操作(inventory_transaction)の並び、
// 持ち物の枠の種類が番号、などが違う。送る前・受け取った後に、ここで形をそろえる
// (1.16.201 は 1.16.210 よりさらに古く、違う所が多い)
// ============================================================

// 持ち物の枠の種類の名前(1.16.201 は番号で送る。並びは 1.16.210 の ContainerSlotType と同じ)
const SLOT_TYPES = ['anvil_input', 'anvil_material', 'anvil_result', 'smithing_table_input', 'smithing_table_material', 'smithing_table_result',
  'armor', 'container', 'beacon_payment', 'brewing_input', 'brewing_result', 'brewing_fuel', 'hotbar_and_inventory', 'crafting_input',
  'crafting_output', 'recipe_construction', 'recipe_nature', 'recipe_items', 'recipe_search', 'recipe_search_bar', 'recipe_equipment',
  'enchanting_input', 'enchanting_lapis', 'furnace_fuel', 'furnace_ingredient', 'furnace_output', 'horse_equip', 'hotbar', 'inventory',
  'shulker', 'trade_ingredient1', 'trade_ingredient2', 'trade_result', 'offhand', 'compcreate_input', 'compcreate_output',
  'elemconstruct_output', 'matreduce_input', 'matreduce_output', 'labtable_input', 'loom_input', 'loom_dye', 'loom_material',
  'loom_result', 'blast_furnace_ingredient', 'smoker_ingredient', 'trade2_ingredient1', 'trade2_ingredient2', 'trade2_result',
  'grindstone_input', 'grindstone_additional', 'grindstone_result', 'stonecutter_input', 'stonecutter_result', 'cartography_input',
  'cartography_additional', 'cartography_result', 'barrel', 'cursor', 'creative_output']

// 型の中の名前つきの項目(container の1段目)を名前 → 型 で引く
function fieldsOf(type) {
  return new Map((Array.isArray(type) && type[0] === 'container' ? type[1] : []).filter(f => f.name).map(f => [f.name, f.type]))
}

function legacyFixes(types) {
  const itemJson = JSON.stringify(types.Item || '')
  if (!itemJson.includes('auxiliary_value')) return null // 1.16.220 以降: 読みかえは要らない
  const v201 = !!types.ItemStackRequests // 1.16.201 だけにある型
  // 盾(これだけ後ろに blocking_tick が付く)の番号
  const shieldId = Number(/"(\d+)":\["container",\[\{"name":"blocking_tick"/.exec(itemJson)?.[1] ?? -1)
  // 窓の番号 ⇔ 名前(1.16.210 までの持ち物の操作は窓を番号で書く)
  const windowMap = (Array.isArray(types.WindowID) && types.WindowID[1]?.mappings) || {}
  const windowName = Object.fromEntries(Object.entries(windowMap).map(([n, name]) => [Number(n), name]))
  const windowNumber = Object.fromEntries(Object.entries(windowMap).map(([n, name]) => [name, Number(n)]))
  // 窓を番号(varint)で書く版。1.16.210 は持ち物の操作の一覧が { network_ids, actions } で包まれている
  const numberedActionWindow = JSON.stringify(types.TransactionActions || types.Transaction || '').includes('"inventory_id","type":"varint"')
  const wrappedActions = Array.isArray(types.TransactionActions) && types.TransactionActions[0] === 'container'
  const startGame = fieldsOf(types.packet_start_game)
  const respawnXYZ = fieldsOf(types.packet_respawn).has('x')
  const craftCreativeOld = JSON.stringify(types.ItemStackRequests || '').includes('creative_item_network_id')
  // その版で使える持ち物の操作の種類(1.16.201 には mine_block が無い)
  const stackActionMap = /"type_id","type":\["mapper",\{"type":"u8","mappings":(\{[^}]*\})/.exec(JSON.stringify(types.ItemStackRequests || types.ItemStackRequest || ''))?.[1]
  const stackActions = new Set(Object.values(stackActionMap ? JSON.parse(stackActionMap) : {}))
  // 入力の印の一覧(版によって { 名前: 値 } か [名前, ...])
  const flagList = types.InputFlag?.[1]?.flags || {}
  const inputFlags = new Set(Array.isArray(flagList) ? flagList : Object.keys(flagList))
  const latencyFields = fieldsOf(types.packet_network_stack_latency)
  // スキンの premium: minecraft-data の 1.16.210 までの定義は文字列になっている(本物は真偽値 1 バイト)。
  // 空の文字列は長さ 0 の 1 バイト(0)で、false と同じ中身になるので、'' で送る(bot のスキンは premium ではない)
  const premiumString = fieldsOf(types.Skin).get('premium') === 'string'
  // スキン画像の中身も文字(string)の型になっていて、画像の生のバイトを正しく書けない(UTF-8 に化ける)。
  // 入った後のスキン変更(player_skin)は送らない(入るときのスキンはログインの情報で別に送っている)
  const skinAsString = fieldsOf(types.SkinImage).get('data') === 'string'

  // ---- アイテム ----
  const isLegacyItem = v => v && typeof v === 'object' && !Array.isArray(v) && 'auxiliary_value' in v && 'network_id' in v
  const isLegacyStack = v => v && typeof v === 'object' && !Array.isArray(v) && 'item' in v && ('runtime_id' in v || 'stack_id' in v) && Object.keys(v).length === 2 && v.item && typeof v.item === 'object' && 'network_id' in v.item
  const modernItem = (it, stackId = 0) => {
    if (!it.network_id) return { network_id: 0 }
    const aux = it.auxiliary_value | 0
    const extra = { has_nbt: it.has_nbt, nbt: it.nbt, can_place_on: it.can_place_on || [], can_destroy: it.can_destroy || [] }
    if (it.blocking_tick !== undefined) extra.blocking_tick = it.blocking_tick
    return { network_id: it.network_id, count: aux & 0xff, metadata: aux >> 8, has_stack_id: stackId ? 1 : 0, stack_id: stackId, block_runtime_id: 0, extra }
  }
  const legacyItem = it => {
    if (!it.network_id) return { network_id: 0 }
    const extra = it.extra || {}
    const hasNbt = extra.has_nbt === true || extra.has_nbt === 'true' || extra.has_nbt === 1
    const out = {
      network_id: it.network_id,
      auxiliary_value: ((it.metadata | 0) << 8) | ((it.count ?? 1) & 0xff),
      has_nbt: hasNbt ? 'true' : 'false',
      can_place_on: extra.can_place_on || [],
      can_destroy: extra.can_destroy || []
    }
    if (hasNbt) out.nbt = extra.nbt
    if (it.network_id === shieldId) out.blocking_tick = BigInt(extra.blocking_tick ?? 0)
    return out
  }
  const isModernItem = v => v && typeof v === 'object' && !Array.isArray(v) && 'network_id' in v && !('auxiliary_value' in v) &&
    ('count' in v || 'metadata' in v || 'has_stack_id' in v || 'extra' in v || (v.network_id === 0 && Object.keys(v).length === 1))
  // 中身をたどって、アイテムを読みかえる(fn が値を返したらその値に置きかえる)
  const mapDeep = (value, fn, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 12 || Buffer.isBuffer(value)) return value
    const swapped = fn(value)
    if (swapped !== undefined) return swapped
    if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) value[i] = mapDeep(value[i], fn, depth + 1); return value }
    // (NBT の中身は読みかえない)
    for (const k in value) if (k !== 'nbt' && value[k] && typeof value[k] === 'object') value[k] = mapDeep(value[k], fn, depth + 1)
    return value
  }
  const toModern = v => {
    if (isLegacyStack(v)) return modernItem(v.item, v.stack_id ?? v.runtime_id ?? 0)
    if (isLegacyItem(v)) return modernItem(v)
  }
  const toLegacy = v => { if (isModernItem(v)) return legacyItem(v) }

  const windowToName = w => (typeof w === 'number' ? (windowName[w] ?? w) : w)
  // 知らない窓の名前は null(0 = 普通の持ち物 と取り違えない。その操作は送らない)
  const windowToNumber = w => (typeof w === 'string' ? (windowNumber[w] ?? null) : w)
  // 枠の種類の名前 → 1.16.201 の番号。表に無い名前は null(その操作は送らない。別の枠(番号 0 = 金床)と取り違えないように)
  const slotToNumber = t => {
    const v = typeof t === 'object' && t ? t.container_id : t
    if (typeof v === 'number') return v
    const i = SLOT_TYPES.indexOf(v)
    return i < 0 ? null : i
  }

  // ---- 受け取った物を今の形に ----
  const receive = (name, p) => {
    if (!p || typeof p !== 'object') return
    if (name === 'creative_content' && Array.isArray(p.items)) {
      p.items = p.items.map(s => ({ entry_id: s.entry_id ?? s.runtime_id ?? s.stack_id ?? 0, item: isLegacyItem(s.item) ? modernItem(s.item) : s.item }))
      return
    }
    if (name === 'start_game') {
      // ブロックを壊すのをサーバーが決める仕組みは 1.16.210 から。それより前は昔のやり方(player_action)で壊す
      if (!startGame.has('server_authoritative_block_breaking')) p.server_authoritative_block_breaking = false
      // 独自のブロックの一覧(1.16.210 までは block_palette)。番号の並びには、まだ数えていない(普通の BDS は空)
      if (p.block_palette?.length) console.log(`⚠️ このサーバーには独自のブロックが ${p.block_palette.length} 種類ある(1.16 の版では数えていないので、ブロックの名前がずれることがある)`)
      return
    }
    if (name === 'respawn' && respawnXYZ && !p.position) p.position = { x: p.x, y: p.y, z: p.z }
    if (name === 'inventory_content' && p.inventory_id !== undefined && p.window_id === undefined) p.window_id = p.inventory_id
    if (name === 'mob_equipment' && p.windows_id !== undefined && p.window_id === undefined) p.window_id = p.windows_id
    if (name === 'inventory_transaction' && p.transaction) {
      const t = p.transaction
      if (v201 && !t.legacy) {
        p.transaction = { legacy: { legacy_request_id: t.legacy_request_id, legacy_transactions: t.legacy_transactions }, transaction_type: t.transaction_type, actions: t.inventory_actions || [], transaction_data: t.transaction_data }
      }
      if (wrappedActions && p.transaction.actions && !Array.isArray(p.transaction.actions)) p.transaction.actions = p.transaction.actions.actions || []
      if (numberedActionWindow) for (const a of p.transaction.actions || []) if (a.inventory_id !== undefined) a.inventory_id = windowToName(a.inventory_id)
    }
    if (name === 'item_stack_response' && v201) {
      for (const r of p.responses || []) {
        if (r.status === undefined) r.status = r.result === 0 ? 'ok' : 'error'
        for (const c of r.containers || []) if (c.slot_type === undefined) c.slot_type = SLOT_TYPES[c.container_id] ?? c.container_id
      }
    }
    mapDeep(p, toModern)
  }

  // 写しを作る(structuredClone は Buffer を Uint8Array に変えてしまい、書くときに困るので自前で)
  const clone = v => {
    if (Buffer.isBuffer(v)) return Buffer.from(v)
    if (Array.isArray(v)) return v.map(clone)
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const out = {}
      for (const k in v) out[k] = clone(v[k])
      return out
    }
    return v
  }

  // ---- 送る物を古い形に(写しを返す。その版では送れない物は null) ----
  const prepare = (name, params) => {
    const p = clone(params)
    mapDeep(p, toLegacy)
    if (name === 'respawn' && respawnXYZ && p.position) { Object.assign(p, { x: p.position.x, y: p.position.y, z: p.position.z }); delete p.position }
    if (name === 'interact' && v201 && p.target_runtime_entity_id === undefined) p.target_runtime_entity_id = p.target_entity_id
    if (name === 'mob_equipment' && v201 && p.windows_id === undefined) p.windows_id = p.window_id
    if (name === 'player_skin' && skinAsString) return null
    if (name === 'player_skin' && premiumString && p.skin) p.skin.premium = ''
    if (name === 'network_stack_latency' && latencyFields.has('unknown_flag') && p.unknown_flag === undefined) p.unknown_flag = p.needs_response ? 1 : 0
    if (name === 'inventory_transaction' && p.transaction) {
      const t = p.transaction
      if (numberedActionWindow) {
        for (const a of t.actions || []) if (a.inventory_id !== undefined) a.inventory_id = windowToNumber(a.inventory_id)
        if ((t.actions || []).some(a => a.inventory_id === null)) return null
      }
      if (wrappedActions && Array.isArray(t.actions)) t.actions = { network_ids: false, actions: t.actions }
      if (v201) {
        p.transaction = {
          legacy_request_id: t.legacy?.legacy_request_id ?? 0,
          legacy_transactions: t.legacy?.legacy_transactions,
          transaction_type: t.transaction_type,
          network_ids: false,
          inventory_actions: t.actions || [],
          transaction_data: t.transaction_data
        }
      }
    }
    // その版に無い操作の種類がある頼みは、丸ごと送らない(1.16.210 も)
    if (name === 'item_stack_request' && !v201) {
      p.requests = (p.requests || []).filter(r => (r.actions || []).length > 0 && r.actions.every(a => stackActions.has(a.type_id)))
      if (p.requests.length === 0) return null
    }
    if (name === 'item_stack_request' && v201) {
      // その版に無い操作(mine_block など)・番号にできない枠の操作が1つでもある頼みは、丸ごと送らない
      // (一部だけ送ると、前の操作(カーソルへ取る)が無いまま後の操作(置く)が届いて食い違う。bot は返事が来なければ待ち時間で諦める)
      const convert = a => {
        if (!stackActions.has(a.type_id)) return false
        for (const k of ['source', 'destination']) {
          const s = a[k]
          if (!s || s.container_id !== undefined) continue
          const id = slotToNumber(s.slot_type)
          if (id === null) return false
          a[k] = { container_id: id, slot_id: s.slot, stack_id: s.stack_id }
        }
        if (a.type_id === 'craft_creative' && craftCreativeOld && a.creative_item_network_id === undefined) a.creative_item_network_id = a.item_id
        return true
      }
      p.requests = (p.requests || []).filter(r => (r.actions || []).length > 0 && r.actions.every(convert))
      if (p.requests.length === 0) return null
    }
    // 1段目の varint・zigzag32 に BigInt を渡すと書けない(1.16.201 は entity の番号が varint)
    for (const [field, type] of fieldsOf(types['packet_' + name])) {
      if (typeof p[field] === 'bigint' && (type === 'varint' || type === 'zigzag32')) p[field] = Number(p[field])
    }
    // 入力の印: その版に無い印は書けないので落とす
    if (name === 'player_auth_input' && Array.isArray(p.input_data)) {
      p.input_data = p.input_data.filter(f => inputFlags.has(f))
    }
    return p
  }

  return { prepare, receive, v201 }
}

module.exports = { legacyFixes, SLOT_TYPES }
