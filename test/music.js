// 🎵 演奏: 音楽(PCM)・MIDI から音を取り出す、音ブロックに割り当てる、管理画面の受け口
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bdsbot-music-'))
const { transcribe } = require('../src/music/transcribe')
const { parseMidi, isMidi } = require('../src/music/midi')
const { fit, plan, rangesOf, pitchOf, noteName } = require('../src/music/arrange')
const songs = require('../src/music/songs')

// ---------- 音の取り出し: 倍音つきの音(ピアノのように減っていく)を並べた PCM ----------
const sr = 16000
function synth(parts, dur = 0.5) {
  const out = new Int16Array(Math.round(sr * dur * parts.length))
  parts.forEach((ps, i) => {
    for (const p of ps) {
      const f = 440 * 2 ** ((p - 69) / 12)
      for (let j = 0; j < sr * dur; j++) {
        const t = j / sr
        const env = Math.exp(-t * 4) * Math.min(1, j / 80)
        let v = 0
        for (let h = 1; h <= 5; h++) v += Math.sin(2 * Math.PI * f * h * t) / h
        out[Math.round(i * sr * dur) + j] += (v * env * 5000) / ps.length
      }
    }
  })
  return out
}
const melody = [[60], [64], [67], [72], [60, 64, 67], [48], [55], [62], [62], [81]]
const notes = transcribe(synth(melody), sr)
const got = notes.map(n => `${n.t}:${n.p}`).sort().join(' ')
const want = melody.flatMap((ps, i) => ps.map(p => `${i * 10}:${p}`)).sort().join(' ')
assert.strictEqual(got, want, `取り出した音がちがう\n  取れた: ${got}\n  正しい: ${want}`)
// 無音からは何も取らない
assert.strictEqual(transcribe(new Int16Array(sr * 2), sr).length, 0)
console.log(`✅ 音楽から音を取り出す: ドミソ・和音・同じ音の弾き直し・低い音(C3)・高い音(A5)が、ちょうどの tick で ${notes.length}音`)

// ---------- MIDI: テンポが途中で変わる・2つのトラック・打楽器(10チャンネル)は外す ----------
function vlq(n) {
  const bytes = [n & 0x7f]
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80)
  return bytes
}
function track(events) {
  const body = events.flat()
  return [...Buffer.from('MTrk'), ...u32(body.length), ...body]
}
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const ppq = 480
const conductor = track([
  [...vlq(0), 0xff, 0x51, 3, 0x07, 0xa1, 0x20], // 500000µs = 120 BPM
  [...vlq(ppq * 2), 0xff, 0x51, 3, 0x0f, 0x42, 0x40], // 2拍後から 1000000µs = 60 BPM
  [...vlq(0), 0xff, 0x2f, 0]
])
const piano = track([
  [...vlq(0), 0x90, 60, 100], [...vlq(ppq), 0x80, 60, 0],
  [...vlq(0), 0x90, 64, 100], [...vlq(ppq), 0x90, 64, 0], // (音を止めるのを、強さ 0 の 0x90 で)
  [...vlq(0), 0x90, 67, 100], // 2拍目 = 1.0秒(ここからテンポが半分)
  [...vlq(ppq), 67, 0], // (続きの印: 前と同じ 0x90 で、強さ 0)
  [...vlq(0), 72, 90], // 3拍目 = 2.0秒
  [...vlq(0), 0x99, 36, 100], // 打楽器(外す)
  [...vlq(0), 0xff, 0x2f, 0]
])
const midiFile = Buffer.from([...Buffer.from('MThd'), ...u32(6), 0, 1, 0, 2, (ppq >> 8) & 255, ppq & 255, ...conductor, ...piano])
assert.ok(isMidi(midiFile))
const fromMidi = parseMidi(midiFile)
assert.deepStrictEqual(fromMidi.map(n => [n.t, n.p]), [[0, 60], [10, 64], [20, 67], [40, 72]])
console.log('✅ MIDI を読む: テンポの変わり目・続きの印・強さ 0 の音の止め・打楽器を外す')

// ---------- 並べ直す: 音ブロックの範囲(ピアノ F#3〜F#5)に入れる ----------
const harp = [[54, 78]]
const fitted = fit([{ t: 0, p: 40 }, { t: 1, p: 60 }, { t: 2, p: 90 }, { t: 3, p: 66 }], harp)
assert.strictEqual(fitted.shift, 0, '曲全体はずらさない(ほとんど入る)')
assert.deepStrictEqual(fitted.notes.map(n => n.p), [64, 60, 78, 66], 'はみ出した音だけ、オクターブを上げ下げして入れる')
// 全部低い曲は、全体を上げる
assert.strictEqual(fit([{ t: 0, p: 36 }, { t: 1, p: 40 }, { t: 2, p: 43 }], harp).shift, 24)
// 楽器が分からなければ、ピアノとみなす
assert.deepStrictEqual(rangesOf([{ inst: null, note: null }]), harp)
// 金ブロックの上(ベル)があると、高い音もそのまま
assert.ok(fit([{ t: 0, p: 90 }], rangesOf([{ inst: 0 }, { inst: 6 }])).notes[0].p === 90)

// ---------- 割り当て: 同じ高さがあればそのまま・なければ右クリックの少ないブロックを合わせる ----------
const blocks = [
  { key: 'a', inst: 0, note: 6 }, // F#3 + 6 = C4(60)
  { key: 'b', inst: 0, note: 0 }, // F#3
  { key: 'c', inst: 0, note: 20 }, // D5
  { key: 'd', inst: 3, note: 0 } // 打楽器(使わない)
]
assert.strictEqual(noteName(pitchOf(blocks[0])), 'C4')
const song = [60, 64, 64, 64, 67, 71].map((p, t) => ({ t, p }))
const p = plan(blocks, song)
assert.strictEqual(p.use.get(60), 'a', 'C4 は合わせなくてよい a で鳴らす')
// いちばん多い E4(64)を先に決める: b(F#3 → E4 は 10回)・c(D5 → E4 は 25-20+10 = 15回)なので b
assert.strictEqual(p.use.get(64), 'b')
assert.deepStrictEqual(p.tune.find(t => t.key === 'b'), { key: 'b', from: 0, to: 10, clicks: 10 })
assert.strictEqual(p.use.get(67), 'c')
assert.deepStrictEqual(p.missing, [71], 'ブロックが足りない B4 は、鳴らせない')
assert.ok(![...p.use.values()].includes('d'), '打楽器のブロックは使わない')
// 合わせないときは、もとからある高さだけ
const plain = plan(blocks, song, { tune: false })
assert.deepStrictEqual([...plain.use.keys()], [60])
assert.strictEqual(plain.tune.length, 0)
// 足りない高さは、オクターブ違いの同じ音で代わりに鳴らす
const sub = plan([{ key: 'a', inst: 0, note: 6 }, { key: 'b', inst: 0, note: 10 }], [{ t: 0, p: 60 }, { t: 0, p: 60 }, { t: 1, p: 72 }], { tune: false })
assert.strictEqual(sub.substitute.get(72), 60)
console.log('✅ 音ブロックに割り当てる: 範囲に入れる・同じ高さを使う・右クリックの少ない方を合わせる・打楽器を使わない・オクターブ違いで代わりに鳴らす')

// ---------- 曲を保存・さがす ----------
const saved = songs.save({ name: 'テスト曲', source: 'midi', notes: fromMidi })
assert.strictEqual(songs.find('テスト').id, saved.id)
assert.strictEqual(songs.load(saved.id).notes.length, 4)
assert.strictEqual(songs.load('../../etc/passwd'), null, 'id にファイルの場所を書いても読まない')
assert.strictEqual(songs.list()[0].count, 4)
assert.ok(songs.remove(saved.id))
assert.strictEqual(songs.list().length, 0)
console.log('✅ 曲を保存する・名前でさがす・消す(id 以外のファイルは読まない)')

// ---------- bot の演奏(features/music.js): 偽物の bot と音ブロックで、調べる → 合わせる → 叩く ----------
{
  const { EventEmitter } = require('events')
  const music = require('../src/app/features/music')
  // 音ブロック 4つ(下が土 = ピアノ)と、1つだけ金ブロックの上(ベル)。高さはばらばら
  const world = new Map([['1,0,0', { inst: 0, note: 3 }], ['-1,0,0', { inst: 0, note: 20 }], ['0,0,1', { inst: 0, note: 6 }], ['0,0,-1', { inst: 0, note: 0 }], ['0,2,0', { inst: 6, note: 0 }]])
  const client = new EventEmitter()
  const heard = []
  let tick = 0
  const sound = key => {
    const [x, y, z] = key.split(',').map(Number)
    const b = world.get(key)
    client.emit('level_sound_event', { sound_id: 'note', position: { x, y, z }, extra_data: (b.inst << 8) | b.note })
  }
  const bot = {
    spawned: true, dead: false, gamemode: 'survival', serverAuthBreaking: true, runtimeId: 1,
    isCreative: () => bot.gamemode === 'creative',
    eyePos: () => ({ x: 0.5, y: 1.62, z: 0.5 }),
    blockActions: [],
    swingArm() {},
    client: { queue() {} },
    world: {
      getBlock: (x, y, z) => ({ name: world.has(`${x},${y},${z}`) ? 'noteblock' : 'air' }),
      findBlocks: () => [...world.keys()].map(k => { const [x, y, z] = k.split(',').map(Number); return { x, y, z, name: 'noteblock' } })
    },
    survival: { skills: { faceToward: () => 1, clickBlock(pos) { const k = `${pos.x},${pos.y},${pos.z}`; const b = world.get(k); b.note = (b.note + 1) % 25; sound(k) } } }
  }
  const logs = []
  const ctx = { bot, L: (k, v) => k + ' ' + JSON.stringify(v || {}), info: m => logs.push(m) }
  const f = music(ctx)
  f.onSpawn(client)
  // (時計を 1 tick = 50ms ずつ進める)
  const realNow = Date.now
  let now = 1e12
  Date.now = () => now
  const run = (limit = 2000) => {
    for (let i = 0; i < limit; i++) {
      now += 50
      tick++
      f.gameTick()
      // サーバーの代わり: 叩かれた音ブロックが鳴る
      for (const a of bot.blockActions.splice(0)) {
        if (a.action !== 'start_break') continue
        const k = `${a.position.x},${a.position.y},${a.position.z}`
        if (bot.gamemode === 'creative') { world.delete(k); continue }
        heard.push({ tick, key: k, pitch: (world.get(k).inst === 6 ? 78 : 54) + world.get(k).note })
        sound(k)
      }
      if (!f.remote.music().job) return i
    }
    return -1
  }
  try {
    // C4 E4 G4 C5、最後に高い E6(ベルでしか出ない)
    const tune = songs.save({ name: 'ド', source: 'midi', notes: [60, 64, 67, 72, 88].map((p, i) => ({ t: i * 4, p, v: 1 })) })
    assert.strictEqual(f.remote.musicplay({ song: tune.id }).ok, true)
    assert.strictEqual(f.stillInput().forward, false, '演奏中はその場に止まる')
    assert.ok(run() > 0, '終わらない')
    const play = heard.filter(h => h.tick > heard.find(x => x.pitch === 60 && world.get(x.key))?.tick - 1).slice(-5)
    assert.deepStrictEqual(play.map(h => h.pitch), [60, 64, 67, 72, 88], '曲どおりの高さで鳴る')
    const gaps = play.slice(1).map((h, i) => h.tick - play[i].tick)
    assert.deepStrictEqual(gaps, [4, 4, 4, 4], '曲どおりの間で鳴る')
    assert.strictEqual(f.remote.music().last.code, 'done')
    assert.strictEqual(f.stillInput(), null, '終わったらいつもどおり動く')
    // 合わせない: 今ある高さ(C4 だけ)で鳴らす
    heard.length = 0
    world.get('0,0,1').note = 6
    for (const [k, b] of world) if (k !== '0,0,1') b.note = 1
    for (const k of world.keys()) sound(k) // (だれかが右クリックした = 音が届く)
    f.remote.musicplay({ song: tune.id, tune: false })
    run()
    // (C4 はそのまま、C5 はオクターブ違いの C4 で代わりに鳴らす。E4・G4 は鳴らせない)
    assert.strictEqual(heard.filter(h => h.pitch === 60).length, 2, 'C4 と、代わりの C4')
    assert.ok(!heard.some(h => h.pitch === 64 || h.pitch === 67), '合わせないときは、無い高さを作らない')
    assert.ok([...world.values()].every(b => b.note === 6 || b.note === 1), '合わせないときは、右クリックしない')
    // クリエイティブ・アドベンチャーでは弾かない(クリエイティブは叩くと壊れる)
    bot.gamemode = 'creative'
    assert.deepStrictEqual(f.remote.musicplay({ song: tune.id }), { ok: false, code: 'creative' })
    bot.gamemode = 'adventure'
    assert.deepStrictEqual(f.remote.musicplay({ song: tune.id }), { ok: false, code: 'adventure' })
    bot.gamemode = 'survival'
    // 途中で止める
    f.remote.musicplay({ song: tune.id })
    run(3)
    assert.ok(f.remote.musicstop().ok)
    assert.strictEqual(f.remote.music().job, null)
    // 手の届く所に音ブロックがない
    world.clear()
    assert.deepStrictEqual(f.remote.musicplay({ song: tune.id }), { ok: false, code: 'noBlocks' })
    console.log('✅ bot の演奏: 高さを調べる・右クリックで合わせる・曲どおりの高さと間で叩く・合わせない設定・クリエイティブ/アドベンチャーでは弾かない・止める')
    songs.remove(tune.id)
  } finally {
    Date.now = realNow
  }
}

// ---------- 管理画面の受け口(/api/music/convert に PCM と MIDI を送る) ----------
const http = require('http')
const { handleMusic } = require('../src/web/music-api')
const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const server = http.createServer((req, res) => handleMusic(req, res, new URL(req.url, 'http://x'), send)).listen(0, '127.0.0.1', async () => {
  const port = server.address().port
  const call = (method, url, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }))
    })
    req.on('error', reject)
    req.end(body)
  })
  try {
    const pcm = synth(melody)
    // (Buffer の途中から始まる PCM でも読めるように、1バイトずらした入れ物から送る)
    const odd = Buffer.alloc(pcm.byteLength + 1)
    Buffer.from(pcm.buffer).copy(odd, 1)
    const a = await call('POST', `/api/music/convert?name=${encodeURIComponent('ドミソ')}&sr=${sr}`, odd.subarray(1))
    assert.strictEqual(a.status, 200, JSON.stringify(a.body))
    assert.strictEqual(a.body.song.count, notes.length)
    assert.strictEqual(a.body.song.source, 'audio')
    const m = await call('POST', '/api/music/convert?name=midi', midiFile)
    assert.strictEqual(m.body.song.source, 'midi')
    assert.strictEqual(m.body.song.count, 4)
    const list = await call('GET', '/api/music/songs')
    assert.strictEqual(list.body.songs.length, 2)
    const one = await call('GET', `/api/music/songs/${a.body.song.id}`)
    assert.strictEqual(one.body.preview.length, notes.length)
    assert.strictEqual((await call('POST', `/api/music/convert?name=x&sr=${sr}`, Buffer.alloc(sr * 4))).status, 422, '無音は曲にしない')
    assert.strictEqual((await call('POST', '/api/music/convert?name=x', Buffer.from(pcm.buffer))).status, 400, 'sr がなければ断る')
    assert.strictEqual((await call('DELETE', `/api/music/songs/${m.body.song.id}`)).status, 200)
    assert.strictEqual((await call('GET', '/api/music/songs')).body.songs.length, 1)
    console.log('✅ 管理画面の受け口: PCM・MIDI から曲を作る・一覧・消す・無音と sr なしは断る')
  } finally {
    server.close()
  }
})
