// ============================================================
// ワールド(ブロック情報)
//
// サーバーから届くチャンクを解析して、どこにどのブロックが
// あるかを覚えておく。移動の当たり判定や障害物の判定に使う。
//
// PowerNukkitX はブロックIDを「ハッシュ値」で送ってくるので、
// minecraft-data のブロック状態から同じハッシュを計算して
// 対応表を作る。
// ============================================================

const nbt = require('prismarine-nbt')

// ハッシュは FNV-1a 32bit
function fnv1a32(buffer) {
  let hash = 0x811c9dc5
  for (const byte of buffer) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash | 0 // 符号付きで比べる(パケットの値が符号付きのため)
}

// ブロック状態の NBT(名前 + 状態、キーはソート済み)
function stateNbt(state) {
  const states = {}

  for (const name of Object.keys(state.states).sort()) {
    const { type, value } = state.states[name]
    states[name] = { type, value }
  }

  return {
    type: 'compound',
    name: '',
    value: {
      name: { type: 'string', value: 'minecraft:' + state.name },
      states: { type: 'compound', value: states }
    }
  }
}

class World {
  constructor(registry) {
    this.registry = registry

    // ブロックハッシュ -> { name, boxes }
    this.palette = new Map()
    // "cx,cz" -> Map(subY -> Int32Array(4096) のハッシュ)
    this.columns = new Map()
    // ブロック名 -> 既定状態のハッシュ(手に持ったブロックアイテムの情報に使う)
    this.defaultHashes = new Map()
    // サブチャンクを要求したチャンク "cx,cz" -> { minY, top, dimension }
    this.expected = new Map()
    // もう一度要求するサブチャンク "cx,cz,y" -> { dimension, x, y, z, tries, at }
    this.retries = new Map()
    // サブチャンクの返事の種類ごとの数(調べ物用)
    this.results = {}

    this.buildPalette()
  }

  // ハッシュで送ってくるサーバー(BDS など)に移った: 通し番号用に作り直した表を元に戻す
  useHashIds() {
    if (this.runtimeIds) this.resetPalette()
    this.runtimeIds = null
  }

  resetPalette() {
    this.palette.clear()
    this.defaultHashes.clear()
    this.columns.clear()
    this.buildPalette()
  }

  buildPalette() {
    const { blockStates, blocksByName, blockCollisionShapes } = this.registry

    this.hashes = [] // 状態の番号 -> ハッシュ(番号で送ってくるサーバー用)
    blockStates.forEach((state, stateId) => {
      const buffer = nbt.writeUncompressed(stateNbt(state), 'little')
      const hash = fnv1a32(buffer)
      this.hashes[stateId] = hash

      if (state.name === 'air') AIR = hash
      if (blocksByName[state.name]?.defaultState === stateId) this.defaultHashes.set(state.name, hash)
      // 古い版の名前(grass など)を今の名前(grass_block)でも引けるようにする(硬さ・道具・置くときの状態)
      const modern = modernName(state.name, state.states)
      if (modern !== state.name) {
        if (!blocksByName[modern] && blocksByName[state.name]) blocksByName[modern] = blocksByName[state.name]
        if (!this.defaultHashes.has(modern)) this.defaultHashes.set(modern, hash)
      }

      // 木のドアは通れるものとして扱う(閉まっていたら bot.js が開ける)
      // (当たり判定のデータが向き・開閉に関係なく同じで、正しくないため)
      if (/door$/.test(state.name) && !/trapdoor|iron/.test(state.name)) {
        this.palette.set(hash, {
          name: state.name,
          boxes: [],
          door: true,
          open: state.states?.open_bit?.value === 1,
          upper: state.states?.upper_block_bit?.value === 1
        })
        return
      }

      const entry = {
        name: modernName(state.name, state.states),
        boxes: collisionBoxes(state.name, stateId, blocksByName, blockCollisionShapes)
      }
      // 作物の育ち具合(7 で収穫できる)
      if (state.states?.growth) entry.growth = state.states.growth.value
      if (state.states?.age) entry.age = state.states.age.value // ネザーウォートなど(3 で収穫)
      // フェンスゲート: 当たり判定はそのまま(閉まっていれば 1.5 の高さの壁)。経路探しは通れるとみなし、bot.js が開ける
      if (/fence_gate$/.test(state.name)) {
        entry.gate = true
        entry.open = state.states?.open_bit?.value === 1
      }
      // 水の深さ(0 = 水源、1〜7 = 流れて薄くなった水、8 以上 = 上から落ちてくる水)
      if (state.states?.liquid_depth) entry.depth = state.states.liquid_depth.value
      this.palette.set(hash, entry)
    })
  }

  // サーバーがブロックをハッシュでなく通し番号で送ってくる場合
  // (start_game の block_network_ids_are_hashes が false)。表の鍵を番号に付け替える
  //   customBlocks: start_game の block_properties(サーバー独自のブロック)。番号はブロック名の
  //   FNV-1 64bit ハッシュの順に並ぶので、独自のブロックが入るとその分ずれる(名前がでたらめになっていた)
  //   version: つないだ版。data/runtime-palette-*.json.gz(Geyser の表から作った)があれば、その並びを使う
  //   (minecraft-data の 1.26.51 は 1.26.30 の表の使い回しで、新しいブロックの状態が何千も足りず、名前がずれていた)
  useRuntimeIds(customBlocks = [], version = '') {
    // 同じ版・同じ独自ブロックなら、作り直さない。違うサーバーへ移った(入口→ロビー→サバイバルで独自ブロックが違う)なら作り直す
    // (前は最初のサーバーの表を使い回していて、移った先のブロックの名前が全部ずれていた)
    const key = `${version}|${customBlocks.map(b => b.name).join(',')}`
    if (this.runtimeIds === key) return
    if (this.runtimeIds) this.resetPalette()
    this.runtimeIds = key
    const table = loadRuntimeTable(version)
    if (table) {
      let groupStart = 0
      for (let i = 0; i < table.hashes.length; i++) {
        const hash = table.hashes[i]
        if (i > 0 && table.name[i] !== table.name[i - 1]) groupStart = i
        // (同じ名前の状態は続けて並ぶ。何番目か(stateIndex)で向きなどを決められる物がある: 階段)
        if (!this.palette.has(hash)) this.palette.set(hash, stairOrGuess(table.names[table.name[i]], i - groupStart))
      }
      this.hashes = table.hashes.slice()
      console.log(`🧱 ブロックの通し番号の表: ${table.file}(${table.hashes.length} 状態)`)
    }
    // サーバー独自のブロック(Geyser が Java 版のサーバーの物を送ってくる): 名前のハッシュの順に差し込む
    if (customBlocks.length) this.insertCustomBlocks(customBlocks)
    const index = new Map(this.hashes.map((hash, id) => [hash, id]))
    this.palette = new Map(this.hashes.map((hash, id) => [id, this.palette.get(hash)]))
    for (const [name, hash] of this.defaultHashes) this.defaultHashes.set(name, index.get(hash))
    AIR = index.get(AIR)
  }

  // 独自のブロックを、名前のハッシュの順の正しい位置に差し込んで、番号の表(this.hashes)を作り直す
  insertCustomBlocks(customBlocks) {
    const fnv = name => {
      let h = 0xcbf29ce484222325n
      for (const byte of Buffer.from(name)) h = ((h * 0x100000001b3n) & 0xffffffffffffffffn) ^ BigInt(byte)
      return h
    }
    // 同じ名前の状態をまとめる(状態の順はそのまま)
    const groups = []
    for (const hash of this.hashes) {
      const name = this.palette.get(hash)?.name || ''
      const last = groups[groups.length - 1]
      if (last && last.name === name) last.hashes.push(hash)
      else groups.push({ name, key: fnv('minecraft:' + name), hashes: [hash] })
    }
    // 今の並びが本当にハッシュの順か確かめる(違えば、差し込み方が分からないので何もしない)
    for (let i = 1; i < groups.length; i++) {
      if (groups[i - 1].key > groups[i].key) {
        console.log('⚠️ ブロックの並び順が思っていたのと違うので、サーバー独自のブロックは数えない(ブロックの名前がずれるかもしれない)')
        return
      }
    }
    // ブロックの状態の数
    //  - 新しい統合版の「型(archetype)つき」のブロック(コンクリートの階段・ハーフなど): 型で決まる
    //  - サーバー独自のブロック: properties の enum の数の掛け算
    const ARCHETYPE_STATES = { stair_block: 8, slab_block: 2, bush_block: 1 }
    const statesOf = block => {
      const archetype = block.state?.value?.vanilla_block_data?.value?.block_archetype?.value
      const type = archetype?.type?.value
      if (type === 'wall_foliage_block') return 4 * (archetype.size_count?.value || 1) // 向き4 × 大きさ
      if (type && ARCHETYPE_STATES[type]) return ARCHETYPE_STATES[type]
      const list = block.state?.value?.properties?.value?.value || []
      let n = 1
      for (const prop of list) n *= (prop.enum?.value?.value?.length || 1)
      return Math.max(1, Math.min(n, 4096))
    }
    for (const block of customBlocks) {
      const full = String(block.name || '')
      if (!full) continue
      const name = full.replace(/^minecraft:/, '')
      if (groups.some(g => 'minecraft:' + g.name === full)) continue // 普通のブロックと同じ名前
      const hashes = []
      for (let i = 0; i < statesOf(block); i++) {
        const hash = `custom:${full}:${i}`
        hashes.push(hash)
        this.palette.set(hash, { name, boxes: [[0, 0, 0, 1, 1, 1]], guessed: true }) // 形は分からないので、ふつうの1マスとみなす
      }
      groups.push({ name, key: fnv(full), hashes })
    }
    groups.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    this.hashes = groups.flatMap(g => g.hashes)
    console.log(`🧱 サーバー独自のブロックを ${customBlocks.length} 種類数えた`)
  }

  // ==========================================================
  // CHUNK
  // ==========================================================

  // サブチャンク要求方式(公式BDS)なら、要求すべき内容を返す
  loadChunk(packet) {
    if (packet.highest_subchunk_count != null) {
      // ブロックは subchunk_request で別に取りに行く。
      // 届くまでは未読み込み扱い(落下防止)にしておく
      // オーバーワールドは y=-64 から、ネザー・エンドは y=0 から
      const minY = packet.dimension === 0 ? -4 : 0
      const requests = []
      // highest_subchunk_count は「一番上のサブチャンクの番号」(個数ではない)。その段まで含めて要求する
      // (1つ少ないと地表の段が抜けて、地面の中を空気だと思い込む)
      for (let i = 0; i <= packet.highest_subchunk_count; i++) {
        requests.push({ x: 0, y: minY + i, z: 0, dx: 0, dy: minY + i, dz: 0 }) // 1.26.10 までは dx/dy/dz
      }
      this.expected.set(`${packet.x},${packet.z}`, { minY, top: minY + packet.highest_subchunk_count, dimension: packet.dimension })
      return { dimension: packet.dimension, origin: { x: packet.x, y: 0, z: packet.z }, requests }
    }

    const column = new Map()
    const buffer = packet.payload

    let offset = 0

    // 1.18 より前(高さ 0〜255)は、段の番号を書かない形(v8)で下の段から順に届く。届いた順番が段の番号
    // (前は番号を書かない段を全部 y=0 の段として読み、地形がつぶれていた)
    const before118 = this.registry?.version?.['>='] && !this.registry.version['>=']('1.18.0')
    for (let i = 0; i < packet.sub_chunk_count; i++) {
      const result = readSubChunk(buffer, offset)
      offset = result.offset

      if (result.blocks !== null) {
        column.set(before118 && result.version === 8 ? i : result.y, this.mergeLiquid(result.blocks, result.liquid))
      }
    }

    this.columns.set(`${packet.x},${packet.z}`, column)
  }

  // subchunk_request の返事
  loadSubChunks(packet) {
    const { origin } = packet
    const touched = new Map()

    for (const entry of packet.entries) {
      const cx = origin.x + entry.dx
      const cz = origin.z + entry.dz
      const key = `${cx},${cz}`

      let column = touched.get(key) || this.columns.get(key)
      if (!column) {
        // 要求した段は、届くまで「まだ分からない」にしておく(空気だと思って落ちたり、地面の中を歩こうとしない)
        column = new Map()
        const expected = this.expected.get(key)
        if (expected) for (let y = expected.minY; y <= expected.top; y++) column.set(y, MISSING)
      }
      touched.set(key, column)

      const y = origin.y + entry.dy
      const retryKey = `${key},${y}`
      this.results[entry.result] = (this.results[entry.result] || 0) + 1
      if (entry.result === 'success' && entry.payload) {
        const result = readSubChunk(entry.payload, 0)
        if (result.blocks !== null) column.set(y, this.mergeLiquid(result.blocks, result.liquid))
        else column.delete(y)
        this.retries.delete(retryKey)
      } else if (entry.result === 'success_all_air' || entry.result === 'y_index_out_of_bounds' || entry.result === 'invalid_dimension') {
        column.delete(y) // 全部空気
        this.retries.delete(retryKey)
      } else {
        // まだ用意できていない(chunk_not_found など): 少したってからもう一度もらう
        const retry = this.retries.get(retryKey) || { dimension: packet.dimension ?? this.expected.get(key)?.dimension ?? 0, x: cx, y, z: cz, tries: 0 }
        retry.tries++
        retry.at = Date.now() + 1000 * Math.min(30, 2 ** retry.tries)
        if (retry.tries <= 8) this.retries.set(retryKey, retry)
      }
    }

    for (const [key, column] of touched) this.columns.set(key, column)
  }

  // 2枚目(水没)の水・溶岩を、1枚目が空気の所に重ねる
  // (統合版は水を2枚目に入れて送ってくることがあり、読まないと水の中を空気だと思ってしまう)
  mergeLiquid(blocks, liquid) {
    if (liquid === null || liquid === undefined) return blocks
    const isLiquid = hash => /water|lava/.test(this.palette.get(hash)?.name || '')
    if (typeof liquid === 'number') {
      if (!isLiquid(liquid)) return blocks
      if (typeof blocks === 'number') return blocks === AIR ? liquid : blocks
      for (let i = 0; i < 4096; i++) if (blocks[i] === AIR) blocks[i] = liquid
      return blocks
    }
    let out = blocks
    for (let i = 0; i < 4096; i++) {
      const under = typeof blocks === 'number' ? blocks : blocks[i]
      if (under !== AIR || !isLiquid(liquid[i])) continue
      if (typeof out === 'number') out = new Int32Array(4096).fill(out)
      out[i] = liquid[i]
    }
    return out
  }

  // 2枚目(水)の変化。1枚目が空気・水のときだけ反映する
  setLiquid(x, y, z, hash) {
    const current = this.getHash(x, y, z)
    if (current === null) return
    const currentName = this.palette.get(current)?.name || ''
    const liquid = /water|lava/.test(this.palette.get(hash)?.name || '')
    if (liquid && current === AIR) this.setBlock(x, y, z, hash)
    else if (!liquid && /water|lava/.test(currentName)) this.setBlock(x, y, z, AIR)
  }

  // もう一度要求する時が来たサブチャンク(subchunk_request の形で、チャンクごと)
  takeRetries() {
    const now = Date.now()
    const byColumn = new Map()
    for (const [key, r] of this.retries) {
      if (r.at > now) continue
      if (!this.columns.has(`${r.x},${r.z}`)) { this.retries.delete(key); continue } // もう遠い
      r.at = Infinity // 返事が来るまで待つ(来たら次の時刻が決まる)
      const k = `${r.dimension},${r.x},${r.z}`
      if (!byColumn.has(k)) byColumn.set(k, { dimension: r.dimension, origin: { x: r.x, y: 0, z: r.z }, requests: [] })
      byColumn.get(k).requests.push({ x: 0, y: r.y, z: 0, dx: 0, dy: r.y, dz: 0 })
    }
    return [...byColumn.values()]
  }

  unloadFarChunks(px, pz, radius) {
    const cx = Math.floor(px) >> 4
    const cz = Math.floor(pz) >> 4

    for (const key of this.columns.keys()) {
      const [x, z] = key.split(',').map(Number)

      if (Math.abs(x - cx) > radius || Math.abs(z - cz) > radius) {
        this.columns.delete(key)
        this.expected.delete(key)
      }
    }
  }

  // ==========================================================
  // BLOCK
  // ==========================================================

  getHash(x, y, z) {
    x = Math.floor(x)
    y = Math.floor(y)
    z = Math.floor(z)

    const column = this.columns.get(`${x >> 4},${z >> 4}`)
    if (!column) return null

    const blocks = column.get(y >> 4)
    if (blocks === undefined) return AIR
    if (blocks === MISSING) return null // まだ届いていない段

    // 全部同じブロックのサブチャンクは数値1つで持っている
    if (typeof blocks === 'number') return blocks

    return blocks[((x & 15) << 8) | ((z & 15) << 4) | (y & 15)]
  }

  setBlock(x, y, z, hash) {
    const column = this.columns.get(`${x >> 4},${z >> 4}`)
    if (!column) return

    const subY = y >> 4
    let blocks = column.get(subY)

    if (blocks === MISSING) return // まだ届いていない段(届いたときに正しい中身になる)
    if (typeof blocks !== 'object') {
      blocks = new Int32Array(4096).fill(blocks === undefined ? AIR : blocks)
      column.set(subY, blocks)
    }

    blocks[((x & 15) << 8) | ((z & 15) << 4) | (y & 15)] = hash
  }

  // 未読み込みのチャンクは null
  getBlock(x, y, z) {
    const hash = this.getHash(x, y, z)
    if (hash === null) return null

    return this.palette.get(hash) || UNKNOWN_BLOCK
  }

  isLoaded(x, z) {
    return this.columns.has(`${Math.floor(x) >> 4},${Math.floor(z) >> 4}`)
  }

  isSolid(x, y, z) {
    const block = this.getBlock(x, y, z)
    return block !== null && block.boxes.length > 0
  }

  // 周りから条件に合うブロックを探す(近い順)
  findBlocks(center, { radius = 16, below = 8, above = 8, match, limit = 64 }) {
    const cx = Math.floor(center.x)
    const cy = Math.floor(center.y)
    const cz = Math.floor(center.z)
    const found = []

    for (let x = cx - radius; x <= cx + radius; x++) {
      for (let z = cz - radius; z <= cz + radius; z++) {
        if (!this.isLoaded(x, z)) continue

        for (let y = cy - below; y <= cy + above; y++) {
          const block = this.getBlock(x, y, z)
          if (block && match(block.name, x, y, z)) {
            found.push({ x, y, z, name: block.name, d: (x - cx) ** 2 + (y - cy) ** 2 * 2 + (z - cz) ** 2 })
          }
        }
      }
    }

    found.sort((a, b) => a.d - b.d)
    return found.slice(0, limit)
  }

  // 届いているチャンク全部から、名前が合うブロックを探す(半径が何万ブロックでも、届いているチャンクだけを見るので速い)
  // 返すのは近い順。radius は横の距離(ブロック)
  scanBlocks(center, { radius = 100000, match, limit = 200 }) {
    const hashes = new Set()
    for (const [hash, block] of this.palette) if (block && match(block.name)) hashes.add(hash)
    const found = []
    if (!hashes.size) return found
    const r2 = radius * radius
    for (const [key, column] of this.columns) {
      const [cx, cz] = key.split(',').map(Number)
      // チャンクのいちばん近い角が半径の外なら見ない
      const nx = Math.max(cx * 16, Math.min(center.x, cx * 16 + 15)) - center.x
      const nz = Math.max(cz * 16, Math.min(center.z, cz * 16 + 15)) - center.z
      if (nx * nx + nz * nz > r2) continue
      for (const [subY, blocks] of column) {
        if (typeof blocks === 'number') {
          // 全部同じブロックの段(チェストだけの段はまずないが、念のため)
          if (hashes.has(blocks)) found.push({ x: cx * 16 + 8, y: subY * 16 + 8, z: cz * 16 + 8, name: this.palette.get(blocks).name, whole: true })
          continue
        }
        if (!blocks || blocks === MISSING) continue
        for (let i = 0; i < blocks.length; i++) {
          if (!hashes.has(blocks[i])) continue
          const x = cx * 16 + (i >> 8)
          const z = cz * 16 + ((i >> 4) & 15)
          const y = subY * 16 + (i & 15)
          if ((x - center.x) ** 2 + (z - center.z) ** 2 > r2) continue
          found.push({ x, y, z, name: this.palette.get(blocks[i]).name })
        }
      }
    }
    for (const f of found) f.d = Math.hypot(f.x - center.x, f.y - center.y, f.z - center.z)
    found.sort((a, b) => a.d - b.d)
    return found.slice(0, limit)
  }

  // 届いているチャンクの広さ(中心からいちばん遠いチャンクまでの横の距離)
  loadedRadius(center) {
    let far = 0
    for (const key of this.columns.keys()) {
      const [cx, cz] = key.split(',').map(Number)
      far = Math.max(far, Math.hypot(cx * 16 + 8 - center.x, cz * 16 + 8 - center.z))
    }
    return Math.round(far)
  }

  isDangerous(x, y, z) {
    const block = this.getBlock(x, y, z)
    return block !== null && DANGEROUS.has(block.name)
  }

  // 範囲内のブロックの当たり判定(ワールド座標の箱)
  collisionBoxes(minX, minY, minZ, maxX, maxY, maxZ) {
    const result = []

    for (let x = Math.floor(minX); x <= Math.floor(maxX); x++) {
      for (let y = Math.floor(minY) - 1; y <= Math.floor(maxY); y++) {
        for (let z = Math.floor(minZ); z <= Math.floor(maxZ); z++) {
          const block = this.getBlock(x, y, z)

          // 未読み込みは壁扱い(落下防止)
          if (block === null) {
            result.push([x, y, z, x + 1, y + 1, z + 1])
            continue
          }

          // 階段は、隣の階段とつながって角(内角・外角)の形になる(Java と同じ決まりで計算する)
          const boxes = /_stairs$/.test(block.name) ? this.stairBoxes(x, y, z, block) : block.boxes
          for (const b of boxes) {
            result.push([x + b[0], y + b[1], z + b[2], x + b[3], y + b[4], z + b[5]])
          }
        }
      }
    }

    return result
  }

  // 階段の当たり判定(角の形も)。Java の StairBlock.getStairsShape と同じ:
  //  ・向いている側(facing)の隣が、同じ上下で向きが直角の階段 → 外角(段は facing と、その階段の向きの側の 1/4)
  //  ・反対側の隣が、同じ上下で向きが直角の階段 → 内角(段は facing 側の半分 + 反対側のうちその階段の向きの側の 1/4)
  stairBoxes(x, y, z, block) {
    const info = stairInfo(block)
    if (!info) return block.boxes
    const at = (dx, dz) => {
      const b = this.getBlock(x + dx, y, z + dz)
      return b && /_stairs$/.test(b.name) ? stairInfo(b) : null
    }
    const v = DIR[info.facing]
    const sameHalf = o => o && o.top === info.top
    const perpendicular = o => (DIR[o.facing][0] === 0) !== (v[0] === 0)
    // その向きの隣が、同じ向き・同じ上下の階段でなければ、角になれる
    const canTake = dir => { const o = at(...DIR[dir]); return !o || o.facing !== info.facing || o.top !== info.top }
    let step = null
    const front = at(v[0], v[1])
    if (sameHalf(front) && perpendicular(front) && canTake(OPPOSITE[front.facing])) {
      step = [quarter(info.facing, front.facing)]
    } else {
      const back = at(-v[0], -v[1])
      if (sameHalf(back) && perpendicular(back) && canTake(back.facing)) {
        step = [half(info.facing), quarter(OPPOSITE[info.facing], back.facing)]
      }
    }
    if (!step) return block.boxes
    const [y0, y1] = info.top ? [0, 0.5] : [0.5, 1]
    const base = info.top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1]
    return [base, ...step.map(([x0, z0, x1, z1]) => [x0, y0, z0, x1, y1, z1])]
  }
}

// 向き → x, z の向き
const DIR = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }
const OPPOSITE = { east: 'west', west: 'east', south: 'north', north: 'south' }
// 向きの側の半分・2つの向きの側の 1/4([x0, z0, x1, z1])
function half(dir) {
  return { east: [0.5, 0, 1, 1], west: [0, 0, 0.5, 1], south: [0, 0.5, 1, 1], north: [0, 0, 1, 0.5] }[dir]
}
function quarter(a, b) {
  const xs = [a, b].includes('east') ? [0.5, 1] : [0, 0.5]
  const zs = [a, b].includes('south') ? [0.5, 1] : [0, 0.5]
  return [xs[0], zs[0], xs[1], zs[1]]
}
// 階段の向きと上下を、当たり判定の形(土台の半分 + 段の半分)から読む。読めなければ null
function stairInfo(block) {
  if (block.stair !== undefined) return block.stair
  let info = null
  const boxes = block.boxes || []
  if (boxes.length === 2) {
    const base = boxes.find(b => b[0] === 0 && b[2] === 0 && b[3] === 1 && b[5] === 1)
    const step = boxes.find(b => b !== base)
    if (base && step) {
      const facing = step[0] === 0.5 ? 'east' : step[3] === 0.5 ? 'west' : step[2] === 0.5 ? 'south' : step[5] === 0.5 ? 'north' : null
      if (facing) info = { facing, top: base[1] === 0.5 }
    }
  }
  block.stair = info
  return info
}

// ============================================================
// SUB CHUNK
// ============================================================

let AIR = 0

// 通し番号の表(data/runtime-palette-<版>.json.gz)。つないだ版以下でいちばん新しいもの
function loadRuntimeTable(version) {
  const fs = require('fs')
  const path = require('path')
  const zlib = require('zlib')
  const num = v => String(v).split('.').map(Number).reduce((a, n, i) => a + n * [1e6, 1e3, 1][i], 0)
  const want = num(version || '0')
  let best = null
  for (const file of fs.readdirSync(require('../paths').data()).filter(f => /^runtime-palette-\d+_\d+\.json\.gz$/.test(f))) {
    const [major, minor] = file.match(/(\d+)_(\d+)/).slice(1).map(Number)
    const v = num(`1.${major}.${minor}`)
    if (v <= want && (!best || v > best.v)) best = { v, file }
  }
  if (!best) return null
  const table = JSON.parse(zlib.gunzipSync(fs.readFileSync(require('../paths').data(best.file))))
  table.file = best.file
  return table
}

// minecraft-data にない新しいブロックの形を、名前からだいたい決める
// 古い版(1.20 まで)の、種類ちがいを状態で分けていたブロックの名前を、今の名前にする
// (1.20.0 の BDS で、grass・tallgrass・leaves などを知らず「人が置いた物」とみなして掘らず、石まで下りられなかった)
const STONE_TYPES = { stone: 'stone', granite: 'granite', granite_smooth: 'polished_granite', diorite: 'diorite', diorite_smooth: 'polished_diorite', andesite: 'andesite', andesite_smooth: 'polished_andesite' }
const FLOWER_TYPES = { poppy: 'poppy', orchid: 'blue_orchid', allium: 'allium', houstonia: 'azure_bluet', tulip_red: 'red_tulip', tulip_orange: 'orange_tulip', tulip_white: 'white_tulip', tulip_pink: 'pink_tulip', oxeye: 'oxeye_daisy', cornflower: 'cornflower', lily_of_the_valley: 'lily_of_the_valley' }
const DOUBLE_PLANTS = { sunflower: 'sunflower', syringa: 'lilac', grass: 'tall_grass', fern: 'large_fern', rose: 'rose_bush', paeonia: 'peony' }
const BRICK_TYPES = { default: 'stone_bricks', mossy: 'mossy_stone_bricks', cracked: 'cracked_stone_bricks', chiseled: 'chiseled_stone_bricks' }
function modernName(name, states = {}) {
  const v = key => states[key]?.value
  switch (name) {
    case 'grass': return 'grass_block'
    case 'tallgrass': return v('tall_grass_type') === 'fern' ? 'fern' : 'short_grass'
    case 'leaves': return `${v('old_leaf_type') || 'oak'}_leaves`
    case 'leaves2': return `${v('new_leaf_type') || 'acacia'}_leaves`
    case 'log': return `${v('old_log_type') || 'oak'}_log`
    case 'log2': return `${v('new_log_type') || 'acacia'}_log`
    case 'wood': return `${v('stripped_bit') ? 'stripped_' : ''}${v('wood_type') || 'oak'}_wood`
    case 'planks': return `${v('wood_type') || 'oak'}_planks`
    case 'sapling': return `${v('sapling_type') || 'oak'}_sapling`
    case 'fence': return `${v('wood_type') || 'oak'}_fence`
    case 'wooden_slab': return `${v('wood_type') || 'oak'}_slab`
    case 'double_wooden_slab': return `${v('wood_type') || 'oak'}_double_slab`
    case 'stone': return STONE_TYPES[v('stone_type')] || 'stone'
    case 'sand': return v('sand_type') === 'red' ? 'red_sand' : 'sand'
    case 'dirt': return v('dirt_type') === 'coarse' ? 'coarse_dirt' : 'dirt'
    case 'red_flower': return FLOWER_TYPES[v('flower_type')] || 'poppy'
    case 'yellow_flower': return 'dandelion'
    case 'double_plant': return DOUBLE_PLANTS[v('double_plant_type')] || 'tall_grass'
    case 'stonebrick': return BRICK_TYPES[v('stone_brick_type')] || 'stone_bricks'
    case 'wool': case 'carpet': case 'concrete': case 'concrete_powder': case 'stained_glass': case 'stained_hardened_clay':
      return v('color') ? `${v('color') === 'silver' ? 'light_gray' : v('color')}_${name === 'stained_hardened_clay' ? 'terracotta' : name}` : name
    default: return name
  }
}

const PASSABLE = /(^|_)(air|grass|fern|flower|sapling|torch|sign|banner|button|pressure_plate|vine|vines|lichen|carpet|rail|fire|bush|shrub|petals|leaf_litter|dandelion|poppy|tulip|mushroom|roots|sprouts|moss_carpet)($|_)/
function guessBlock(name) {
  if (PASSABLE.test(name)) return { name, boxes: [], guessed: true }
  if (/_slab$/.test(name) && !/double/.test(name)) return { name, boxes: [[0, 0, 0, 1, 0.5, 1]], guessed: true }
  return { name, boxes: [[0, 0, 0, 1, 1, 1]], guessed: true }
}
// 表に状態が書いていない階段は、同じ名前の中の何番目か(0〜7)で形を決める(Geyser のサーバー)。
// 番号 % 4 が段の高い側(0=東 1=西 2=南 3=北。統合版の weirdo_direction と同じ)、4 以上なら上付き(逆さ)。
// (向きの分かる階段を8通り置いて確かめた。前は形が分からず1マスの箱とみなしていて、階段の低い側の上で
function stairOrGuess(name, stateIndex) {
  if (/_stairs$/.test(name) && stateIndex >= 0 && stateIndex < 8) {
    const facing = ['east', 'west', 'south', 'north'][stateIndex % 4]
    const top = stateIndex >= 4
    const [x0, z0, x1, z1] = half(facing)
    const [y0, y1] = top ? [0, 0.5] : [0.5, 1]
    const base = top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1]
    return { name, boxes: [base, [x0, y0, z0, x1, y1, z1]], stateIndex }
  }
  return { ...guessBlock(name), stateIndex }
}

// まだ届いていないサブチャンクの印(ブロックのハッシュとは重ならない値)
const MISSING = 'missing'
const UNKNOWN_BLOCK = { name: 'unknown', boxes: [[0, 0, 0, 1, 1, 1]] }
const DANGEROUS = new Set(['lava', 'flowing_lava', 'fire', 'soul_fire', 'magma', 'cactus', 'sweet_berry_bush', 'powder_snow'])

function readVarInt(buffer, offset) {
  let value = 0
  let shift = 0
  let byte

  do {
    byte = buffer[offset++]
    value |= (byte & 0x7f) << shift
    shift += 7
  } while (byte & 0x80)

  return { value: value >>> 0, offset }
}

function readZigZag(buffer, offset) {
  const r = readVarInt(buffer, offset)
  return { value: (r.value >>> 1) ^ -(r.value & 1), offset: r.offset }
}

// 1つのブロックレイヤーを読む
// blocks は Int32Array(4096) か、全部同じなら数値1つ
function readStorage(buffer, offset) {
  const header = buffer[offset++]
  const bitsPerBlock = header >> 1

  if (bitsPerBlock === 0x7f) {
    // 前のレイヤーと同じ(ありえないが念のため)
    return { blocks: null, offset }
  }

  let indices = null

  if (bitsPerBlock > 0) {
    const blocksPerWord = Math.floor(32 / bitsPerBlock)
    const wordCount = Math.ceil(4096 / blocksPerWord)
    const mask = (1 << bitsPerBlock) - 1

    indices = new Uint16Array(4096)

    let position = 0
    for (let w = 0; w < wordCount; w++) {
      const word = buffer.readUInt32LE(offset)
      offset += 4

      for (let b = 0; b < blocksPerWord && position < 4096; b++) {
        indices[position++] = (word >>> (b * bitsPerBlock)) & mask
      }
    }
  }

  let paletteSize = 1
  if (bitsPerBlock > 0) {
    const r = readZigZag(buffer, offset)
    paletteSize = r.value
    offset = r.offset
  }

  const palette = new Int32Array(paletteSize)
  for (let i = 0; i < paletteSize; i++) {
    const r = readZigZag(buffer, offset)
    palette[i] = r.value
    offset = r.offset
  }

  // 1種類だけならメモリ節約のため数値で返す
  if (paletteSize === 1) {
    return { blocks: palette[0], offset }
  }

  const blocks = new Int32Array(4096)
  for (let i = 0; i < 4096; i++) {
    blocks[i] = palette[indices[i]]
  }

  return { blocks, offset }
}

function readSubChunk(buffer, offset) {
  const version = buffer[offset++]

  if (version !== 8 && version !== 9) {
    throw new Error('未対応のサブチャンク形式: ' + version)
  }

  const layers = buffer[offset++]

  let y = 0
  if (version === 9) {
    y = buffer.readInt8(offset++)
  }

  let blocks = null
  let liquid = null

  for (let i = 0; i < layers; i++) {
    const result = readStorage(buffer, offset)
    offset = result.offset

    // 1枚目 = ブロック、2枚目 = 水没(水)。水は World で1枚目に重ねる
    if (i === 0) blocks = result.blocks
    else if (i === 1) liquid = result.blocks
  }

  return { version, y, blocks, liquid, offset }
}

// ============================================================
// COLLISION
// ============================================================

function collisionBoxes(name, stateId, blocksByName, shapesData) {
  const shapeIds = shapesData.blocks[name]
  if (shapeIds === undefined) return [[0, 0, 0, 1, 1, 1]]

  let shapeId = shapeIds
  if (Array.isArray(shapeIds)) {
    const block = blocksByName[name]
    const index = block ? stateId - block.minStateId : 0
    shapeId = shapeIds[index] ?? shapeIds[0]
  }

  return shapesData.shapes[shapeId] || []
}

module.exports = { World, stairInfoOf: block => stairInfo(block) }
