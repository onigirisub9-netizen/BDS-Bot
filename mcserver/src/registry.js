// ============================================================
// 登録データ(ブロック・アイテム・バイオームなどの表)
//
// ゲームの中身(地形・ブロックの更新・プレイヤー・持ち物・コマンド)はこのサーバーが自分で処理する。
// ただ、ブロックやアイテムの番号の表は、本物の Minecraft と同じでないと絵が出ないので、
//  - ブロックの状態: minecraft-data の表から、BDS と同じ決まり(名前と状態の NBT の FNV-1a 32bit)で番号を作る
//  - アイテム・クリエイティブの一覧・レシピ・バイオームなど: data/<版>/*.json.gz(BDS 1.26.66 が最初に送ってくる表を保存したもの)
// を読む。
// ============================================================

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const nbt = require('prismarine-nbt')

require('../../src/core/protocol-ext') // (部品がまだ持っていない新しい版(1.26.70)の通信の形を足す)

// 使える版: data/<版>/ がある版(BDS が送ってくる表を保存してある)。ふつうはいちばん新しい版
//   1.26.60 = プロトコル 2225(1.26.60〜1.26.66)、1.26.70 = プロトコル 2259
const DATA_ROOT = path.join(__dirname, '..', 'data')
const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
const VERSIONS = fs.readdirSync(DATA_ROOT).filter(d => /^\d+\.\d+\.\d+$/.test(d) && fs.existsSync(path.join(DATA_ROOT, d, 'item_registry.json.gz'))).sort(cmpVer)
const LATEST = VERSIONS[VERSIONS.length - 1]
let VERSION = LATEST
let DATA = path.join(DATA_ROOT, VERSION)
// (minecraft-data の表に無い、新しい版で増えたブロックの状態。番号(ハッシュ)が変わるので足す)
const EXTRA_STATES = {
  '1.26.70': { scaffolding: { bottom: 'byte' }, unpowered_repeater: { locked: 'byte' }, powered_repeater: { locked: 'byte' } }
}
// (minecraft-data の表に無い、新しい版で増えたブロック。状態の形は、同じ形のブロックから写す。
//  クリエイティブの一覧の番号(ハッシュ)と合うことを確かめてある)
const NEW_BLOCKS = {
  '1.26.70': {
    calcite_wall: 'mud_brick_wall', polished_calcite_wall: 'mud_brick_wall', polished_calcite_brick_wall: 'mud_brick_wall', packed_ice_brick_wall: 'mud_brick_wall', snow_brick_wall: 'mud_brick_wall',
    calcite_stairs: 'mud_brick_stairs', polished_calcite_stairs: 'mud_brick_stairs', polished_calcite_brick_stairs: 'mud_brick_stairs', packed_ice_brick_stairs: 'mud_brick_stairs', snow_brick_stairs: 'mud_brick_stairs',
    calcite_slab: 'mud_brick_slab', polished_calcite_slab: 'mud_brick_slab', polished_calcite_brick_slab: 'mud_brick_slab', packed_ice_brick_slab: 'mud_brick_slab', snow_brick_slab: 'mud_brick_slab',
    calcite_double_slab: 'mud_brick_double_slab', polished_calcite_double_slab: 'mud_brick_double_slab', polished_calcite_brick_double_slab: 'mud_brick_double_slab', packed_ice_brick_double_slab: 'mud_brick_double_slab', snow_brick_double_slab: 'mud_brick_double_slab',
    calcite_pillar: 'quartz_pillar',
    polished_calcite_bricks: null, packed_ice_bricks: null, chiseled_packed_ice: null, snow_bricks: null, polished_calcite: null, chiseled_soulshale: null,
    brittle_ice: [{ age: { type: 'int', value: 0 } }, { age: { type: 'int', value: 1 } }, { age: { type: 'int', value: 2 } }, { age: { type: 'int', value: 3 } }]
  }
}
// 版の名前(「auto」・「1.26.60」・「26.70」など)から、使う版を決める
function pickVersion(want) {
  want = String(want || 'auto').trim()
  if (!want || want === 'auto' || want === 'latest') return LATEST
  const v = want.replace(/^(\d{2})\.(\d+)$/, '1.$1.$2') // (26.70 → 1.26.70)
  if (VERSIONS.includes(v)) return v
  // (1.26.66 のような修正版: 同じ番号の版のうち、それ以下でいちばん新しい物)
  const lower = VERSIONS.filter(x => cmpVer(x, v) <= 0)
  return lower.length ? lower[lower.length - 1] : LATEST
}

// 保存した JSON の中の大きな整数(BigInt)とバイト列(Buffer)を元に戻す
function revive(key, value) {
  if (value && typeof value === 'object') {
    if (typeof value.__big === 'string' && Object.keys(value).length === 1) return BigInt(value.__big)
    if (typeof value.__buf === 'string' && Object.keys(value).length === 1) return Buffer.from(value.__buf, 'hex')
  }
  return value
}

const cache = new Map()
function loadFile(name, dir = DATA) {
  const key = dir + '|' + name
  if (!cache.has(key)) cache.set(key, zlib.gunzipSync(fs.readFileSync(path.join(dir, name + '.json.gz'))).toString())
  // (送る前に書き換えることがあるので、毎回読み直した写しを渡す。structuredClone は Buffer を Uint8Array にしてしまう)
  return JSON.parse(cache.get(key), revive)
}

function fnv1a32(buffer) {
  let hash = 0x811c9dc5
  for (const byte of buffer) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash | 0
}

function stateHash(name, states) {
  const sorted = {}
  for (const key of Object.keys(states).sort()) sorted[key] = { type: states[key].type, value: states[key].value }
  // (アドオンのブロックは「名前空間:名前」のまま。バニラは minecraft: を付ける)
  const tag = { type: 'compound', name: '', value: { name: { type: 'string', value: name.includes(':') ? name : 'minecraft:' + name }, states: { type: 'compound', value: sorted } } }
  return fnv1a32(nbt.writeUncompressed(tag, 'little'))
}

class Registry {
  // second: 古い版の Minecraft 用の表(サーバーの本体の版は変えない)
  constructor(want, { second = false } = {}) {
    const ver = pickVersion(want || process.env.MCSERVER_VERSION)
    if (!second) { VERSION = ver; DATA = path.join(DATA_ROOT, ver) }
    this.dataDir = path.join(DATA_ROOT, ver)
    const load = name => loadFile(name, this.dataDir)
    const VERSION_ = ver
    const mcData = require('minecraft-data')('bedrock_' + ver)
    this.version = ver
    this.mcData = mcData

    // ブロック: 番号(ハッシュ) <-> 名前と状態
    this.blocks = new Map() // hash -> { name, states(素の値) }
    this.defaults = new Map() // name -> 既定の状態の hash
    this.byKey = new Map() // name + 状態 -> hash
    // (新しい版で増えた状態があれば、その分だけ並べ直す。既定は 0)
    const extra = Object.entries(EXTRA_STATES).filter(([v]) => cmpVer(VERSION_, v) >= 0).map(([, s]) => s)
    const expand = state => {
      let list = [state]
      for (const ex of extra) for (const [k, type] of Object.entries(ex[state.name] || {})) {
        if (k in state.states) continue
        list = list.flatMap(s => [0, 1].map(v => ({ ...s, states: { ...s.states, [k]: { type, value: v } }, extra: (s.extra || 0) + v })))
      }
      return list
    }
    for (const [id, base] of mcData.blockStates.entries()) for (const state of expand(base)) {
      const hash = stateHash(state.name, state.states)
      const states = Object.fromEntries(Object.entries(state.states).map(([k, v]) => [k, v.value]))
      this.blocks.set(hash, { name: state.name, states, types: state.states })
      this.byKey.set(this.key(state.name, states), hash)
      if (mcData.blocksByName[state.name]?.defaultState === id && !state.extra) this.defaults.set(state.name, hash)
    }
    // (新しい版で増えたブロック)
    for (const [v, list] of Object.entries(NEW_BLOCKS)) {
      if (cmpVer(VERSION_, v) < 0) continue
      for (const [name, tmpl] of Object.entries(list)) {
        if (this.defaults.has(name)) continue
        const variants = Array.isArray(tmpl) ? tmpl : tmpl ? mcData.blockStates.filter(s => s.name === tmpl).map(s => s.states) : [{}]
        const tdef = tmpl && !Array.isArray(tmpl) ? mcData.blocksByName[tmpl]?.defaultState : null
        const tdefStates = tdef != null ? JSON.stringify(mcData.blockStates[tdef]?.states) : null
        for (const st of variants) {
          const hash = stateHash(name, st)
          const states = Object.fromEntries(Object.entries(st).map(([k, x]) => [k, x.value]))
          this.blocks.set(hash, { name, states, types: st, newer: true })
          this.byKey.set(this.key(name, states), hash)
          if (!this.defaults.has(name) && (tdefStates === null || JSON.stringify(st) === tdefStates)) this.defaults.set(name, hash)
        }
      }
    }
    for (const [hash, b] of this.blocks) if (!this.defaults.has(b.name)) this.defaults.set(b.name, hash)
    this.AIR = this.defaults.get('air')

    // アイテム: BDS の item_registry の番号
    this.itemList = load('item_registry').itemstates
    this.items = new Map() // name(minecraft: を除く) -> { id, componentBased }
    this.itemNames = new Map() // id -> name
    for (const it of this.itemList) {
      const name = it.name.replace(/^minecraft:/, '')
      this.items.set(name, { id: it.runtime_id, componentBased: it.component_based })
      this.itemNames.set(it.runtime_id, name)
    }
    this.stackSize = new Map(mcData.itemsArray.map(i => [i.name, i.stackSize]))

    // クリエイティブの一覧: 番号 -> アイテム
    const creative = load('creative_content')
    this.creative = new Map(creative.items.map(e => [e.entry_id, e.item]))

    // (版がちがう Minecraft の番号を、この表の番号に読みかえるための鍵)
    this.creativeKey = new Map() // 名前|metadata|ブロック -> entry_id
    for (const [id, it] of this.creative) this.creativeKey.set(this.itemNames.get(it.network_id) + '|' + (it.metadata || 0) + '|' + (it.block_runtime_id || 0), id)
    // レシピ: 通信の番号 -> レシピ
    this.recipes = new Map()
    const crafting = load('crafting_data')
    for (const [type, list] of Object.entries(crafting)) {
      if (!Array.isArray(list)) continue
      for (const recipe of list) if (recipe?.network_id !== undefined) {
        this.recipes.set(recipe.network_id, { type, ...recipe })
        if (recipe.recipe_id) (this.recipeKey = this.recipeKey || new Map()).set(type + '|' + recipe.recipe_id + '|' + (recipe.block || ''), recipe.network_id)
      }
    }
  }

  // ---- アドオン・mod で足した物 ----
  addCustomBlock(b) {
    this.blocks.set(b.hash, { name: b.name, states: {}, types: {}, custom: b })
    this.defaults.set(b.name, b.hash)
    this.byKey.set(this.key(b.name, {}), b.hash)
    this.customBlocks = this.customBlocks || new Map()
    this.customBlocks.set(b.name, b)
    this.addCustomItem({ name: b.name, id: b.itemId, blockItem: true, category: b.category })
  }

  addCustomItem(it) {
    this.customItems = this.customItems || []
    this.customItems.push(it)
    this.items.set(it.name, { id: it.id, componentBased: !!it.nbt })
    this.itemNames.set(it.id, it.name)
    this.stackSize.set(it.name, it.maxStack || (it.blockItem || it.plain ? 64 : 64))
  }

  key(name, states) {
    return name + JSON.stringify(Object.keys(states).sort().map(k => [k, states[k]]))
  }

  // 名前と状態(一部だけでよい。残りは既定のまま)からブロックの番号
  block(name, states = {}) {
    name = name.replace(/^minecraft:/, '')
    const base = this.defaults.get(name)
    if (base === undefined) return undefined
    if (!Object.keys(states).length) return base
    const merged = { ...this.blocks.get(base).states, ...states }
    return this.byKey.get(this.key(name, merged)) ?? base
  }

  // 同じブロックの状態だけ変える
  withStates(hash, states) {
    const b = this.blocks.get(hash)
    if (!b) return hash
    return this.byKey.get(this.key(b.name, { ...b.states, ...states })) ?? hash
  }

  blockName(hash) { return this.blocks.get(hash)?.name ?? 'unknown' }
  blockStates(hash) { return this.blocks.get(hash)?.states ?? {} }

  // アイテムの名前 -> 通信の形のアイテム(数つき)
  item(name, count = 1, metadata = 0) {
    name = name.replace(/^minecraft:/, '')
    const it = this.items.get(name)
    if (!it) return null
    const block = this.defaults.get(name)
    return { network_id: it.id, count, metadata, block_runtime_id: block ?? 0, name }
  }

  itemName(networkId) { return this.itemNames.get(networkId) ?? null }
  maxStack(name) { return this.stackSize.get(name) ?? 64 }

  // (アドオンの物を足してから渡す)
  load(name) {
    const data = loadFile(name, this.dataDir)
    return this.addons ? this.addons.patch(name, data) : data
  }
}

// 入れる統合版の下限(これ以上〜本体の版まで受ける)。1.21.42〜1.26.70 を実機(bedrock-protocol のクライアント)で確かめ、
//  出現・チャンク(197個)まで通ることを確認した範囲。本体(1.26.70)の地形をそのまま送って入れる
//  (チャンクの形が高さ -64・24段で同じ・ブロックはハッシュなので、古い版でも草原などは出る。新しいブロック/アイテムは不明表示)。
//  1.21.30 以下は、ログインは通るが出現の手前で止まる(版ごとの入場の流れのちがい)、
//  1.20.50 以下は古い圧縮の形(方式の1バイトなし)でまだ入れない。MCSERVER_MIN_VERSION で実験的に下げられる。
const SERVE_FLOOR = process.env.MCSERVER_MIN_VERSION || '1.21.42'
module.exports = { Registry, get VERSION() { return VERSION }, VERSIONS, LATEST, pickVersion, stateHash, SERVE_FLOOR }
