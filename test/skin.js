// 好きなスキン: PNG を読める(色の形・フィルターいろいろ)・大きさを確かめる・入ったあとの着替え(player_skin)を全バージョンで書ける
//   node test/skin.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-'))
const { decodePng, checkSkinPng, customSkin, loginData, skinPacket } = require('../src/core/skin')

// PNG を作る(行ごとにフィルターを変えて、読む側の5種類のフィルターを全部通す)
function chunk(kind, body) {
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length, 0)
  out.write(kind, 4, 'latin1')
  body.copy(out, 8)
  out.writeUInt32BE(zlib.crc32 ? zlib.crc32(out.subarray(4, 8 + body.length)) : 0, 8 + body.length)
  return out
}
function encodePng(width, height, type, depth, rows, extra = []) {
  const bpp = Math.max(1, ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type] * depth) >> 3)
  const parts = []
  rows.forEach((row, y) => {
    const filter = y % 5
    const prev = y ? rows[y - 1] : Buffer.alloc(row.length)
    const line = Buffer.alloc(row.length)
    for (let x = 0; x < row.length; x++) {
      const a = x >= bpp ? row[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0
      let pred = 0
      if (filter === 1) pred = a
      else if (filter === 2) pred = b
      else if (filter === 3) pred = (a + b) >> 1
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      line[x] = (row[x] - pred) & 255
    }
    parts.push(Buffer.from([filter]), line)
  })
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = depth; ihdr[9] = type
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(Buffer.concat(parts))), chunk('IEND', Buffer.alloc(0))])
}
const pixel = (x, y) => [(x * 4) & 255, (y * 4) & 255, (x * y) & 255, (x + y) % 3 ? 255 : 0]

// RGBA 64x64
const rgbaRows = []
for (let y = 0; y < 64; y++) rgbaRows.push(Buffer.from([].concat(...Array.from({ length: 64 }, (_, x) => pixel(x, y)))))
const rgbaPng = encodePng(64, 64, 6, 8, rgbaRows)
const got = decodePng(rgbaPng)
assert.strictEqual(got.width, 64)
for (const [x, y] of [[0, 0], [5, 9], [63, 63], [31, 40]]) assert.deepStrictEqual([...got.rgba.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)], pixel(x, y), `RGBA の (${x},${y}) が違う`)

// RGB 64x32
const rgbRows = []
for (let y = 0; y < 32; y++) rgbRows.push(Buffer.from([].concat(...Array.from({ length: 64 }, (_, x) => pixel(x, y).slice(0, 3)))))
const rgb = decodePng(encodePng(64, 32, 2, 8, rgbRows))
assert.deepStrictEqual([...rgb.rgba.subarray((10 * 64 + 7) * 4, (10 * 64 + 7) * 4 + 4)], [...pixel(7, 10).slice(0, 3), 255])

// パレット 4ビット・透明つき
const palette = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255])
const palRows = []
for (let y = 0; y < 64; y++) palRows.push(Buffer.from(Array.from({ length: 32 }, (_, i) => (((i * 2) % 3) << 4) | ((i * 2 + 1) % 3))))
const pal = decodePng(encodePng(64, 64, 3, 4, palRows, [chunk('PLTE', palette), chunk('tRNS', Buffer.from([0, 255]))]))
assert.deepStrictEqual([...pal.rgba.subarray(0, 12)], [255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 255, 255], 'パレットの色・透明が違う')

// 大きさ: 50x50 は断る。PNG でない物も断る
assert.throws(() => checkSkinPng(encodePng(50, 50, 6, 8, Array.from({ length: 50 }, () => Buffer.alloc(200)))), /64x64/)
assert.throws(() => checkSkinPng(Buffer.from('hello')), /PNG/)

// skins/<名前>.png があれば、そのスキンで入る(細い腕は .json)。なければいつもの 64x64
assert.strictEqual(customSkin('Mikan'), null)
assert.strictEqual(loginData('custom', 'Mikan').SkinId, 'Standard_Custom')
fs.mkdirSync(path.join(process.env.BOT_DATA_DIR, 'skins'))
fs.writeFileSync(path.join(process.env.BOT_DATA_DIR, 'skins', 'mikan.png'), rgbaPng)
fs.writeFileSync(path.join(process.env.BOT_DATA_DIR, 'skins', 'mikan.json'), '{"slim":true}')
const login = loginData('custom', 'Mikan')
assert.ok(login.SkinId.startsWith('Custom_') && login.ArmSize === 'slim' && login.SkinImageHeight === 64)
assert.ok(Buffer.from(login.SkinResourcePatch, 'base64').toString().includes('customSlim'))
assert.ok(Buffer.from(login.SkinData, 'base64').equals(got.rgba))
assert.strictEqual(login.ClientIsEditorCapable, false, 'ログインに要る項目も入っている')

// 入ったあとの着替え(player_skin)を、対応する全バージョンで書いて読み戻せる
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { supported } = require('../src/core/version')
const { packetFixes } = require('../src/core/bedrock-client')
for (const version of supported()) {
  const types = require('minecraft-data')('bedrock_' + version).protocol.types
  const { prepare } = packetFixes(types)
  const params = { uuid: '12345678-1234-1234-1234-123456789abc', skin: skinPacket(login, version), skin_name: '', old_skin_name: '', is_verified: true }
  // 1.16.210 までは画像を文字の型で書く定義で、正しく送れないので送らない(legacy-116.js)
  if (prepare('player_skin', params) === null) { assert.ok(/^1\.16\.2[01]/.test(version), version + ': スキンを送らないのは 1.16.210 まで'); continue }
  const buf = createSerializer(version).createPacketBuffer({ name: 'player_skin', params: prepare('player_skin', params) })
  const back = createDeserializer(version).parsePacketBuffer(buf).data.params
  assert.strictEqual(back.skin.skin_data.width, 64, `${version}: スキンの幅が読み戻せない`)
  assert.strictEqual(back.skin.skin_data.data.length, 64 * 64 * 4, `${version}: スキンの中身が読み戻せない`)
  assert.strictEqual(back.skin.arm_size, 'slim', `${version}: 細い腕が読み戻せない`)
}

fs.rmSync(process.env.BOT_DATA_DIR, { recursive: true, force: true })
console.log('✅ 好きなスキン OK')
