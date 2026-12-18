// ============================================================
// 曲の音を、そこにある音ブロックで鳴らせるように並べ直す
//
// 音ブロックは 1つで 25 の高さ(右クリック 0〜24 回)。楽器は下のブロックで決まり、楽器ごとに鳴る高さの範囲が違う。
// 楽器の番号は、叩いたときにサーバーが送る level_sound_event(note)の extra_data の上の 8bit(下の 8bit が高さ)。
// (1.26.63 の BDS で確かめた: 下が金ブロックなら 6 = ベル)
// ============================================================

// 番号 → { name, base: 高さ 0 の MIDI の番号(null は打楽器・頭の音で、高さがない)}
const INSTRUMENTS = [
  { name: 'harp', base: 54 }, // ほかのブロック(ピアノ)F#3〜F#5
  { name: 'basedrum', base: null },
  { name: 'snare', base: null },
  { name: 'hat', base: null },
  { name: 'bass', base: 30 }, // 木
  { name: 'flute', base: 66 }, // 粘土
  { name: 'bell', base: 78 }, // 金ブロック
  { name: 'guitar', base: 42 }, // 羊毛
  { name: 'chime', base: 78 }, // 氷
  { name: 'xylophone', base: 78 }, // 骨ブロック
  { name: 'iron_xylophone', base: 54 }, // 鉄ブロック
  { name: 'cow_bell', base: 66 }, // ソウルサンド
  { name: 'didgeridoo', base: 30 }, // カボチャ
  { name: 'bit', base: 54 }, // エメラルドブロック
  { name: 'banjo', base: 54 }, // 干し草
  { name: 'pling', base: 54 } // グロウストーン
]
const SPAN = 24 // 0〜24

const instrumentOf = id => INSTRUMENTS[id] || { name: 'mob' + id, base: null }
const pitchOf = block => (block.note === null || block.note === undefined || instrumentOf(block.inst).base === null ? null : instrumentOf(block.inst).base + block.note)
const rangeOf = block => {
  const base = instrumentOf(block.inst).base
  return base === null ? null : [base, base + SPAN]
}

// 鳴らせる高さの範囲(重なりはまとめない。入っているかを見るだけ)
function rangesOf(blocks) {
  const out = []
  for (const b of blocks) {
    const r = b.inst === null || b.inst === undefined ? null : rangeOf(b)
    if (r && !out.some(o => o[0] === r[0])) out.push(r)
  }
  // (まだ楽器が分からなければ、ふつうの音ブロック(ピアノ)とみなす)
  return out.length ? out : [[54, 54 + SPAN]]
}

const inside = (p, ranges) => ranges.some(r => p >= r[0] && p <= r[1])

// 曲の音を、鳴らせる範囲に入れる。まず曲全体をオクターブ単位でずらして、いちばん多く入る所を選び、
// はみ出した音だけ1つずつオクターブを上げ下げして入れる
function fit(notes, ranges, { transpose = 0 } = {}) {
  let best = 0
  let bestCount = -1
  for (let s = -48; s <= 48; s += 12) {
    let count = 0
    for (const n of notes) if (inside(n.p + transpose + s, ranges)) count++
    if (count > bestCount || (count === bestCount && Math.abs(s) < Math.abs(best))) { best = s; bestCount = count }
  }
  const out = []
  for (const n of notes) {
    let p = n.p + transpose + best
    if (!inside(p, ranges)) {
      let found = null
      for (let k = 1; k <= 8 && found === null; k++) {
        if (inside(p - 12 * k, ranges)) found = p - 12 * k
        else if (inside(p + 12 * k, ranges)) found = p + 12 * k
      }
      if (found === null) continue
      p = found
    }
    out.push({ t: n.t, p, v: n.v })
  }
  // 同じ tick の同じ高さは1つ
  const seen = new Set()
  return { shift: best, notes: out.filter(n => (seen.has(n.t * 256 + n.p) ? false : seen.add(n.t * 256 + n.p))) }
}

// どの音ブロックでどの高さを鳴らすかを決める。足りなければ、合わせる(右クリック)回数も出す
//   blocks: [{ key, inst, note }](note が null = まだ分からない。先に叩いて調べる)
//   notes:  fit の後の音
//   tune:   false なら合わせない(今の高さのブロックだけで鳴らす)
// 結果: { use: Map(高さ → key), tune: [{ key, from, to, clicks }], missing: [高さ](ブロックが足りない), substitute: Map(高さ → 代わりの高さ)}
function plan(blocks, notes, { tune: allowTune = true } = {}) {
  const counts = new Map()
  for (const n of notes) counts.set(n.p, (counts.get(n.p) || 0) + 1)
  const wanted = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a - b)
  const free = new Map(blocks.filter(b => rangeOf(b) && b.note !== null && b.note !== undefined).map(b => [b.key, b]))
  const use = new Map()
  const tune = []
  // 1. もう同じ高さのブロックがあれば、それを使う(合わせなくてよい)
  for (const p of wanted) {
    const b = [...free.values()].find(b => pitchOf(b) === p)
    if (b) { use.set(p, b.key); free.delete(b.key) }
  }
  // 2. 残りの高さは、右クリックの回数がいちばん少ないブロックを合わせる(合わせないときは、ここをしない)
  for (const p of wanted) {
    if (use.has(p) || !allowTune) continue
    let best = null
    let bestClicks = Infinity
    for (const b of free.values()) {
      const r = rangeOf(b)
      if (p < r[0] || p > r[1]) continue
      const to = p - r[0]
      const clicks = (to - b.note + SPAN + 1) % (SPAN + 1)
      if (clicks < bestClicks) { best = b; bestClicks = clicks }
    }
    if (!best) continue
    free.delete(best.key)
    use.set(p, best.key)
    tune.push({ key: best.key, from: best.note, to: p - rangeOf(best)[0], clicks: bestClicks })
  }
  // 3. ブロックが足りなかった高さは、オクターブ違いの同じ音(なければ近い音)で鳴らす
  const missing = wanted.filter(p => !use.has(p))
  const substitute = new Map()
  const have = [...use.keys()]
  for (const p of missing) {
    let best = null
    let score = Infinity
    for (const q of have) {
      const d = Math.abs(q - p)
      // (同じ音名を優先する: 半音でもずれると、ずれた音に聞こえる)
      const s = (d % 12 === 0 ? 0 : 100) + d
      if (s < score) { best = q; score = s }
    }
    if (best !== null && score < 100 + 3) substitute.set(p, best)
  }
  return { use, tune, missing, substitute }
}

// 音の名前(C4 など)
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const noteName = p => NAMES[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1)

module.exports = { INSTRUMENTS, SPAN, instrumentOf, pitchOf, rangeOf, rangesOf, fit, plan, noteName }
