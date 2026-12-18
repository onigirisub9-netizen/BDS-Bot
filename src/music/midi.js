// ============================================================
// MIDI ファイル(.mid)を、音ブロックで鳴らす音にする
// 結果は transcribe.js と同じ形: [{ t: tick(0.05秒), p: MIDI の番号, v: 0〜1 }]
// 打楽器のチャンネル(10番)は、音の高さがないので外す
// ============================================================

const TICK_PER_SEC = 20

function isMidi(buf) {
  return buf.length >= 14 && buf.toString('latin1', 0, 4) === 'MThd'
}

function parseMidi(buf) {
  if (!isMidi(buf)) throw new Error('MIDI ではありません')
  const format = buf.readUInt16BE(8)
  const trackCount = buf.readUInt16BE(10)
  const division = buf.readUInt16BE(12)
  if (division & 0x8000) {
    // SMPTE の時間(めったにない): 1秒 = fps × 1コマの数
    const fps = 256 - (division >> 8)
    const perFrame = division & 0xff
    return collect(buf, trackCount, null, fps * perFrame)
  }
  return collect(buf, trackCount, division, null, format)
}

function collect(buf, trackCount, ppq, smpteTicksPerSec) {
  const events = [] // { tick, kind: 'on' | 'tempo', note, vel, ch }
  let offset = 14
  for (let n = 0; n < trackCount && offset + 8 <= buf.length; n++) {
    const id = buf.toString('latin1', offset, offset + 4)
    const length = buf.readUInt32BE(offset + 4)
    const start = offset + 8
    const end = Math.min(buf.length, start + length)
    offset = end
    if (id !== 'MTrk') continue
    let p = start
    let tick = 0
    let status = 0
    const readVar = () => {
      let v = 0
      for (let i = 0; i < 4 && p < end; i++) {
        const b = buf[p++]
        v = (v << 7) | (b & 0x7f)
        if (!(b & 0x80)) break
      }
      return v
    }
    while (p < end) {
      tick += readVar()
      let b = buf[p]
      if (b & 0x80) { status = b; p++ } else if (!status) break // (続きの印が最初に来た: 壊れている)
      const type = status & 0xf0
      const ch = status & 0x0f
      if (status === 0xff) {
        const meta = buf[p++]
        const len = readVar()
        if (meta === 0x51 && len === 3) events.push({ tick, kind: 'tempo', us: (buf[p] << 16) | (buf[p + 1] << 8) | buf[p + 2] })
        p += len
        status = 0
      } else if (status === 0xf0 || status === 0xf7) {
        p += readVar()
        status = 0
      } else if (type === 0x90 || type === 0x80) {
        const note = buf[p++]
        const vel = buf[p++]
        if (type === 0x90 && vel > 0 && ch !== 9) events.push({ tick, kind: 'on', note, vel, ch })
      } else if (type === 0xa0 || type === 0xb0 || type === 0xe0) {
        p += 2
      } else if (type === 0xc0 || type === 0xd0) {
        p += 1
      } else {
        break
      }
    }
  }
  // (同じ時刻なら、テンポを先に)
  events.sort((a, b) => a.tick - b.tick || (a.kind === 'tempo' ? -1 : 0) - (b.kind === 'tempo' ? -1 : 0))
  const notes = []
  let us = 500000 // 四分音符 = 0.5秒(120 BPM)
  let lastTick = 0
  let seconds = 0
  for (const e of events) {
    seconds += smpteTicksPerSec ? (e.tick - lastTick) / smpteTicksPerSec : ((e.tick - lastTick) * us) / 1e6 / ppq
    lastTick = e.tick
    if (e.kind === 'tempo') { if (e.us > 0) us = e.us; continue }
    notes.push({ t: Math.round(seconds * TICK_PER_SEC), p: e.note, v: e.vel / 127 })
  }
  // 同じ tick の同じ音は1つ
  const seen = new Set()
  return notes.filter(n => {
    const key = n.t * 128 + n.p
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

module.exports = { parseMidi, isMidi }
