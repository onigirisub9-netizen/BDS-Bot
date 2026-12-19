// ============================================================
// 形でまとめて建てる(!shape)
//
// 直線・壁・床・直方体・円・円柱・球・ドーム・ピラミッド・円錐・坂 の形を、ブロックの座標の一覧にする。
// 置くのは設計図(blueprint.js)と同じしくみ(下の段から1つずつ・材料が無ければ言う・クリエイティブなら出す)。
// 形の計算は自分で書いたもの(建築補助アドオンの「形のモード」を参考にした)。
// ============================================================

const MAX_BLOCKS = 4096

// 形の名前(日本語・英語どちらでも)
const ALIASES = {
  line: 'line', 直線: 'line', 線: 'line',
  wall: 'wall', 壁: 'wall',
  floor: 'floor', 床: 'floor',
  cube: 'cube', box: 'cube', 直方体: 'cube', 箱: 'cube',
  circle: 'circle', 円: 'circle',
  cylinder: 'cylinder', 円柱: 'cylinder',
  sphere: 'sphere', ball: 'sphere', 球: 'sphere',
  dome: 'dome', ドーム: 'dome',
  pyramid: 'pyramid', ピラミッド: 'pyramid',
  cone: 'cone', 円錐: 'cone',
  slope: 'slope', stairs: 'slope', 坂: 'slope', 斜め: 'slope',
}

// それぞれの形が受け取る大きさ(数の名前と既定値)
const SIZES = {
  line: [['長さ', 8]],
  wall: [['幅', 5], ['高さ', 3]],
  floor: [['幅', 5], ['奥行き', 5]],
  cube: [['幅', 5], ['高さ', 4], ['奥行き', 5]],
  circle: [['半径', 4]],
  cylinder: [['半径', 3], ['高さ', 4]],
  sphere: [['半径', 4]],
  dome: [['半径', 5]],
  pyramid: [['半径', 4]],
  cone: [['半径', 3], ['高さ', 6]],
  slope: [['長さ', 6], ['幅', 1]],
}

const LABEL = { line: '直線', wall: '壁', floor: '床', cube: '直方体', circle: '円', cylinder: '円柱', sphere: '球', dome: 'ドーム', pyramid: 'ピラミッド', cone: '円錐', slope: '坂' }

// 向き(yaw)を東西南北の4方向にそろえる。前 = [fx, fz]、右 = [rx, rz]
function facing(yaw) {
  const r = (yaw || 0) * Math.PI / 180
  const dx = -Math.sin(r), dz = Math.cos(r)
  const f = Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz) || 1]
  return { f, r: [-f[1], f[0]] }
}

// 形 → 相対座標の一覧。u = 右、v = 上、w = 前(中心のある形は中心が (0, 0, 0))
// fill: 'full'(中まで)・'hollow'(中空)
function shapeCells(shape, n, fill) {
  const out = []
  // 上限を超えたら、そこで止める(大きな球で何百万個も数えないように)
  const add = (u, v, w) => { if (out.push([u, v, w]) > MAX_BLOCKS) throw new RangeError('too many') }
  const hollow = fill === 'hollow'
  switch (shape) {
    case 'line':
      for (let w = 0; w < n[0]; w++) add(0, 0, w)
      break
    case 'wall':
      for (let u = 0; u < n[0]; u++) for (let v = 0; v < n[1]; v++) add(u, v, 0)
      break
    case 'floor':
      for (let u = 0; u < n[0]; u++) for (let w = 0; w < n[1]; w++) add(u, 0, w)
      break
    case 'cube': {
      const [W, H, D] = n
      for (let u = 0; u < W; u++) for (let v = 0; v < H; v++) for (let w = 0; w < D; w++) {
        const edge = u === 0 || u === W - 1 || v === 0 || v === H - 1 || w === 0 || w === D - 1
        if (!hollow || edge) add(u, v, w)
      }
      break
    }
    case 'circle': case 'cylinder': {
      const R = n[0], H = shape === 'circle' ? 1 : n[1]
      const inside = (u, w) => u * u + w * w <= (R + 0.5) * (R + 0.5)
      for (let u = -R; u <= R; u++) for (let w = -R; w <= R; w++) {
        if (!inside(u, w)) continue
        const rim = !inside(u + 1, w) || !inside(u - 1, w) || !inside(u, w + 1) || !inside(u, w - 1)
        for (let v = 0; v < H; v++) {
          // 円は「輪」(hollow のとき)か「円盤」。円柱の中空は、上下のふたも付けない筒
          if (!hollow || rim) add(u, v, w)
        }
      }
      break
    }
    case 'sphere': case 'dome': {
      const R = n[0]
      const inside = (u, v, w) => u * u + v * v + w * w <= (R + 0.5) * (R + 0.5)
      for (let u = -R; u <= R; u++) for (let v = shape === 'dome' ? 0 : -R; v <= R; v++) for (let w = -R; w <= R; w++) {
        if (!inside(u, v, w)) continue
        const shell = !inside(u + 1, v, w) || !inside(u - 1, v, w) || !inside(u, v + 1, w) || !inside(u, v - 1, w) || !inside(u, v, w + 1) || !inside(u, v, w - 1)
        if (!hollow || shell) add(u, shape === 'dome' ? v : v + R, w)
      }
      break
    }
    case 'pyramid': {
      const R = n[0]
      for (let v = 0; v <= R; v++) {
        const s = R - v
        for (let u = -s; u <= s; u++) for (let w = -s; w <= s; w++) {
          const edge = Math.abs(u) === s || Math.abs(w) === s || v === 0
          if (!hollow || edge) add(u, v, w)
        }
      }
      break
    }
    case 'cone': {
      const [R, H] = n
      for (let v = 0; v < H; v++) {
        const r = R * (1 - v / H)
        const inside = (u, w) => u * u + w * w <= (r + 0.5) * (r + 0.5)
        for (let u = -R; u <= R; u++) for (let w = -R; w <= R; w++) {
          if (!inside(u, w)) continue
          const rim = !inside(u + 1, w) || !inside(u - 1, w) || !inside(u, w + 1) || !inside(u, w - 1) || v === 0
          if (!hollow || rim) add(u, v, w)
        }
      }
      break
    }
    case 'slope':
      for (let w = 0; w < n[0]; w++) for (let u = 0; u < n[1]; u++) add(u, w, w)
      break
  }
  return out
}

// ブロックの名前。「stone,andesite*2,glass」のように , でつなぐと混ぜて置く(*数 は混ぜる割合)
function parseBlocks(t) {
  const mix = []
  for (const part of t.toLowerCase().split(',')) {
    const m = /^(?:minecraft:)?([a-z0-9_]{2,64})(?:\*(\d{1,2}))?$/.exec(part)
    if (!m) return null
    mix.push({ name: m[1], weight: Math.max(1, Number(m[2] || 1)) })
  }
  return mix.length && mix.length <= 8 ? mix : null
}

// 引数を読む: <形> <ブロック[,ブロック…]> [数…] [hollow|full] [mirror] [x数[up|front]] [gap数]
// 返り値: { shape, block, mix, sizes, fill, mirror, array } か { error }
function parseShape(args) {
  const a = [...args]
  const shape = ALIASES[(a.shift() || '').toLowerCase()]
  if (!shape) return { error: '形: ' + Object.keys(LABEL).join(' / ') }
  const mix = parseBlocks(a.shift() || '')
  if (!mix) return { error: 'ブロックの名前を書いてください(例: stone・oak_planks・glass。混ぜるなら stone,andesite*2)' }
  let fill = 'full', mirror = false
  const array = { n: 1, dir: 'right', gap: 1 }
  const nums = []
  while (a.length) {
    const t = a.shift().toLowerCase()
    let m
    if (/^(hollow|中空|空)$/.test(t)) fill = 'hollow'
    else if (/^(full|filled|詰める)$/.test(t)) fill = 'full'
    else if (/^(mirror|ミラー|鏡|反転)$/.test(t)) mirror = true
    else if ((m = /^[x×](\d{1,2})(right|up|front|右|上|前)?$/.exec(t))) {
      array.n = Math.max(1, Math.min(16, Number(m[1])))
      array.dir = { 右: 'right', 上: 'up', 前: 'front' }[m[2]] || m[2] || 'right'
    } else if ((m = /^(?:gap|間)(\d{1,2})$/.exec(t))) array.gap = Math.min(16, Number(m[1]))
    else if (/^\d{1,3}$/.test(t)) nums.push(Number(t))
    else return { error: `わからない言葉: ${t}` }
  }
  const spec = SIZES[shape]
  if (nums.length > spec.length) return { error: `${LABEL[shape]}の数は ${spec.map(s => s[0]).join('・')} です` }
  const sizes = spec.map((s, i) => Math.max(1, Math.min(64, nums[i] ?? s[1])))
  return { shape, block: mix[0].name, mix, sizes, fill, mirror, array }
}

// 座標から決まる「でたらめ」(同じ場所はいつも同じブロック。やり直しても置き直さない)
function pick(mix, x, y, z) {
  if (mix.length === 1) return mix[0].name
  let h = (x * 73856093) ^ (y * 19349663) ^ (z * 83492791)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h ^= h >>> 16
  const total = mix.reduce((s, b) => s + b.weight, 0)
  let r = (h >>> 0) % total
  for (const b of mix) { if (r < b.weight) return b.name; r -= b.weight }
  return mix[0].name
}

// 置くブロックの絶対座標の一覧。base = 足元、yaw = 向き。
// 角から始まる形は bot の 2 マス前から右へ、中心のある形は中心を前に置く(bot に重ならないように)
//   x3 … 同じ形を右(up: 上・front: 前)へ3つ並べる(間は gap、既定 1 マス)
//   mirror … 反対側にも同じ形(壁・床などは左にも、球などの中心のある形は後ろにも)
function buildBlocks(spec, base, yaw) {
  const { shape, sizes, fill } = spec
  const mix = spec.mix || [{ name: spec.block, weight: 1 }]
  const array = spec.array || { n: 1, dir: 'right', gap: 1 }
  const { f, r } = facing(yaw)
  const centered = ['circle', 'cylinder', 'sphere', 'dome', 'pyramid', 'cone'].includes(shape)
  const ahead = centered ? sizes[0] + 2 : 2
  const bx = Math.floor(base.x), oy = Math.floor(base.y), bz = Math.floor(base.z)
  let cells
  const tooMany = { error: `ブロックが多すぎます(上限 ${MAX_BLOCKS} 個。小さくするか hollow を付けてください)` }
  try { cells = shapeCells(shape, sizes, fill) } catch (e) {
    if (e instanceof RangeError) return tooMany
    throw e
  }
  // 並べる間隔 = 形の大きさ + gap
  const span = k => { let lo = Infinity, hi = -Infinity; for (const c of cells) { lo = Math.min(lo, c[k]); hi = Math.max(hi, c[k]) } return hi - lo + 1 }
  const axis = { right: 0, up: 1, front: 2 }[array.dir]
  const step = span(axis) + array.gap
  // (u, v, w) は bot から見た右・上・前。w には「前へ ahead マス」を足してある
  let rel = []
  for (let i = 0; i < array.n; i++) for (const [u, v, w] of cells) {
    const d = [0, 0, 0]; d[axis] = i * step
    rel.push([u + d[0], v + d[1], w + ahead + d[2]])
  }
  if (spec.mirror) rel = rel.concat(rel.map(([u, v, w]) => centered ? [u, v, -w] : [-u - 1, v, w]))
  if (rel.length > MAX_BLOCKS * 2) return tooMany
  const seen = new Set()
  const blocks = []
  for (const [u, v, w] of rel) {
    const x = bx + r[0] * u + f[0] * w
    const z = bz + r[1] * u + f[1] * w
    const y = oy + v
    const k = x + ',' + y + ',' + z
    if (seen.has(k)) continue
    seen.add(k)
    blocks.push({ x, y, z, name: pick(mix, x, y, z) })
  }
  if (blocks.length > MAX_BLOCKS) return tooMany
  const extra = [fill === 'hollow' ? '中空' : '', array.n > 1 ? `×${array.n}` : '', spec.mirror ? 'ミラー' : ''].filter(Boolean)
  return { blocks, title: `${LABEL[shape]}(${mix.map(b => b.name).join('+')}・${sizes.join('×')}${extra.map(e => '・' + e).join('')})` }
}

module.exports = { parseShape, parseBlocks, pick, buildBlocks, shapeCells, facing, LABEL, SIZES, MAX_BLOCKS }
