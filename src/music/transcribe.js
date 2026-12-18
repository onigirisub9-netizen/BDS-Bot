// ============================================================
// 音楽(mp3・mp4・ogg などを読んだ PCM)から、音ブロックで鳴らす音を取り出す
//
// 音の読み込み(デコード)はアプリ(Android の MediaCodec)がして、ここには
// 1チャンネル・16bit の PCM と、その 1秒あたりのサンプル数が届く。
//
// やり方(ふつうの「耳コピ」の簡単な形):
//   1. 0.05秒(Minecraft の 1 tick)ごとに、窓をかけて FFT する
//   2. 音の高さ(MIDI の番号)ごとに、倍音(2倍・3倍…の周波数)も足して「その音らしさ」を出す
//   3. らしさの大きい順に、和音の数まで選ぶ(選んだ音の倍音は選ばない)
//   4. 前の tick になかった音・急に大きくなった音だけを「叩く」(音ブロックは鳴らしっぱなしにできない)
// 結果: [{ t: tick, p: MIDI の番号, v: 0〜1 の大きさ }]
// ============================================================

const TICK_PER_SEC = 20
const LOW = 36 // C2(これより低い音は拾わない)
const HIGH = 96 // C7

// 実数の FFT(長さは 2 の累乗)。返すのは 0〜n/2 の大きさ
function makeFft(n) {
  const levels = Math.log2(n)
  if (levels % 1) throw new Error('FFT の長さは 2 の累乗')
  const rev = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b)
    rev[i] = r
  }
  const cos = new Float64Array(n / 2)
  const sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n)
    sin[i] = Math.sin((2 * Math.PI * i) / n)
  }
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  const mag = new Float32Array(n / 2 + 1)
  return input => {
    for (let i = 0; i < n; i++) {
      re[rev[i]] = input[i]
      im[rev[i]] = 0
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2
      const step = n / size
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j
          const b = a + half
          const tr = re[b] * cos[k] + im[b] * sin[k]
          const ti = im[b] * cos[k] - re[b] * sin[k]
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
    }
    for (let i = 0; i <= n / 2; i++) mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i])
    return mag
  }
}

const freqOf = m => 440 * Math.pow(2, (m - 69) / 12)

// options:
//   sensitivity 0〜1(大きいほど小さな音も拾う。ふつう 0.5)
//   maxPoly     1 tick に鳴らす音の数の上限(ふつう 3)
//   minGap      同じ音を叩き直すまでの最短の tick(ふつう 2)
function transcribe(samples, sampleRate, options = {}) {
  const sensitivity = clamp(options.sensitivity ?? 0.5, 0, 1)
  const maxPoly = Math.max(1, Math.min(8, Math.round(options.maxPoly ?? 3)))
  const minGap = Math.max(1, Math.round(options.minGap ?? 2))
  const data = toFloat(samples)
  // 窓の長さ: 約 0.19 秒(16000Hz なら 4096 の窓に 3072 だけ入れる)。低い音の高さを見分けるには長い窓が要る
  const n = 4096
  const windowLength = Math.min(n, Math.round(sampleRate * 0.19))
  const hann = new Float32Array(windowLength)
  for (let i = 0; i < windowLength; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowLength - 1))
  const fft = makeFft(n)
  const binHz = sampleRate / n
  const nyquist = sampleRate / 2

  // 音の高さごとに、見る FFT の範囲(±半音の半分)
  const ranges = []
  for (let m = LOW; m <= HIGH + 36; m++) {
    const f = freqOf(m)
    if (f * 1.03 >= nyquist) break
    const lo = Math.max(1, Math.floor((f * Math.pow(2, -0.5 / 12)) / binHz))
    const hi = Math.max(lo, Math.ceil((f * Math.pow(2, 0.5 / 12)) / binHz))
    ranges[m] = [lo, hi]
  }
  const top = Math.min(HIGH, ranges.length - 1)

  const frames = Math.max(0, Math.floor(((data.length - windowLength) / sampleRate) * TICK_PER_SEC) + 1)
  const buf = new Float32Array(n)
  const energy = new Float32Array(ranges.length) // 音の高さごとの大きさ(倍音を足す前)
  const salience = [] // 各 tick の「その音らしさ」(倍音を足した後)
  const loud = new Float32Array(frames)
  for (let t = 0; t < frames; t++) {
    // (窓の真ん中を、その tick の少し前に置く。後ろまで広げると、まだ鳴っていない音を先に拾う)
    const start = Math.round((t / TICK_PER_SEC - 0.02) * sampleRate - windowLength / 2)
    buf.fill(0)
    for (let i = 0; i < windowLength; i++) buf[i] = (start + i >= 0 ? data[start + i] || 0 : 0) * hann[i]
    const mag = fft(buf)
    for (let m = LOW; m < ranges.length; m++) {
      const r = ranges[m]
      if (!r) continue
      let best = 0
      for (let k = r[0]; k <= r[1]; k++) if (mag[k] > best) best = mag[k]
      energy[m] = best
    }
    const s = new Float32Array(top + 1)
    let frameMax = 0
    for (let m = LOW; m <= top; m++) {
      const base = energy[m]
      if (base <= 0) continue
      let sum = base
      // 倍音(2〜6倍)。無い倍音は数えない
      for (let h = 2; h <= 6; h++) {
        const hm = Math.round(m + 12 * Math.log2(h))
        if (hm >= ranges.length) break
        sum += Math.min(energy[hm], base * 2) / Math.pow(h, 0.7)
      }
      s[m] = sum
      if (sum > frameMax) frameMax = sum
    }
    salience.push(s)
    loud[t] = frameMax
  }

  // 曲全体の大きさ(静かな所の雑音を拾わないように、上から 10% の大きさを基準にする)
  const sorted = Array.from(loud).sort((a, b) => a - b)
  const ref = sorted[Math.floor(sorted.length * 0.9)] || 0
  const floor = ref * Math.pow(10, -(1.0 + sensitivity * 2.0)) // 基準より 20〜60dB 小さい音まで
  const relative = 0.6 - sensitivity * 0.4 // その tick のいちばん大きい音の 20〜60% 以上

  const notes = []
  let prevPicked = new Map() // 前の tick に鳴っていた音 → らしさ
  const lastHit = new Map()
  for (let t = 0; t < frames; t++) {
    const s = salience[t]
    const frameMax = loud[t]
    const picked = new Map()
    if (frameMax > floor) {
      const blocked = new Set()
      const order = []
      for (let m = LOW; m <= top; m++) if (s[m] > 0) order.push(m)
      order.sort((a, b) => s[b] - s[a])
      for (const m of order) {
        if (picked.size >= maxPoly) break
        if (s[m] < frameMax * relative || s[m] < floor) break
        if (blocked.has(m)) continue
        // 山のてっぺんだけ(となりの半音より大きい)
        if (s[m] < (s[m - 1] || 0) || s[m] < (s[m + 1] || 0)) continue
        picked.set(m, s[m])
        // 選んだ音の倍音と、となりの半音は選ばない
        blocked.add(m - 1).add(m + 1)
        for (let h = 2; h <= 6; h++) {
          const hm = Math.round(m + 12 * Math.log2(h))
          blocked.add(hm).add(hm - 1).add(hm + 1)
        }
      }
    }
    for (const [m, value] of picked) {
      const before = prevPicked.get(m) ?? (prevPicked.get(m - 1) || prevPicked.get(m + 1) ? value : 0)
      // 新しく出た音か、急に大きくなった音(同じ高さで弾き直した)だけ叩く
      // (弾き直しは、前に叩いてから 4 tick 以上たってから。鳴り始めの音は窓に入るにつれて大きくなるので、それを弾き直しと間違えない)
      const since = t - (lastHit.get(m) ?? -99)
      const onset = before === 0 ? since >= minGap : value > before * 1.8 && since >= Math.max(4, minGap)
      if (!onset) continue
      lastHit.set(m, t)
      notes.push({ t, p: m, v: Math.min(1, value / (ref || 1)) })
    }
    prevPicked = picked
  }
  return notes
}

function toFloat(samples) {
  if (samples instanceof Float32Array || samples instanceof Float64Array) return samples
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768
  return out
}

function clamp(v, lo, hi) {
  v = Number(v)
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo
}

module.exports = { transcribe, makeFft, TICK_PER_SEC }
