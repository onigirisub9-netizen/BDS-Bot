// ============================================================
// Java 版 <-> 統合版 の番号の対応(自作の「訳す部分」が使う表)
//   ブロック: Java の状態の番号 <-> 統合版のブロックの番号(ハッシュ)
//   アイテム: Java のアイテムの番号 <-> 統合版のアイテムの名前
// 元の表は data/java-26.3/(GeyserMC/mappings、MIT License)。ここでは番号の表を作るだけ
// ============================================================

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const nbt = require('prismarine-nbt')
require('../../../src/core/protocol-ext') // (Java 26.3 の通信の形を足す)

// Java 版の版: 26.3(プロトコル 777。表は GeyserMC/mappings の 03224e6f18 = Java 26.3 ↔ 統合版 26.70)。MCSERVER_JAVA_VERSION=26.1 で前の版
const JAVA_VERSIONS = ['26.3', '26.1']
const JAVA_VERSION = JAVA_VERSIONS.includes(process.env.MCSERVER_JAVA_VERSION) ? process.env.MCSERVER_JAVA_VERSION : JAVA_VERSIONS[0]
const DATA = path.join(__dirname, '..', '..', 'data', 'java-' + JAVA_VERSION)

class JavaMappings {
  // registry: 統合版の表(registry.js)
  static async load(registry) {
    const m = new JavaMappings()
    await m.init(registry)
    return m
  }

  async init(registry) {
    this.r = registry
    const mcData = require('minecraft-data')(JAVA_VERSION)
    this.mcData = mcData
    this.newAnimate = !!mcData.protocol.play.toClient.types.packet_swing_animation // (26.3 から: 腕をふるのは swing_animation)
    const { parsed } = await nbt.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, 'blocks.nbt'))))
    const list = nbt.simplify(parsed).bedrock_mappings
    const total = mcData.blocksArray.at(-1).maxStateId + 1
    if (list.length !== total) throw new Error('Java のブロックの表の数が合わない: ' + list.length + ' / ' + total)

    // Java の状態の番号 -> ブロックの名前
    const nameOf = new Array(total)
    for (const b of mcData.blocksArray) for (let id = b.minStateId; id <= b.maxStateId; id++) nameOf[id] = b.name
    this.javaBlockName = nameOf

    this.toBedrock = new Int32Array(total)
    this.toJava = new Map()
    let missing = 0
    for (let id = 0; id < total; id++) {
      const e = list[id] || {}
      const name = String(e.bedrock_identifier || 'minecraft:' + nameOf[id]).replace(/^minecraft:/, '')
      let hash = registry.block(name, e.state || {})
      const real = hash !== undefined
      if (!real) { hash = registry.block('stone'); missing++ } // (統合版にないブロック: 石に見せる。逆引きには入れない)
      this.toBedrock[id] = hash
      if (real && !this.toJava.has(hash)) this.toJava.set(hash, id)
    }
    // 統合版の名前 -> Java の既定の状態(状態の組み合わせが表にないとき用)
    this.javaDefaultByBedrockName = new Map()
    for (const b of mcData.blocksArray) {
      const hash = this.toBedrock[b.defaultState]
      const bname = registry.blockName(hash)
      if (!this.javaDefaultByBedrockName.has(bname)) this.javaDefaultByBedrockName.set(bname, b.defaultState)
    }
    this.missingBlocks = missing
    this.javaStone = mcData.blocksByName.stone.defaultState
    this.javaAir = mcData.blocksByName.air.defaultState

    // アイテム
    const items = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, 'items.json.gz'))))
    this.javaItemToBedrock = new Map() // Java のアイテムの番号 -> 統合版の名前
    this.bedrockItemToJava = new Map() // 統合版の名前 -> Java のアイテムの番号
    this.baseItem = new Set()
    for (const [jname, e] of Object.entries(items)) {
      const it = mcData.itemsByName[jname.replace(/^minecraft:/, '')]
      if (!it) continue
      const bname = String(e.bedrock_identifier || jname).replace(/^minecraft:/, '')
      this.javaItemToBedrock.set(it.id, bname)
      // (同じ統合版の名前に Java のアイテムがいくつかあるときは、データ値 0 の基本の物を選ぶ)
      const base = (e.bedrock_data || 0) === 0
      if (!this.bedrockItemToJava.has(bname) || (base && !this.baseItem.has(bname))) {
        this.bedrockItemToJava.set(bname, it.id)
        if (base) this.baseItem.add(bname)
      }
    }
    // (名前が同じなら、表になくても同じ物とみなす)
    for (const it of mcData.itemsArray) {
      if (!this.javaItemToBedrock.has(it.id) && registry.items.has(it.name)) this.javaItemToBedrock.set(it.id, it.name)
      if (!this.bedrockItemToJava.has(it.name) && registry.items.has(it.name)) this.bedrockItemToJava.set(it.name, it.id)
    }
  }

  // 統合版のブロックの番号 -> Java の状態の番号
  javaBlock(hash) {
    const id = this.toJava.get(hash)
    if (id !== undefined) return id
    const name = this.r.blockName(hash)
    if (name === 'air' || name === 'unknown') return this.javaAir
    const d = this.javaDefaultByBedrockName.get(name)
    if (d !== undefined) return d
    // (Java に無いブロック: 形と材料が近い Java のブロックで見せる。空気にはしない)
    this.analog = this.analog || new Map()
    if (!this.analog.has(name)) this.analog.set(name, this.javaAnalog(name))
    return this.analog.get(name)
  }

  javaAnalog(name) {
    const B = this.mcData.blocksByName
    const pick = (...names) => { for (const n of names) if (B[n]) return B[n].defaultState; return null }
    const mat = /snow/.test(name) ? 'snow' : /ice/.test(name) ? 'ice' : /calcite/.test(name) ? 'calcite' : /soulshale|soul/.test(name) ? 'soul' : /glass/.test(name) ? 'glass' : null
    const by = {
      stairs: { snow: 'stone_brick_stairs', ice: 'stone_brick_stairs', calcite: 'diorite_stairs', soul: 'blackstone_stairs', glass: 'stone_brick_stairs' },
      slab: { snow: 'stone_brick_slab', ice: 'stone_brick_slab', calcite: 'diorite_slab', soul: 'blackstone_slab' },
      wall: { snow: 'stone_brick_wall', ice: 'stone_brick_wall', calcite: 'diorite_wall', soul: 'blackstone_wall' },
      block: { snow: 'snow_block', ice: 'packed_ice', calcite: 'calcite', soul: 'soul_soil', glass: 'glass' }
    }
    const shape = /_stairs$/.test(name) ? 'stairs' : /_double_slab$/.test(name) ? 'block' : /_slab$/.test(name) ? 'slab' : /_wall$/.test(name) ? 'wall' : /_pane$/.test(name) ? 'pane' : 'block'
    if (shape === 'pane') return pick(name.replace(/^hard_/, ''), 'glass_pane') ?? this.javaStone
    // (名前の頭の hard_ などを外すと Java にある物)
    const plain = pick(name.replace(/^(hard_|element_|colored_torch_)/, ''))
    if (plain !== null) return plain
    return pick(mat ? by[shape][mat] : null, shape === 'stairs' ? 'stone_stairs' : shape === 'slab' ? 'stone_slab' : shape === 'wall' ? 'cobblestone_wall' : 'stone') ?? this.javaStone
  }

  bedrockBlock(javaStateId) {
    return javaStateId >= 0 && javaStateId < this.toBedrock.length ? this.toBedrock[javaStateId] : this.r.AIR
  }

  // 統合版のエンティティの名前 -> Java のエンティティの種類の番号(アドオンのモブは、近いバニラのモブ)
  javaEntityType(bedrockId) {
    let short = String(bedrockId).replace(/^minecraft:/, '')
    short = require('../mob-data').JAVA_NAME[short] || short // (Java 版の名前がちがうモブ)
    const e = this.mcData.entitiesByName[short]
    if (e) return e.id
    const mob = this.game?.mobs?.types?.[short] || this.game?.mobs?.types?.[bedrockId]
    const fallback = mob?.javaType || (mob?.hostile ? 'zombie' : 'pig')
    return this.mcData.entitiesByName[fallback]?.id
  }

  // 自前のアイテム(統合版の形) -> Java の Slot
  javaSlot(item) {
    if (!item || !item.count) return { itemCount: 0 }
    // (アドオン・mod で足したアイテムは、Java では近いバニラの物で見せる。ブロックは石、道具は鉄の剣、ほかは紙)
    if (!this.bedrockItemToJava.has(item.name) && String(item.name).includes(':')) {
      const custom = this.r.customItems?.find(c => c.name === item.name)
      const stand = custom?.blockItem ? 'stone' : custom?.nbt && /_sword|_axe|_pickaxe|_shovel|_hoe/.test(item.name) ? 'iron_sword' : /_spawn_egg$/.test(item.name) ? 'pig_spawn_egg' : 'paper'
      const sid = this.bedrockItemToJava.get(stand)
      if (sid !== undefined) return { itemCount: Math.min(item.count, 99), itemId: sid, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] }
    }
    const id = this.bedrockItemToJava.get(item.name)
    if (id === undefined) return { itemCount: 0 }
    return { itemCount: Math.min(item.count, 99), itemId: id, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] }
  }

  // Java の Slot -> 統合版の名前(なければ null)
  bedrockItemName(slot) {
    if (!slot || !slot.itemCount || slot.itemId === undefined) return null
    return this.javaItemToBedrock.get(slot.itemId) ?? null
  }
}

module.exports = { JavaMappings, JAVA_VERSION }
