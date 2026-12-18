'use strict'
// ============================================================
// アドオン・mod を読む
//   置き場所: <データのフォルダ>/addons/
//     - 統合版のアドオン: フォルダ・.mcpack・.mcaddon・.zip(ビヘイビアパック・リソースパック)
//     - Java 版の mod: .jar(Fabric・Forge・NeoForge)。中のデータ(アイテム・ブロック・レシピ・名前・テクスチャ)を
//       統合版のアドオンの形に作り直して使う。mod のプログラム(Java のコード)は動かせない(.js のプラグインで書く)
// ============================================================
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { readZip, writeZip } = require('./zip')

const T = {
  byte: v => ({ type: 'byte', value: v ? 1 : 0 }),
  int: v => ({ type: 'int', value: v | 0 }),
  float: v => ({ type: 'float', value: Number(v) || 0 }),
  str: v => ({ type: 'string', value: String(v) }),
  comp: v => ({ type: 'compound', value: v }),
  emptyList: () => ({ type: 'list', value: { type: 'end', value: [] } })
}
const BOM = String.fromCharCode(0xfeff)

// コメント入りの JSON も読む(アドオンの JSON は // コメントを使うことがある)
function parseJson(buf) {
  let s = buf.toString('utf8')
  if (s.startsWith(BOM)) s = s.slice(1)
  try { return JSON.parse(s) } catch (_) {}
  let out = '', inStr = false, esc = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inStr) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
    if (c === '"') { inStr = true; out += c; continue }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; continue }
    out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

function parseLang(buf) {
  const out = {}
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    const t = line.replace(/\s*##.*$/, '')
    const i = t.indexOf('=')
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).replace(/\t.*$/, '').trim()
  }
  return out
}

// bedrock-protocol は UUID を 8 バイトずつ逆の順で書くので、本当の UUID になるように並べかえて渡す
function protoUuid(uuid) {
  const h = String(uuid).replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(h)) return uuid
  const rev = s => s.match(/../g).reverse().join('')
  const x = rev(h.slice(0, 16)) + rev(h.slice(16))
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20)
}

// 名前から決まる UUID(Java の mod から作るパック用。毎回同じになるように)
function nameUuid(name) {
  const h = crypto.createHash('sha1').update('bdsbot-mcserver:' + name).digest('hex')
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-5' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32)
}

const CATEGORY = { construction: 1, nature: 2, equipment: 3, items: 4 }
const reEsc = s => s.replace(/[.]/g, '\\.')

class AddonManager {
  constructor(game, dir) {
    this.game = game
    this.dir = dir
    this.packs = []
    this.resourcePacks = []
    this.lang = {}
    this.items = []
    this.blocks = []
    this.entities = []
    this.recipes = { shaped: [], shapeless: [] }
    this.problems = []
  }

  log(msg) { this.game.log(msg) }

  load() {
    fs.mkdirSync(this.dir, { recursive: true })
    const readme = path.join(this.dir, 'README.txt')
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, README)
    for (const entry of fs.readdirSync(this.dir).sort()) {
      if (entry.startsWith('.') || entry.startsWith('_') || entry === 'README.txt') continue
      const full = path.join(this.dir, entry)
      try {
        const st = fs.statSync(full)
        if (st.isDirectory()) this.addFiles(readDir(full), entry)
        else if (/\.(mcpack|mcaddon|zip)$/i.test(entry)) this.addFiles(expand(readZip(fs.readFileSync(full))), entry)
        else if (/\.jar$/i.test(entry)) this.addJavaMod(readZip(fs.readFileSync(full)), entry)
      } catch (e) {
        this.problems.push(entry + ': ' + e.message)
        this.log('⚠️ アドオン ' + entry + ' を読めません: ' + e.message)
      }
    }
  }

  addFiles(files, from) {
    const roots = Object.keys(files).filter(f => /(^|\/)manifest\.json$/i.test(f)).map(f => f.replace(/manifest\.json$/i, ''))
    roots.sort((a, b) => b.length - a.length)
    const used = new Set()
    for (const root of roots) {
      let manifest
      try { manifest = parseJson(files[root + 'manifest.json']) } catch (e) { this.problems.push(from + ': manifest.json が読めません'); continue }
      const mods = manifest.modules || []
      const kind = mods.some(m => m.type === 'resources') ? 'resources' : mods.some(m => m.type === 'data' || m.type === 'script' || m.type === 'javascript') ? 'data' : null
      if (!kind) continue
      const packFiles = {}
      for (const f of Object.keys(files)) if (f.startsWith(root) && !used.has(f)) { packFiles[f.slice(root.length)] = files[f]; used.add(f) }
      const h = manifest.header || {}
      const scriptMod = mods.find(m => (m.type === 'script' || m.type === 'javascript') && m.entry)
      this.packs.push({ kind, uuid: String(h.uuid || nameUuid(from + root)), version: (Array.isArray(h.version) ? h.version : [1, 0, 0]).join('.'), name: String(h.name || from), files: packFiles, from, scripts: !!scriptMod, scriptEntry: scriptMod ? String(scriptMod.entry) : null })
    }
  }

  apply(registry) {
    this.r = registry
    const res = this.packs.filter(p => p.kind === 'resources')
    const data = this.packs.filter(p => p.kind === 'data')
    for (const p of res) for (const [f, buf] of Object.entries(p.files)) {
      const m = f.match(/^texts\/([A-Za-z_]+)\.lang$/)
      if (m) Object.assign(this.lang[m[1]] = this.lang[m[1]] || {}, parseLang(buf))
    }
    for (const p of res) {
      const zip = writeZip(p.files)
      this.resourcePacks.push({ uuid: p.uuid, version: p.version, name: p.name, zip, size: zip.length, hash: crypto.createHash('sha256').update(zip).digest() })
    }
    const clientEntities = new Set()
    for (const p of res) for (const [f, buf] of Object.entries(p.files)) {
      if (!/^entity\/.*\.json$/.test(f)) continue
      try { const id = parseJson(buf)?.['minecraft:client_entity']?.description?.identifier; if (id) clientEntities.add(id) } catch (_) {}
    }
    let nextItem = Math.max(...registry.itemList.map(i => i.runtime_id)) + 1
    let nextBlock = 10000
    const ae = registry.load('available_entity_identifiers')
    let nextRid = Math.max(...ae.nbt.value.idlist.value.value.map(e => e.rid.value)) + 1
    const cd = registry.load('crafting_data')
    let nextRecipe = 1 + Math.max(...['shaped_recipes', 'shapeless_recipes'].flatMap(k => (cd[k] || []).map(r => r.network_id || 0)))

    for (const p of data) {
      const files = Object.keys(p.files)
      const json = f => { try { return parseJson(p.files[f]) } catch (e) { this.problems.push(p.name + ' ' + f + ': ' + e.message); return null } }
      for (const f of files.filter(f => /^blocks\/.*\.json$/i.test(f))) {
        const def = json(f)?.['minecraft:block']
        const name = def?.description?.identifier
        if (!name || registry.defaults.has(name)) continue
        const b = this.blockEntry(name, def, nextBlock++)
        this.blocks.push(b)
        registry.addCustomBlock(b)
      }
      for (const f of files.filter(f => /^items\/.*\.json$/i.test(f))) {
        const def = json(f)?.['minecraft:item']
        const name = def?.description?.identifier
        if (!name || registry.items.has(name)) continue
        const it = this.itemEntry(name, def, nextItem++)
        this.items.push(it)
        registry.addCustomItem(it)
      }
      const spawnRules = {}
      for (const f of files.filter(f => /^spawn_rules\/.*\.json$/i.test(f))) {
        const sr = json(f)?.['minecraft:spawn_rules']
        if (sr?.description?.identifier) spawnRules[sr.description.identifier] = sr
      }
      for (const f of files.filter(f => /^entities\/.*\.json$/i.test(f))) {
        const def = json(f)?.['minecraft:entity']
        const id = def?.description?.identifier
        if (!id || /^minecraft:/.test(id)) continue
        const egg = def.description.is_spawnable !== false && clientEntities.has(id)
        const e = { id, rid: nextRid++, egg, summonable: def.description.is_summonable !== false }
        if (egg) { e.eggItemId = nextItem++; registry.addCustomItem({ name: id + '_spawn_egg', id: e.eggItemId, plain: true, category: 'nature', spawnEgg: id }) }
        this.entities.push(e)
        this.game.mobs.register(id, this.mobDef(id, def, spawnRules[id], p))
      }
      for (const f of files.filter(f => /^recipes\/.*\.json$/i.test(f))) {
        const r = json(f)
        if (!r) continue
        try { this.addRecipe(r, () => nextRecipe++) } catch (e) { this.problems.push(p.name + ' ' + f + ': ' + e.message) }
      }
    }
    registry.addons = this
    if (this.packs.length) this.log('🧩 アドオン ' + this.packs.length + ' 個(' + [...new Set(this.packs.map(p => p.name))].join(', ') + '): アイテム ' + this.items.length + '・ブロック ' + this.blocks.length + '・モブ ' + this.entities.length + '・レシピ ' + (this.recipes.shaped.length + this.recipes.shapeless.length))
    for (const pr of this.problems.slice(0, 10)) this.log('   ⚠️ ' + pr)
  }

  text(key, fallback) {
    for (const lang of ['ja_JP', 'en_US', ...Object.keys(this.lang)]) if (this.lang[lang]?.[key]) return this.lang[lang][key]
    return fallback
  }

  itemEntry(name, def, id) {
    const c = def.components || {}
    const val = (k, d) => { const v = c[k]; return v === undefined ? d : (v && typeof v === 'object' && 'value' in v ? v.value : v) }
    const iconC = c['minecraft:icon']
    const icon = typeof iconC === 'string' ? iconC : iconC?.textures?.default || iconC?.texture || name.split(':').pop()
    const stack = Number(val('minecraft:max_stack_size', c['minecraft:durability'] ? 1 : 64)) || 64
    const category = def.description?.menu_category?.category || def.description?.category || 'items'
    const props = {
      allow_off_hand: T.byte(val('minecraft:allow_off_hand', 0)),
      can_destroy_in_creative: T.byte(val('minecraft:can_destroy_in_creative', 1)),
      creative_category: T.int(CATEGORY[category] || 4),
      creative_group: T.str(def.description?.menu_category?.group || ''),
      damage: T.int(val('minecraft:damage', 0)),
      enchantable_slot: T.str(c['minecraft:enchantable']?.slot || 'none'),
      enchantable_value: T.int(c['minecraft:enchantable']?.value || 0),
      foil: T.byte(val('minecraft:glint', val('minecraft:foil', 0))),
      frame_count: T.int(1),
      hand_equipped: T.byte(val('minecraft:hand_equipped', 0)),
      hidden_in_commands: T.byte(0),
      liquid_clipped: T.byte(0),
      max_stack_size: T.int(stack),
      'minecraft:icon': T.comp({ textures: T.comp({ default: T.str(icon) }) }),
      mining_speed: T.float(1),
      should_despawn: T.byte(1),
      stacked_by_data: T.byte(0),
      use_animation: T.int(0),
      use_duration: T.int(0)
    }
    const comps = { item_properties: T.comp(props), item_tags: T.emptyList(), 'minecraft:max_stack_size': T.comp({ value: { type: 'byte', value: stack } }) }
    const dn = c['minecraft:display_name']?.value
    if (dn) comps['minecraft:display_name'] = T.comp({ value: T.str(dn) })
    if (c['minecraft:durability']) comps['minecraft:durability'] = T.comp({ max_durability: T.int(c['minecraft:durability'].max_durability || 100), damage_chance: T.comp({ min: T.int(100), max: T.int(100) }) })
    const scriptComponents = [...(c['minecraft:custom_components'] || []), ...Object.keys(c).filter(k => !k.startsWith('minecraft:') && k.includes(':'))]
    return { scriptComponents, name, id, category, maxStack: stack, damage: Number(val('minecraft:damage', 0)) || 0, nbt: { type: 'compound', name: '', value: { components: T.comp(comps), id: T.int(id), name: T.str(name) } } }
  }

  blockEntry(name, def, blockId) {
    const c = def.components || {}
    const comps = {}
    const mi = c['minecraft:material_instances']
    if (mi) {
      const mats = {}
      for (const [face, m] of Object.entries(mi)) {
        if (typeof m === 'string') continue
        mats[face] = T.comp({ ambient_occlusion: T.float(m.ambient_occlusion === false ? 0 : 1), packed_bools: { type: 'byte', value: m.face_dimming === false ? 0 : 1 }, render_method: T.str(m.render_method || 'opaque'), texture: T.str(m.texture || ''), tint_method: T.str(m.tint_method || 'none') })
      }
      comps['minecraft:material_instances'] = T.comp({ mappings: T.comp({}), materials: T.comp(mats) })
    }
    let seconds = 1
    const dm = c['minecraft:destructible_by_mining']
    if (dm !== undefined) {
      seconds = typeof dm === 'object' ? Number(dm.seconds_to_destroy ?? 1) : (dm === false ? -1 : 1)
      comps['minecraft:destructible_by_mining'] = T.comp({ value: T.float(seconds) })
    }
    const light = c['minecraft:light_emission']
    if (light !== undefined) comps['minecraft:light_emission'] = T.comp({ emission: { type: 'byte', value: Number(typeof light === 'object' ? light.emission : light) || 0 } })
    const friction = c['minecraft:friction']
    if (friction !== undefined) comps['minecraft:friction'] = T.comp({ value: T.float(friction) })
    const category = def.description?.menu_category?.category || 'construction'
    const props = T.comp({
      components: T.comp(comps),
      menu_category: T.comp({ category: T.str(category), group: T.str(def.description?.menu_category?.group || ''), is_hidden_in_commands: T.byte(0) }),
      molangVersion: T.int(12),
      vanilla_block_data: T.comp({ block_id: T.int(blockId), material: T.str('dirt') })
    })
    const { stateHash } = require('./registry')
    const scriptComponents = [...(c['minecraft:custom_components'] || []), ...Object.keys(c).filter(k => !k.startsWith('minecraft:') && k.includes(':'))]
    return { scriptComponents, name, blockId, itemId: 255 - blockId, hash: stateHash(name, {}), props: { name, state: { type: 'compound', name: '', value: props.value } }, seconds, category, loot: c['minecraft:loot'] }
  }

  mobDef(id, def, spawnRule, pack) {
    const c = def.components || {}
    const hp = c['minecraft:health']?.max ?? c['minecraft:health']?.value ?? 10
    const hostile = !!(c['minecraft:behavior.melee_attack'] || c['minecraft:behavior.melee_box_attack'] || c['minecraft:behavior.nearest_attackable_target'] || c['minecraft:behavior.ranged_attack'])
    const dmg = c['minecraft:attack']?.damage
    const speed = (c['minecraft:movement']?.value ?? 0.25) * 0.4
    let spawn = 'never'
    if (spawnRule) {
      const cat = spawnRule.description?.population_control
      spawn = cat === 'monster' ? 'night' : cat === 'animal' ? 'day' : 'never'
    }
    let loot = null
    const lt = c['minecraft:loot']?.table
    if (lt && pack.files[lt]) { try { loot = parseJson(pack.files[lt]).pools || null } catch (_) {} }
    return {
      id, name: this.text('entity.' + id + '.name', id.split(':').pop()), health: Number(Array.isArray(hp) ? hp[1] : hp) || 10, speed: Math.max(0.02, Math.min(0.4, speed)), hostile,
      damage: Array.isArray(dmg) ? dmg[1] : (typeof dmg === 'object' && dmg ? dmg.range_max ?? 2 : dmg ?? 2),
      ranged: !!c['minecraft:behavior.ranged_attack'], burns: !!c['minecraft:burns_in_daylight'],
      spawn, drops: [], loot, height: c['minecraft:collision_box']?.height ?? 1.8, fromAddon: true
    }
  }

  addRecipe(r, nextId) {
    const shaped = r['minecraft:recipe_shaped']
    const shapeless = r['minecraft:recipe_shapeless']
    const rec = shaped || shapeless
    if (!rec) return
    const tags = rec.tags || ['crafting_table']
    if (!tags.includes('crafting_table')) return
    const desc = d => {
      if (typeof d === 'string') d = { item: d }
      if (d.tag) return { type: 'valid', descriptor_type: 'item_tag', tag: d.tag, metadata: 32767, count: d.count || 1 }
      const name = String(d.item || '').includes(':') ? d.item : 'minecraft:' + d.item
      if (!this.r.items.has(name.replace(/^minecraft:/, '')) && !this.r.items.has(name)) throw new Error('材料 ' + name + ' がありません')
      return { type: 'valid', descriptor_type: 'name', name, metadata: d.data ?? 32767, count: d.count || 1 }
    }
    const results = Array.isArray(rec.result) ? rec.result : [rec.result]
    const output = results.map(res => {
      const o = typeof res === 'string' ? { item: res } : res
      const w = this.r.item(String(o.item).replace(/^minecraft:/, ''), o.count || 1)
      if (!w) throw new Error('作る物 ' + o.item + ' がありません')
      return { network_id: w.network_id, count: w.count, metadata: 0, block_runtime_id: w.block_runtime_id || 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
    })
    const rid = rec.description?.identifier || 'addon:' + crypto.randomBytes(4).toString('hex')
    const base = { recipe_id: rid, output, uuid: nameUuid('recipe:' + rid), block: 'deprecated', priority: rec.priority || 0, unlocking_requirement: { context: 'none', ingredients: [] } }
    if (shaped) {
      const pattern = rec.pattern || []
      const h = pattern.length, w = Math.max(...pattern.map(s => s.length))
      const input = []
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const ch = pattern[y][x]
        input.push(!ch || ch === ' ' ? { type: 'invalid', metadata: 32767, count: 0 } : desc(rec.key[ch]))
      }
      const recipe = { ...base, width: w, height: h, input, assume_symmetry: rec.assume_symmetry !== false, network_id: nextId() }
      this.recipes.shaped.push(recipe)
      this.r.recipes.set(recipe.network_id, { type: 'shaped_recipes', ...recipe })
    } else {
      const recipe = { ...base, input: (rec.ingredients || []).map(desc), network_id: nextId() }
      this.recipes.shapeless.push(recipe)
      this.r.recipes.set(recipe.network_id, { type: 'shapeless_recipes', ...recipe })
    }
  }

  patch(name, data) {
    if (name === 'item_registry') {
      for (const it of this.r.customItems || []) data.itemstates.push(it.nbt
        ? { name: it.name, runtime_id: it.id, component_based: true, version: 'data_driven', nbt: it.nbt }
        : { name: it.name, runtime_id: it.id, component_based: false, version: 'none', nbt: { type: 'compound', name: '', value: {} } })
    } else if (name === 'start_game') {
      data.block_properties = [...(data.block_properties || []), ...this.blocks.map(b => b.props)]
    } else if (name === 'available_entity_identifiers') {
      const list = data.nbt.value.idlist.value.value
      for (const e of this.entities) list.push({ bid: T.str('minecraft:'), hasspawnegg: T.byte(e.egg), id: T.str(e.id), rid: T.int(e.rid), summonable: T.byte(e.summonable) })
    } else if (name === 'crafting_data') {
      data.shaped_recipes = [...(data.shaped_recipes || []), ...this.recipes.shaped]
      data.shapeless_recipes = [...(data.shapeless_recipes || []), ...this.recipes.shapeless]
    } else if (name === 'creative_content') {
      const groupOf = cat => { let gi = -1; data.groups.forEach((g, i) => { if (g.category === cat && !g.name) gi = i }); return gi >= 0 ? gi : data.groups.length - 1 }
      let entry = Math.max(...data.items.map(i => i.entry_id)) + 1
      for (const it of this.r.customItems || []) {
        const w = this.r.item(it.name, 1)
        if (!w) continue
        const item = { network_id: w.network_id, count: 1, metadata: 0, block_runtime_id: w.block_runtime_id || 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
        data.items.push({ entry_id: entry, item, group_index: groupOf(it.category || 'items') })
        this.r.creative.set(entry, item)
        entry++
      }
    }
    return data
  }

  addJavaMod(files, from) {
    const meta = (() => {
      try { if (files['fabric.mod.json']) { const j = parseJson(files['fabric.mod.json']); return { id: j.id, name: j.name || j.id } } } catch (_) {}
      const toml = files['META-INF/mods.toml'] || files['META-INF/neoforge.mods.toml']
      if (toml) { const s = toml.toString('utf8'); return { id: (s.match(/modId\s*=\s*"([^"]+)"/) || [])[1], name: (s.match(/displayName\s*=\s*"([^"]+)"/) || [])[1] } }
      return {}
    })()
    const skip = new Set(['minecraft', 'c', 'forge', 'neoforge', 'fabric', 'fabric-api'])
    const namespaces = [...new Set(Object.keys(files).map(f => (f.match(/^(?:assets|data)\/([a-z0-9_.-]+)\//) || [])[1]).filter(ns => ns && !skip.has(ns)))]
    if (!namespaces.length) { this.problems.push(from + ': mod の中にアイテムやブロックのデータが見つかりません'); return }
    const modName = meta.name || meta.id || from
    const rp = {}, bp = {}, itemTex = {}, terrainTex = {}
    const lang = { en_US: [], ja_JP: [] }
    for (const ns of namespaces) {
      for (const [code, key] of [['en_us', 'en_US'], ['ja_jp', 'ja_JP']]) {
        const f = files['assets/' + ns + '/lang/' + code + '.json']
        if (!f) continue
        let j = {}
        try { j = parseJson(f) } catch (_) {}
        for (const [k, v] of Object.entries(j)) {
          let m = k.match(/^item\.([a-z0-9_.-]+?)\.([a-z0-9_/-]+)$/)
          if (m) { lang[key].push('item.' + m[1] + ':' + m[2] + '=' + v); continue }
          m = k.match(/^block\.([a-z0-9_.-]+?)\.([a-z0-9_/-]+)$/)
          if (m) { lang[key].push('tile.' + m[1] + ':' + m[2] + '.name=' + v); lang[key].push('item.' + m[1] + ':' + m[2] + '=' + v); continue }
          m = k.match(/^entity\.([a-z0-9_.-]+?)\.([a-z0-9_/-]+)$/)
          if (m) lang[key].push('entity.' + m[1] + ':' + m[2] + '.name=' + v)
        }
      }
      const texOf = ref => {
        if (!ref) return null
        const [tns, tpath] = String(ref).includes(':') ? String(ref).split(':') : ['minecraft', ref]
        const file = 'assets/' + tns + '/textures/' + tpath + '.png'
        return files[file] ? { file, key: (tns + '_' + tpath).replace(/[^a-z0-9_]/gi, '_'), path: 'textures/' + tns + '/' + tpath } : null
      }
      const model = (kind, id) => { try { return parseJson(files['assets/' + ns + '/models/' + kind + '/' + id + '.json']) } catch (_) { return null } }
      const listIds = re => Object.keys(files).map(f => (f.match(re) || [])[1]).filter(Boolean)
      const blockIds = listIds(new RegExp('^assets/' + reEsc(ns) + '/blockstates/([a-z0-9_/.-]+)\\.json$'))
      for (const id of blockIds) {
        const tx = model('block', id)?.textures || {}
        const t = texOf(tx.all || tx.side || tx.texture || tx.top || tx.particle || Object.values(tx)[0])
        if (!t) continue
        rp[t.path + '.png'] = files[t.file]
        terrainTex[t.key] = { textures: t.path }
        bp['blocks/' + ns + '_' + id.replace(/\//g, '_') + '.json'] = Buffer.from(JSON.stringify({ format_version: '1.21.40', 'minecraft:block': { description: { identifier: ns + ':' + id, menu_category: { category: 'construction' } }, components: { 'minecraft:material_instances': { '*': { texture: t.key, render_method: 'opaque' } }, 'minecraft:destructible_by_mining': { seconds_to_destroy: 1 } } } }))
      }
      for (const id of listIds(new RegExp('^assets/' + reEsc(ns) + '/models/item/([a-z0-9_/.-]+)\\.json$'))) {
        if (blockIds.includes(id)) continue
        const t = texOf(model('item', id)?.textures?.layer0)
        if (!t) continue
        rp[t.path + '.png'] = files[t.file]
        itemTex[t.key] = { textures: t.path }
        const tool = /(_sword|_pickaxe|_axe|_shovel|_hoe)$/.test(id)
        const comps = { 'minecraft:icon': t.key, 'minecraft:max_stack_size': tool ? 1 : 64 }
        if (tool) { comps['minecraft:hand_equipped'] = true; comps['minecraft:durability'] = { max_durability: 250 }; comps['minecraft:damage'] = /sword/.test(id) ? 6 : 3 }
        bp['items/' + ns + '_' + id.replace(/\//g, '_') + '.json'] = Buffer.from(JSON.stringify({ format_version: '1.21.40', 'minecraft:item': { description: { identifier: ns + ':' + id, menu_category: { category: tool ? 'equipment' : 'items' } }, components: comps } }))
      }
      for (const f of Object.keys(files).filter(f => new RegExp('^data/' + reEsc(ns) + '/recipes?/.*\\.json$').test(f))) {
        let j
        try { j = parseJson(files[f]) } catch (_) { continue }
        const id = ns + ':' + f.replace(/^.*\/recipes?\//, '').replace(/\.json$/, '')
        const ing = x => { if (Array.isArray(x)) x = x[0]; if (typeof x === 'string') return x.startsWith('#') ? { tag: x.slice(1) } : { item: x }; return x?.tag ? { tag: x.tag } : { item: x?.item } }
        const res = j.result ? { item: j.result.id || j.result.item || j.result, count: j.result.count || 1 } : null
        if (!res) continue
        const fname = 'recipes/' + id.replace(/[:/]/g, '_') + '.json'
        if (j.type === 'minecraft:crafting_shaped') {
          const key = {}
          for (const [k, v] of Object.entries(j.key || {})) key[k] = ing(v)
          bp[fname] = Buffer.from(JSON.stringify({ format_version: '1.21.40', 'minecraft:recipe_shaped': { description: { identifier: id }, tags: ['crafting_table'], pattern: j.pattern, key, result: res } }))
        } else if (j.type === 'minecraft:crafting_shapeless') {
          bp[fname] = Buffer.from(JSON.stringify({ format_version: '1.21.40', 'minecraft:recipe_shapeless': { description: { identifier: id }, tags: ['crafting_table'], ingredients: (j.ingredients || []).map(ing), result: res } }))
        }
      }
    }
    const rpUuid = nameUuid('java-rp:' + (meta.id || from)), bpUuid = nameUuid('java-bp:' + (meta.id || from))
    const manifest = (uuid, type) => Buffer.from(JSON.stringify({ format_version: 2, header: { name: modName + '(Java の mod から)', description: from, uuid, version: [1, 0, 0], min_engine_version: [1, 21, 40] }, modules: [{ type, uuid: nameUuid('m' + uuid), version: [1, 0, 0] }] }))
    rp['manifest.json'] = manifest(rpUuid, 'resources')
    bp['manifest.json'] = manifest(bpUuid, 'data')
    rp['textures/item_texture.json'] = Buffer.from(JSON.stringify({ resource_pack_name: meta.id || 'mod', texture_name: 'atlas.items', texture_data: itemTex }))
    rp['textures/terrain_texture.json'] = Buffer.from(JSON.stringify({ resource_pack_name: meta.id || 'mod', texture_name: 'atlas.terrain', padding: 8, num_mip_levels: 4, texture_data: terrainTex }))
    for (const [k, lines] of Object.entries(lang)) if (lines.length) rp['texts/' + k + '.lang'] = Buffer.from(lines.join('\n') + '\n')
    rp['texts/languages.json'] = Buffer.from(JSON.stringify(Object.keys(lang).filter(k => lang[k].length)))
    this.packs.push({ kind: 'resources', uuid: rpUuid, version: '1.0.0', name: modName, files: rp, from })
    this.packs.push({ kind: 'data', uuid: bpUuid, version: '1.0.0', name: modName, files: bp, from })
    this.problems.push(from + '(Java の mod): アイテム・ブロック・レシピ・名前・テクスチャを使います。mod のプログラム(Java のコード)の動きは動きません')
  }
}

function readDir(dir) {
  const out = {}
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(p, r)
      else if (e.isFile()) out[r] = fs.readFileSync(p)
    }
  }
  walk(dir, '')
  return out
}

function expand(files) {
  const out = {}
  for (const [name, buf] of Object.entries(files)) {
    if (/\.(mcpack|zip)$/i.test(name)) { try { for (const [n, b] of Object.entries(readZip(buf))) out[name + '/' + n] = b } catch (_) {} }
    else out[name] = buf
  }
  return out
}

const README = [
  'このフォルダに入れたアドオン・mod を、サーバーの起動のときに読み込みます。',
  '',
  '統合版のアドオン: フォルダ・.mcpack・.mcaddon・.zip',
  '  - リソースパック(見た目)は、入ってきた人に自動で配ります',
  '  - ビヘイビアパックから、追加のアイテム・ブロック・モブ(スポーンエッグつき)・レシピ・ドロップを読みます',
  '  - スクリプト(Script API)は、まだ動きません(.js のプラグインで書けます)',
  '',
  'Java 版の mod: .jar(Fabric・Forge・NeoForge)',
  '  - 中のアイテム・ブロック・レシピ・名前・テクスチャを、統合版のアドオンの形に作り直して使います',
  '  - mod のプログラム(Java のコード)の動きは動きません(.js のプラグインで書けます)',
  '',
  '名前を _ で始めると読みません。入れたら、サーバーを起動し直してください。',
  ''
].join('\n')

module.exports = { AddonManager, protoUuid, parseJson, nameUuid }
