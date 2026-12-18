// ============================================================
// 管理画面の効果音: 入っている Minecraft(統合版)の本体(APK)から、本物の音を読む
//
// 統合版の音は FMOD の .fsb(FSB5)で、中身は FADPCM(FMOD の ADPCM)。それを PCM の WAV にして返す。
// 本体の APK の場所は、アプリ(BotService)が MINECRAFT_APK で教える。なければ「ダウンロード」の Minecraft の APK を探す。
// 本体がない所(Windows の PC など)では null を返し、画面は自分で作った音を鳴らす。
// (本体の音はこの端末の中で読んで鳴らすだけで、どこにも配らない)
// ============================================================

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

// 鳴らす音: 出来事 → 本体の中の音(いくつかあれば、その中から選ぶ)
const SOUNDS = {
  chat: ['random/pop'],
  hurt: ['damage/hit1', 'damage/hit2', 'damage/hit3'],
  death: ['random/hurt'],
  spawn: ['random/levelup'],
  login: ['random/orb'],
  click: ['random/click']
}
const PREFIX = 'assets/assets/resource_packs/vanilla/sounds/'

let apkCache
function findApk() {
  if (apkCache !== undefined) return apkCache
  const list = []
  if (process.env.MINECRAFT_APK) list.push(process.env.MINECRAFT_APK)
  for (const dir of ['/storage/emulated/0/Download', '/sdcard/Download']) {
    try { for (const f of fs.readdirSync(dir)) if (/minecraft.*\.apk$/i.test(f) && !/part/i.test(f)) list.push(path.join(dir, f)) } catch (_) {}
  }
  apkCache = null
  for (const file of list) {
    try { if (readCentral(file).has(PREFIX + 'random/pop.fsb')) { apkCache = file; break } } catch (_) {}
  }
  return apkCache
}

// ---------- zip(APK)の中の1つのファイルを読む(中央ディレクトリだけを読んで、そのファイルの所だけ開く) ----------
const centrals = new Map()
function readCentral(file) {
  if (centrals.has(file)) return centrals.get(file)
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const tailLen = Math.min(size, 65557)
    const tail = Buffer.alloc(tailLen)
    fs.readSync(fd, tail, 0, tailLen, size - tailLen)
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error('zip ではない')
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    const cd = Buffer.alloc(cdSize)
    fs.readSync(fd, cd, 0, cdSize, cdOffset)
    const entries = new Map()
    for (let o = 0; o + 46 <= cd.length && cd.readUInt32LE(o) === 0x02014b50;) {
      const method = cd.readUInt16LE(o + 10)
      const compressed = cd.readUInt32LE(o + 20)
      const nameLen = cd.readUInt16LE(o + 28)
      const extraLen = cd.readUInt16LE(o + 30)
      const commentLen = cd.readUInt16LE(o + 32)
      const local = cd.readUInt32LE(o + 42)
      const name = cd.toString('utf8', o + 46, o + 46 + nameLen)
      if (name.startsWith(PREFIX)) entries.set(name, { method, compressed, local })
      o += 46 + nameLen + extraLen + commentLen
    }
    centrals.set(file, entries)
    return entries
  } finally {
    fs.closeSync(fd)
  }
}

function readEntry(file, name) {
  const e = readCentral(file).get(name)
  if (!e) return null
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(30)
    fs.readSync(fd, head, 0, 30, e.local)
    const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
    const data = Buffer.alloc(e.compressed)
    fs.readSync(fd, data, 0, e.compressed, start)
    return e.method === 8 ? zlib.inflateRawSync(data) : data
  } finally {
    fs.closeSync(fd)
  }
}

// ---------- FSB5(FADPCM)→ PCM ----------
const FREQUENCIES = { 1: 8000, 2: 11000, 3: 11025, 4: 16000, 5: 22050, 6: 24000, 7: 32000, 8: 44100, 9: 48000 }
const FADPCM_COEFS = [[0, 0], [60, 0], [122, 60], [115, 52], [98, 55], [0, 0], [0, 0], [0, 0]]
const FRAME = 0x8c // 1つの区切り: 頭 0x0c(係数・ずらす量・前の2つ)+ 中身 0x80(256 個)

function decodeFsb(buf) {
  if (buf.toString('latin1', 0, 4) !== 'FSB5') throw new Error('FSB5 ではない')
  const version = buf.readUInt32LE(4)
  const headersSize = buf.readUInt32LE(12)
  const namesSize = buf.readUInt32LE(16)
  const dataSize = buf.readUInt32LE(20)
  const codec = buf.readUInt32LE(24)
  if (codec !== 16) throw new Error(`FADPCM ではない(${codec})`)
  const base = version === 0 ? 0x40 : 0x3c
  // 1つ目の音だけ読む(効果音はどれも1つ)
  let o = base
  const raw = buf.readBigUInt64LE(o)
  o += 8
  let frequency = FREQUENCIES[Number((raw >> 1n) & 0xfn)] || 44100
  let channels = Number((raw >> 5n) & 1n) + 1
  let more = Number(raw & 1n)
  while (more) {
    const v = buf.readUInt32LE(o)
    more = v & 1
    const size = (v >>> 1) & 0xffffff
    const type = (v >>> 25) & 0x7f
    if (type === 1) channels = buf[o + 4]
    if (type === 2) frequency = buf.readUInt32LE(o + 4)
    o += 4 + size
  }
  const start = base + headersSize + namesSize
  const data = buf.subarray(start, start + dataSize)
  const frames = Math.floor(data.length / FRAME)
  const perChannel = Math.floor(frames / channels)
  const out = new Int16Array(perChannel * 256 * channels)
  for (let ch = 0; ch < channels; ch++) {
    for (let f = 0; f < perChannel; f++) {
      const fo = (f * channels + ch) * FRAME // (チャンネルごとに区切りが交互に並ぶ)
      const coefs = data.readUInt32LE(fo)
      const shifts = data.readUInt32LE(fo + 4)
      let hist1 = data.readInt16LE(fo + 8)
      let hist2 = data.readInt16LE(fo + 10)
      let n = f * 256
      for (let i = 0; i < 8; i++) {
        const [c1, c2] = FADPCM_COEFS[((coefs >>> (i * 4)) & 0xf) % 7]
        const shift = 22 - ((shifts >>> (i * 4)) & 0xf)
        for (let j = 0; j < 4; j++) {
          const nibbles = data.readUInt32LE(fo + 0x0c + i * 0x10 + j * 4)
          for (let k = 0; k < 8; k++) {
            let s = (((nibbles >>> (k * 4)) & 0xf) << 28) >> shift
            s = (s - hist2 * c2 + hist1 * c1) >> 6
            s = Math.max(-32768, Math.min(32767, s))
            out[n * channels + ch] = s
            n++
            hist2 = hist1
            hist1 = s
          }
        }
      }
    }
  }
  return { pcm: out, frequency, channels }
}

function toWav({ pcm, frequency, channels }) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8)
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22)
  h.writeUInt32LE(frequency, 24); h.writeUInt32LE(frequency * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

// 出来事の音(WAV)。本体がなければ null
const wavCache = new Map()
function soundFor(event) {
  const list = SOUNDS[event]
  if (!list) return null
  const name = list[Math.floor(Math.random() * list.length)]
  if (wavCache.has(name)) return wavCache.get(name)
  const apk = findApk()
  if (!apk) return null
  let wav = null
  try {
    const fsb = readEntry(apk, `${PREFIX}${name}.fsb`)
    if (fsb) wav = toWav(decodeFsb(fsb))
  } catch (e) {
    console.log(`⚠️ 効果音を読めない(${name}): ${e.message}`)
  }
  wavCache.set(name, wav)
  return wav
}

module.exports = { soundFor, decodeFsb, toWav, SOUNDS, available: () => !!findApk() }
