// ============================================================
// Bot用スキン
//
// bedrock-protocol 標準のペルソナスキンは PowerNukkitX の
// スキン検証で弾かれる(invalid_platform_skin)ので、
// 単純な 64x64 のクラシックスキンを自前で作って送る。
// (bedrock-protocol の skinData オプションはログイン情報全体に
//  マージされるので、足りないログイン項目もここに入れる)
// ============================================================

const SIZE = 64

// RGBA 1ピクセル単位で塗る
function makeSkinImage() {
  const img = Buffer.alloc(SIZE * SIZE * 4)

  function fill(x0, y0, w, h, [r, g, b]) {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * SIZE + x) * 4
        img[i] = r
        img[i + 1] = g
        img[i + 2] = b
        img[i + 3] = 255
      }
    }
  }

  const skin = [198, 140, 100]
  const shirt = [200, 40, 40]
  const pants = [40, 40, 120]

  fill(0, 0, 32, 16, skin)    // 頭
  fill(16, 16, 24, 16, shirt) // 胴体
  fill(40, 16, 16, 16, shirt) // 右腕
  fill(32, 48, 16, 16, shirt) // 左腕
  fill(0, 16, 16, 16, pants)  // 右脚
  fill(16, 48, 16, 16, pants) // 左脚

  return img
}

const skinData = {
  SkinId: 'Standard_Custom',
  SkinData: makeSkinImage().toString('base64'),
  SkinImageWidth: SIZE,
  SkinImageHeight: SIZE,
  SkinResourcePatch: Buffer.from(
    JSON.stringify({ geometry: { default: 'geometry.humanoid.custom' } })
  ).toString('base64'),
  SkinGeometryData: '',
  SkinGeometryDataEngineVersion: '',
  SkinAnimationData: '',
  AnimatedImageData: [],
  PersonaPieces: [],
  PieceTintColors: [],
  PersonaSkin: false,
  PremiumSkin: false,
  CapeData: '',
  CapeId: '',
  CapeImageWidth: 0,
  CapeImageHeight: 0,
  CapeOnClassicSkin: false,
  ArmSize: 'wide',
  SkinColor: '#0'
}

// スキンではないが、PowerNukkitX が必須とするログイン項目。
// bedrock-protocol は送らないので、どちらのスキンでも一緒に足す。
// (IsEduMode は「キーがあるだけ」で教育版扱いされるので入れない)
const extraLogin = {
  ClientEditorConnectionIntent: 0,
  ClientIsEditorCapable: false,
  PartyId: ''
}

// ---------- 好きなスキン(PNG)----------
// skins/<名前>.png(管理画面の「👕 スキン」で入れる)か、SKIN_FILE=場所 の PNG を使う。
// 細い腕(アレックス型)は skins/<名前>.json の {"slim":true} か SKIN_SLIM=1。
// 統合版のスキンの大きさは 64x32(古い形)・64x64・128x128 だけ
const fs = require('fs')
const zlib = require('zlib')
const paths = require('../paths')

const SIZES = ['64x32', '64x64', '128x128']

// PNG を RGBA の並びにする(色の形: グレー・RGB・パレット・グレー+透明・RGBA。8ビット。パレットは 1〜8 ビット。インターレースはなし)
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('PNG ではありません')
  let width, height, depth, type, interlace, palette = null, alpha = null
  const idat = []
  for (let i = 8; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i)
    const kind = buf.toString('latin1', i + 4, i + 8)
    const body = buf.subarray(i + 8, i + 8 + len)
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4)
      depth = body[8]; type = body[9]; interlace = body[12]
    } else if (kind === 'PLTE') palette = body
    else if (kind === 'tRNS') alpha = body
    else if (kind === 'IDAT') idat.push(body)
    else if (kind === 'IEND') break
    i += 12 + len
  }
  if (!width) throw new Error('PNG の中身が読めません')
  if (interlace) throw new Error('インターレースの PNG は読めません(保存し直してください)')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  if (!channels || (type === 3 ? ![1, 2, 4, 8].includes(depth) : depth !== 8)) throw new Error(`この形の PNG は読めません(色 ${type}・${depth}ビット)`)
  if (width * height > 256 * 256) throw new Error(`大きすぎます(${width}x${height})`)
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const bpp = Math.max(1, (channels * depth) >> 3) // フィルターで前のピクセルとして見るバイト数
  const stride = Math.ceil(width * channels * depth / 8)
  const rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const out = rows.subarray(y * stride, (y + 1) * stride)
    const prev = y ? rows.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      out[x] = v & 255
    }
  }
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const row = y * stride
      if (type === 3) {
        const bit = x * depth
        const index = (rows[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
        rgba[o] = palette?.[index * 3] ?? 0; rgba[o + 1] = palette?.[index * 3 + 1] ?? 0; rgba[o + 2] = palette?.[index * 3 + 2] ?? 0
        rgba[o + 3] = alpha && index < alpha.length ? alpha[index] : 255
      } else {
        const p = row + x * channels
        const gray = type === 0 || type === 4
        rgba[o] = rows[p]; rgba[o + 1] = gray ? rows[p] : rows[p + 1]; rgba[o + 2] = gray ? rows[p] : rows[p + 2]
        rgba[o + 3] = type === 4 ? rows[p + 1] : type === 6 ? rows[p + 3] : 255
      }
    }
  }
  return { width, height, rgba }
}

// <名前> の好きなスキンのファイル(なければ SKIN_FILE)
function skinFile(username) {
  const own = username && paths.root('skins', username.toLowerCase() + '.png')
  if (own && fs.existsSync(own)) return own
  return process.env.SKIN_FILE && fs.existsSync(process.env.SKIN_FILE) ? process.env.SKIN_FILE : null
}
function isSlim(username) {
  try { return !!JSON.parse(fs.readFileSync(paths.root('skins', username.toLowerCase() + '.json'), 'utf8')).slim } catch (_) {}
  return process.env.SKIN_SLIM === '1'
}

// PNG を確かめる(管理画面で入れるとき)。だめなら理由を投げる
function checkSkinPng(buf) {
  const { width, height } = decodePng(buf)
  if (!SIZES.includes(`${width}x${height}`)) throw new Error(`スキンの大きさは 64x64・64x32・128x128 だけです(この画像は ${width}x${height})`)
  return { width, height }
}

// 好きなスキンのログイン項目(なければ null)
function customSkin(username) {
  const file = skinFile(username)
  if (!file) return null
  const { width, height, rgba } = decodePng(fs.readFileSync(file))
  if (!SIZES.includes(`${width}x${height}`)) throw new Error(`スキンの大きさが ${width}x${height}(64x64・64x32・128x128 だけ)`)
  const slim = isSlim(username)
  // 64x32 は古い形(左手・左足がない)の体の形を使う
  const geometry = height === 32 ? 'geometry.humanoid' : slim ? 'geometry.humanoid.customSlim' : 'geometry.humanoid.custom'
  return {
    ...skinData,
    SkinId: `Custom_${require('crypto').createHash('md5').update(rgba).digest('hex').slice(0, 16)}${slim ? '_slim' : ''}`,
    SkinData: rgba.toString('base64'),
    SkinImageWidth: width,
    SkinImageHeight: height,
    SkinResourcePatch: Buffer.from(JSON.stringify({ geometry: { default: geometry } })).toString('base64'),
    ArmSize: slim ? 'slim' : 'wide'
  }
}

// skin: 'classic'(上の 64x64 スキン。PowerNukkitX 向け) / 'default'(bedrock-protocol 標準のスキン) / 'custom'(好きなスキン。なければ classic)
// サーバーによって受け付けるスキンが違う(invalidSkin で弾かれたら、ほかのを試す)
function loginData(skin = 'classic', username = '') {
  if (skin === 'custom') {
    try {
      const custom = customSkin(username)
      if (custom) return { ...custom, ...extraLogin }
    } catch (e) { console.log(`⚠️ 好きなスキンが読めないので、いつものスキンにする(${e.message})`) }
  }
  return skin === 'default' ? { ...extraLogin } : { ...skinData, ...extraLogin }
}

// 入ったあとにスキンを変える(player_skin)。ログイン項目の形から、通信の形に直す
function skinPacket(login, version) {
  const image = (w, h, data) => ({ width: w, height: h, data: Buffer.from(data || '', 'base64') })
  const newer = require('./version').compare(version, '1.26.40') >= 0
  return {
    skin_id: login.SkinId,
    play_fab_id: '',
    skin_resource_pack: Buffer.from(login.SkinResourcePatch, 'base64').toString(),
    skin_data: image(login.SkinImageWidth, login.SkinImageHeight, login.SkinData),
    animations: [],
    cape_data: image(0, 0, ''),
    // (BDS が流すのと同じ形にする。空や別の値だと、BDS に切られた)
    geometry_data: login.SkinGeometryData ? Buffer.from(login.SkinGeometryData, 'base64').toString() : 'null\n',
    geometry_data_version: login.SkinGeometryDataEngineVersion ? Buffer.from(login.SkinGeometryDataEngineVersion, 'base64').toString() : '0.0.0',
    animation_data: '',
    cape_id: '',
    full_skin_id: login.SkinId,
    arm_size: login.ArmSize === 'slim' ? 'slim' : 'wide',
    skin_color: newer ? 0 : '#0',
    personal_pieces: [],
    piece_tint_colors: [],
    premium: false,
    persona: false,
    cape_on_classic: false,
    primary_user: false,
    overriding_player_appearance: false,
    trusted: 'false',
    profile_hash: ''
  }
}

module.exports = { skinData, loginData, customSkin, skinFile, checkSkinPng, decodePng, skinPacket }
