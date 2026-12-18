// ============================================================
// チャンク(16×16 の柱。高さ -64〜319 = 16 段 × 24)
//
// ブロックは段ごとに「その段で使う番号の一覧(palette)」と「4096 マスの添え字」で持つ。
// 並びは Bedrock と同じ XZY(添え字 = x*256 + z*16 + y)。
// ============================================================

const MIN_Y = -64
const SECTIONS = 24

class Section {
  constructor(fill) {
    this.palette = [fill]
    this.data = null // null = 全部 palette[0]
  }

  get(i) { return this.data ? this.palette[this.data[i]] : this.palette[0] }

  set(i, hash) {
    let idx = this.palette.indexOf(hash)
    if (idx < 0) {
      if (!this.data && this.palette.length === 1 && this.palette[0] === hash) return
      idx = this.palette.push(hash) - 1
    }
    if (!this.data) {
      if (idx === 0) return
      this.data = new Uint16Array(4096)
    }
    this.data[i] = idx
  }

  // 使わなくなった番号を一覧から外す(保存と送る前)
  compact() {
    if (!this.data) return
    const used = new Map()
    const palette = []
    const data = new Uint16Array(4096)
    for (let i = 0; i < 4096; i++) {
      const hash = this.palette[this.data[i]]
      let idx = used.get(hash)
      if (idx === undefined) { idx = palette.push(hash) - 1; used.set(hash, idx) }
      data[i] = idx
    }
    this.palette = palette
    this.data = palette.length === 1 ? null : data
  }
}

class Chunk {
  constructor(x, z, air) {
    this.x = x
    this.z = z
    this.air = air
    this.sections = new Array(SECTIONS).fill(null) // null = 全部空気
    this.biomes = new Array(SECTIONS).fill(1) // 段ごとのバイオームの番号(1 = 草原)
    this.dirty = false // 生成のあと、ブロックが変わった(保存する)
    this.blockEntities = new Map() // "x,y,z" -> 中身(チェストなど)
  }

  static index(x, y, z) { return (x << 8) | (z << 4) | (y & 15) }

  get(x, y, z) {
    const s = this.sections[(y - MIN_Y) >> 4]
    return s ? s.get(Chunk.index(x, y, z)) : this.air
  }

  set(x, y, z, hash) {
    const si = (y - MIN_Y) >> 4
    if (si < 0 || si >= SECTIONS) return false
    let s = this.sections[si]
    if (!s) {
      if (hash === this.air) return false
      s = this.sections[si] = new Section(this.air)
    }
    s.set(Chunk.index(x, y, z), hash)
    this.javaCache = null // (Java 版に送る形を作り直す)
    return true
  }

  // 一番上の空気でないブロックの y(なければ null)
  top(x, z) {
    for (let si = SECTIONS - 1; si >= 0; si--) {
      const s = this.sections[si]
      if (!s) continue
      for (let y = 15; y >= 0; y--) {
        if (s.get(Chunk.index(x, y, z)) !== this.air) return MIN_Y + si * 16 + y
      }
    }
    return null
  }

  // ---- 通信の形(level_chunk の payload) ----
  encode() {
    const out = new Writer()
    let count = 0
    for (let si = 0; si < SECTIONS; si++) {
      const s = this.sections[si]
      if (s) { s.compact(); if (s.data || s.palette[0] !== this.air) count = si + 1 }
    }
    for (let si = 0; si < count; si++) {
      out.u8(9) // 形の版
      out.u8(1) // レイヤーの数
      out.i8(si + (MIN_Y >> 4)) // 段の番号(-4〜19)
      const s = this.sections[si]
      writeStorage(out, s ? s.palette : [this.air], s?.data)
    }
    // バイオーム(24 段とも、1種類だけ)
    for (let si = 0; si < SECTIONS; si++) {
      out.u8(1) // 0 ビット・通信の形
      out.zigzag(this.biomes[si])
    }
    out.u8(0) // 境界のブロック(教育版)の数
    return { count, payload: out.buffer() }
  }

  // ---- 保存の形(自前の形: 段ごとに palette と添え字) ----
  serialize() {
    const out = new Writer()
    out.u8(1) // 保存の形の版
    for (let si = 0; si < SECTIONS; si++) {
      const s = this.sections[si]
      if (s) s.compact()
      if (!s || (!s.data && s.palette[0] === this.air)) { out.u8(0); continue }
      out.u8(s.data ? 2 : 1)
      out.varint(s.palette.length)
      for (const h of s.palette) out.i32(h)
      if (s.data) out.bytes(Buffer.from(s.data.buffer, s.data.byteOffset, s.data.byteLength))
    }
    for (let si = 0; si < SECTIONS; si++) out.varint(this.biomes[si])
    const entities = JSON.stringify([...this.blockEntities])
    out.varint(Buffer.byteLength(entities))
    out.bytes(Buffer.from(entities))
    return out.buffer()
  }

  static deserialize(x, z, air, buffer) {
    const c = new Chunk(x, z, air)
    let o = 0
    const varint = () => { let v = 0, s = 0, b; do { b = buffer[o++]; v |= (b & 0x7f) << s; s += 7 } while (b & 0x80); return v >>> 0 }
    if (buffer[o++] !== 1) throw new Error('知らない保存の形')
    for (let si = 0; si < SECTIONS; si++) {
      const kind = buffer[o++]
      if (kind === 0) continue
      const n = varint()
      const palette = []
      for (let i = 0; i < n; i++) { palette.push(buffer.readInt32LE(o)); o += 4 }
      const s = new Section(palette[0])
      s.palette = palette
      if (kind === 2) {
        s.data = new Uint16Array(4096)
        for (let i = 0; i < 4096; i++) s.data[i] = buffer.readUInt16LE(o + i * 2)
        o += 8192
      }
      c.sections[si] = s
    }
    for (let si = 0; si < SECTIONS; si++) c.biomes[si] = varint()
    const len = varint()
    c.blockEntities = new Map(JSON.parse(buffer.subarray(o, o + len).toString()))
    return c
  }
}

function writeStorage(out, palette, data) {
  if (!data || palette.length === 1) {
    out.u8(1) // 0 ビット
    out.zigzag(palette[0])
    return
  }
  let bits = 1
  while ((1 << bits) < palette.length) bits++
  bits = [1, 2, 3, 4, 5, 6, 8, 16].find(b => b >= bits)
  const perWord = Math.floor(32 / bits)
  const words = Math.ceil(4096 / perWord)
  out.u8((bits << 1) | 1)
  const buf = Buffer.alloc(words * 4)
  let pos = 0
  for (let w = 0; w < words; w++) {
    let word = 0
    for (let b = 0; b < perWord && pos < 4096; b++) word |= data[pos++] << (b * bits)
    buf.writeUInt32LE(word >>> 0, w * 4)
  }
  out.bytes(buf)
  out.zigzag(palette.length)
  for (const h of palette) out.zigzag(h)
}

class Writer {
  constructor() { this.parts = []; this.size = 0 }
  bytes(b) { this.parts.push(b); this.size += b.length }
  u8(v) { this.bytes(Buffer.from([v & 0xff])) }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v); this.bytes(b) }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.bytes(b) }
  varint(v) {
    const arr = []
    v >>>= 0
    while (v >= 0x80) { arr.push((v & 0x7f) | 0x80); v >>>= 7 }
    arr.push(v)
    this.bytes(Buffer.from(arr))
  }
  zigzag(v) { this.varint(((v << 1) ^ (v >> 31)) >>> 0) }
  buffer() { return Buffer.concat(this.parts, this.size) }
}

module.exports = { Chunk, MIN_Y, SECTIONS }
