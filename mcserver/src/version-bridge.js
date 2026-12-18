'use strict'
// 版がちがう Minecraft(たとえば 1.26.70 のサーバーに 1.26.60 の人)のための読みかえ
//   サーバーの中はいつも「本体の版」(game.registry)の番号で考える。その人の版の番号とは、ここで入口と出口で読みかえる
//   - アイテムの番号(network_id): 名前で合わせる
//   - レシピの番号: レシピの名前(recipe_id)で合わせる
//   - クリエイティブの一覧の番号: アイテムの名前・metadata・ブロックで合わせる
//   入る流れの表(item_registry・creative_content・crafting_data など)は、その人の版の物をそのまま送る(player.js)

// アイテムが入っているパケット(出口: サーバー → その人)
const OUT = new Set(['add_item_entity', 'inventory_content', 'inventory_slot', 'mob_equipment', 'mob_armor_equipment', 'add_player', 'player_hotbar', 'take_item_entity', 'update_equip'])
// アイテムが入っているパケット(入口: その人 → サーバー)
const IN = new Set(['inventory_transaction', 'mob_equipment', 'mob_armor_equipment', 'item_stack_request', 'player_auth_input', 'book_edit'])

class VersionBridge {
  constructor(main, theirs) {
    this.main = main // サーバーの本体の表
    this.theirs = theirs // その人の版の表
    const map = (from, to) => {
      const m = new Map()
      for (const [id, name] of from.itemNames) { const t = to.items.get(name); if (t && t.id !== id) m.set(id, t.id) }
      return m
    }
    this.toTheirs = map(main, theirs)
    this.toMain = map(theirs, main)
    this.recipeToMain = new Map()
    for (const [key, id] of theirs.recipeKey || []) { const m = main.recipeKey?.get(key); if (m !== undefined) this.recipeToMain.set(id, m) }
    this.creativeToMain = new Map()
    for (const [key, id] of theirs.creativeKey || []) { const m = main.creativeKey?.get(key); if (m !== undefined) this.creativeToMain.set(id, m) }
    this.same = !this.toTheirs.size && !this.toMain.size
  }

  // (中を全部たどって network_id を読みかえる。元のパケットは変えずに写しを作る)
  static walk(v, map, depth = 0) {
    if (depth > 12 || v === null || typeof v !== 'object') return v
    if (Buffer.isBuffer(v) || typeof v === 'bigint') return v
    if (Array.isArray(v)) { let out = null; for (let i = 0; i < v.length; i++) { const n = VersionBridge.walk(v[i], map, depth + 1); if (n !== v[i]) { out = out || v.slice(); out[i] = n } } return out || v }
    let out = null
    for (const k of Object.keys(v)) {
      let n = v[k]
      if (k === 'network_id' && typeof n === 'number' && map.has(n)) n = map.get(n)
      else if (n && typeof n === 'object') n = VersionBridge.walk(n, map, depth + 1)
      if (n !== v[k]) { out = out || { ...v }; out[k] = n }
    }
    return out || v
  }

  out(name, params) {
    if (this.same || !OUT.has(name)) return params
    return VersionBridge.walk(params, this.toTheirs)
  }

  in(name, params) {
    if (!IN.has(name)) return params
    let p = this.same ? params : VersionBridge.walk(params, this.toMain)
    // レシピ・クリエイティブの番号
    const fix = req => {
      for (const a of req?.actions || []) {
        if (a.recipe_network_id !== undefined && this.recipeToMain.has(a.recipe_network_id)) a.recipe_network_id = this.recipeToMain.get(a.recipe_network_id)
        if (a.type_id === 'craft_creative' && a.item_id !== undefined && this.creativeToMain.has(a.item_id)) a.item_id = this.creativeToMain.get(a.item_id)
      }
    }
    if (name === 'item_stack_request') for (const r of p.requests || []) fix(r)
    if (name === 'player_auth_input' && p.item_stack_request) fix(p.item_stack_request)
    return p
  }
}

module.exports = { VersionBridge }
