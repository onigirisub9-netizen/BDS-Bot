// ============================================================
// 統合版の形のチャンク -> Java 版の map_chunk(地形と光)
//   ブロックは対応表で Java の番号に直す。光は「一番上のブロックより上は空の光 15、下は 0」の簡単な形
//   (洞窟の中は暗い。たいまつの光はクライアントが自分で計算する)
//   作った結果はチャンクに覚えておき、ブロックが変わったら作り直す
// ============================================================

const { Vec3 } = require('vec3')
const { MIN_Y, SECTIONS } = require('../chunk')

let ChunkColumn = null

function encodeJavaChunk(chunk, mappings) {
  if (chunk.javaCache) return chunk.javaCache
  if (!ChunkColumn) {
    // (prismarine-chunk は 26.3 をまだ知らない。チャンクの形は 26.1 と同じなので、版の名前だけ 26.1 にして渡す)
    const reg = require('prismarine-registry')(mappings.mcData.version.minecraftVersion || '26.1')
    const known = ['1.18', '1.19', '1.20', '1.21', '26.1']
    const r = known.includes(reg.version.majorVersion) ? reg : Object.create(reg, { version: { value: { ...reg.version, majorVersion: '26.1' } } })
    ChunkColumn = require('prismarine-chunk')(r)
  }
  const col = new ChunkColumn({ minY: MIN_Y, worldHeight: SECTIONS * 16 })
  const plains = mappings.mcData.biomesByName.plains?.id ?? 0
  const pos = new Vec3(0, 0, 0)
  const tops = new Int16Array(256).fill(MIN_Y - 1)
  for (let si = 0; si < SECTIONS; si++) {
    const s = chunk.sections[si]
    if (!s) continue
    const baseY = MIN_Y + si * 16
    // 1種類だけの段(石だけ・水だけ)は、まとめて変換する
    const javaIds = s.palette.map(h => mappings.javaBlock(h))
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        for (let y = 0; y < 16; y++) {
          const idx = (x << 8) | (z << 4) | y
          const pi = s.data ? s.data[idx] : 0
          const hash = s.palette[pi]
          if (hash === chunk.air) continue
          const id = javaIds[pi]
          if (id === 0) continue
          pos.x = x; pos.y = baseY + y; pos.z = z
          col.setBlockStateId(pos, id)
          const ti = (x << 4) | z
          if (baseY + y > tops[ti]) tops[ti] = baseY + y
        }
      }
    }
  }
  // バイオーム(4×4×4 ごと。全部草原にする)
  for (let x = 0; x < 16; x += 4) for (let z = 0; z < 16; z += 4) for (let y = MIN_Y; y < MIN_Y + SECTIONS * 16; y += 4) { pos.x = x; pos.y = y; pos.z = z; col.setBiome(pos, plains) }
  // 空の光: 一番上のブロックより上は 15
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      const top = tops[(x << 4) | z]
      pos.x = x; pos.z = z
      for (let y = top + 1; y < MIN_Y + SECTIONS * 16; y++) { pos.y = y; col.setSkyLight(pos, 15) }
    }
  }
  const light = col.dumpLight()
  // (26.3 から、光の印(BitSet)は long の並びではなくバイトの並びで送る。BitSet.toByteArray と同じ: 下の位から、末尾の 0 は省く)
  const byteMasks = mappings.byteLightMasks ?? (mappings.byteLightMasks = JSON.stringify(mappings.mcData.protocol.play.toClient.types.packet_map_chunk).includes('"skyLightMask","type":"ByteArray"'))
  const mask = longs => {
    if (!byteMasks) return longs
    const out = []
    for (const l of longs || []) {
      const big = typeof l === 'bigint' ? l : Array.isArray(l) ? (BigInt(l[0] >>> 0) << 32n) | BigInt(l[1] >>> 0) : BigInt(l)
      for (let i = 0n; i < 8n; i++) out.push(Number((BigInt.asUintN(64, big) >> (i * 8n)) & 0xffn))
    }
    while (out.length && out[out.length - 1] === 0) out.pop()
    return Buffer.from(out)
  }
  chunk.javaCache = {
    x: chunk.x,
    z: chunk.z,
    heightmaps: [],
    chunkData: col.dump(),
    blockEntities: [],
    skyLightMask: mask(light.skyLightMask),
    blockLightMask: mask(light.blockLightMask),
    emptySkyLightMask: mask(light.emptySkyLightMask),
    emptyBlockLightMask: mask(light.emptyBlockLightMask),
    skyLight: light.skyLight,
    blockLight: light.blockLight
  }
  return chunk.javaCache
}

module.exports = { encodeJavaChunk }
