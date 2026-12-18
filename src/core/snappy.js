// ============================================================
// bedrock-protocol は Snappy に対応していなくて、bot ごと落ちていた。
//  - 戻す(decompress): Snappy の形を全部読める
//  - 縮める(compress): 縮めずに「そのまま」の区切りだけで書く(Snappy として正しい形。小さくはならない)
// ============================================================

function readVarint(buf, pos) {
  let value = 0
  let shift = 0
  for (;;) {
    const b = buf[pos.i++]
    value += (b & 0x7f) * 2 ** shift
    if (b < 0x80) return value
    shift += 7
  }
}

function decompress(buf) {
  const pos = { i: 0 }
  const length = readVarint(buf, pos)
  const out = Buffer.alloc(length)
  let o = 0
  while (pos.i < buf.length) {
    const tag = buf[pos.i++]
    const type = tag & 3
    if (type === 0) {
      let len = tag >> 2
      if (len >= 60) {
        const bytes = len - 59
        len = buf.readUIntLE(pos.i, bytes)
        pos.i += bytes
      }
      len += 1
      buf.copy(out, o, pos.i, pos.i + len)
      pos.i += len
      o += len
      continue
    }
    let len, offset
    if (type === 1) {
      len = ((tag >> 2) & 7) + 4
      offset = ((tag >> 5) << 8) | buf[pos.i++]
    } else if (type === 2) {
      len = (tag >> 2) + 1
      offset = buf.readUInt16LE(pos.i)
      pos.i += 2
    } else {
      len = (tag >> 2) + 1
      offset = buf.readUInt32LE(pos.i)
      pos.i += 4
    }
    if (!offset || offset > o) throw new Error('Snappy: 壊れたデータ')
    for (let k = 0; k < len; k++, o++) out[o] = out[o - offset] // (重なってもよいので1バイトずつ)
  }
  if (o !== length) throw new Error('Snappy: 長さが合わない')
  return out
}

function compress(buf) {
  const parts = []
  // 長さ(varint)
  const head = []
  let n = buf.length
  do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; head.push(b) } while (n)
  parts.push(Buffer.from(head))
  for (let i = 0; i < buf.length; i += 65536) {
    const chunk = buf.subarray(i, i + 65536)
    const len = chunk.length - 1
    if (len < 60) parts.push(Buffer.from([len << 2]))
    else if (len < 256) parts.push(Buffer.from([60 << 2, len]))
    else parts.push(Buffer.from([61 << 2, len & 0xff, len >> 8]))
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

module.exports = { compress, decompress }
