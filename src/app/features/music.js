// ============================================================
// 音ブロックで曲を演奏する(アプリの「🎵 演奏」画面・!cmd music)
//
// 1. まわり(手の届く所)の音ブロックを探す
// 2. 高さが分からないブロックは1回ずつ叩いて調べる(鳴らすと、サーバーが楽器と高さを返す: level_sound_event の note)
// 3. 曲に要る高さを決めて(src/music/arrange.js)、足りない高さは右クリックで合わせる(1回で 1 つ上がる。24 の次は 0)
// 4. 0.05秒(1 tick)ごとに、その時刻の音のブロックを叩く(start_break → すぐ abort_break。サバイバルなら壊れずに鳴る)
//
// 1.26.63 の BDS で確かめたこと:
//   - サバイバル: 叩くと鳴る・右クリックで高さが上がる。同じ tick に何個叩いても全部鳴る
//   - クリエイティブ: 叩くと壊れる → 演奏しない
//   - アドベンチャー: 叩いても鳴らない → 演奏しない
// 曲は管理画面のサーバーが作って ROOT/songs/ に置く(src/music/songs.js)。ここは id で読むだけ
// ============================================================

const songs = require('../../music/songs')
const { fit, plan, rangesOf, pitchOf, instrumentOf, noteName, SPAN } = require('../../music/arrange')

const REACH = 5.0 // 目から音ブロックの真ん中まで(サバイバルの手の届く距離より少し短く)
const HITS_PER_TICK = 8 // 1 tick に叩く数の上限(和音)
const CLICKS_PER_TICK = 4 // 合わせるとき 1 tick に右クリックする数
const LEARN_PER_TICK = 3 // 調べるとき 1 tick に叩く数
const isNoteBlock = name => name === 'noteblock' || name === 'note_block'
const keyOf = p => `${p.x},${p.y},${p.z}`

module.exports = function music(ctx) {
  const blocks = new Map() // key → { key, pos, inst, note, hitAt, tries, failed }
  let job = null // { phase: 'learn' | 'tune' | 'play' | 'wait', song, then, ... }
  let last = null // 最後の結果 { code, at, ... }
  let lookAt = null
  let scanAt = 0
  let ticks = 0
  let listening = null

  const bot = () => ctx.bot
  const finish = (code, extra = {}) => {
    if (!['done', 'stopped'].includes(code)) ctx.info(ctx.L('musicEnd.' + code, { name: job?.song?.name || '', ...extra }))
    last = { code, at: Date.now(), song: job?.song ? { id: job.song.id, name: job.song.name } : null, ...extra }
    job = null
    lookAt = null
  }

  // 叩けない遊び方か(クリエイティブは壊れる・アドベンチャーは鳴らない)
  const blockedMode = () => {
    const b = bot()
    if (!b) return null
    if (b.isCreative?.()) return 'creative'
    const m = b.gamemode
    if (m === 'adventure' || m === 2 || m === 'spectator' || m === 6) return 'adventure'
    return null
  }

  // まわりの音ブロックを探し直す(手の届く所だけ)。無くなったものは忘れる
  function scan() {
    const b = bot()
    if (!b?.spawned) return []
    const eye = b.eyePos()
    const found = b.world.findBlocks(eye, { radius: 6, below: 6, above: 6, limit: 200, match: name => isNoteBlock(name) })
    const near = new Set()
    for (const f of found) {
      const center = { x: f.x + 0.5, y: f.y + 0.5, z: f.z + 0.5 }
      if (Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z) > REACH) continue
      const key = keyOf(f)
      near.add(key)
      if (!blocks.has(key)) blocks.set(key, { key, pos: { x: f.x, y: f.y, z: f.z }, inst: null, note: null, hitAt: 0, tries: 0, failed: false })
    }
    // (無くなったもの・手の届く所から離れたものは忘れる。離れているあいだに、だれかが高さを変えたかもしれない)
    for (const [key, blk] of blocks) {
      const name = b.world.getBlock(blk.pos.x, blk.pos.y, blk.pos.z)?.name
      if ((name && !isNoteBlock(name)) || !near.has(key)) blocks.delete(key)
      else blk.near = true
    }
    scanAt = ticks
    return [...blocks.values()].filter(x => x.near)
  }
  const nearBlocks = () => [...blocks.values()].filter(x => x.near && !x.failed)

  // 叩く(鳴らす)
  function hit(blk) {
    const b = bot()
    const pos = blk.pos
    const face = b.survival.skills.faceToward(pos)
    if (b.serverAuthBreaking === false) {
      // (古い BDS: 入力の印を見ないので、player_action で伝える)
      for (const action of ['start_break', 'abort_break']) b.client.queue('player_action', { runtime_entity_id: BigInt(b.runtimeId), action, position: pos, result_position: pos, face })
    } else {
      b.blockActions.push({ action: 'start_break', position: pos, face }, { action: 'abort_break', position: pos, face })
    }
    blk.hitAt = ticks
    lookAt = pos
  }

  // 右クリック(高さを 1 つ上げる)。届いた音で本当の高さを知るので、ここでは数えない
  function click(blk) {
    const b = bot()
    b.survival.skills.clickBlock(blk.pos, b.survival.skills.faceToward(blk.pos))
    lookAt = blk.pos
  }

  // 鳴った音を聞く(だれが鳴らしても): 楽器と高さを覚える
  function onSound(p) {
    if (p.sound_id !== 'note') return
    const pos = { x: Math.floor(p.position.x), y: Math.floor(p.position.y), z: Math.floor(p.position.z) }
    const key = keyOf(pos)
    const blk = blocks.get(key)
    if (!blk) return // (手の届かない所の音は覚えない。scan で手の届く所だけ持つ)
    const data = Number(p.extra_data) >>> 0
    blk.inst = (data >> 8) & 0xff
    blk.note = data & 0xff
    blk.heardAt = ticks
  }

  // ---------- やること ----------

  function start(song, options = {}) {
    const b = bot()
    if (!b?.spawned) return { ok: false, code: 'notSpawned' }
    const mode = blockedMode()
    if (mode) return { ok: false, code: mode }
    scan()
    if (!nearBlocks().length) return { ok: false, code: 'noBlocks' }
    for (const blk of blocks.values()) {
      blk.tries = 0
      blk.failed = false
      // (5分以上前に聞いた高さは、調べ直す)
      if (ticks - (blk.heardAt ?? -Infinity) > 20 * 300) blk.note = null
    }
    job = {
      phase: 'learn',
      song,
      then: options.prepareOnly ? 'idle' : 'play',
      speed: clamp(Number(options.speed) || 1, 0.25, 3),
      loop: !!options.loop,
      tune: options.tune !== false,
      transpose: Math.round(clamp(Number(options.transpose) || 0, -24, 24)),
      phaseAt: ticks,
      rounds: 0
    }
    ctx.info(ctx.L('musicPrepare', { name: song.name, n: nearBlocks().length }))
    return { ok: true }
  }

  // 高さが分からないブロックを叩いて調べる
  function learnStep() {
    const unknown = nearBlocks().filter(x => x.note === null || x.inst === null)
    if (!unknown.length) return arrange()
    let sent = 0
    for (const blk of unknown) {
      if (sent >= LEARN_PER_TICK) break
      if (ticks - blk.hitAt < 10) continue // (返事を待つ)
      if (++blk.tries > 3) { blk.failed = true; continue }
      hit(blk)
      sent++
    }
    if (ticks - job.phaseAt > 20 * 30) finish('learnTimeout')
  }

  // 曲の音を並べ直して、どのブロックで鳴らすか決める
  function arrange() {
    const usable = nearBlocks().filter(x => instrumentOf(x.inst).base !== null)
    if (!usable.length) return finish('noPitched')
    const fitted = fit(job.song.notes, rangesOf(usable), { transpose: job.transpose })
    const p = plan(usable, fitted.notes, { tune: job.tune })
    job.notes = fitted.notes
    job.shift = fitted.shift
    job.plan = p
    if (!p.tune.length) return begin()
    job.phase = 'tune'
    job.phaseAt = ticks
    job.pending = p.tune.map(t => ({ ...t, left: t.clicks }))
    ctx.info(ctx.L('musicTune', { n: p.tune.length, clicks: p.tune.reduce((s, t) => s + t.clicks, 0) }))
  }

  // 右クリックで高さを合わせる。全部送ったら、届いた音で合っているか確かめ、ずれていれば送り直す
  function tuneStep() {
    let sent = 0
    for (const t of job.pending) {
      while (t.left > 0 && sent < CLICKS_PER_TICK) {
        click(blocks.get(t.key))
        t.left--
        sent++
      }
      if (sent >= CLICKS_PER_TICK) return
    }
    if (sent) return
    // 全部送った: 音が返ってくるのを少し待つ
    job.waited = (job.waited || 0) + 1
    if (job.waited < 15) return
    job.waited = 0
    const wrong = job.pending.filter(t => blocks.get(t.key)?.note !== t.to)
    if (!wrong.length) return begin()
    if (++job.rounds > 3) return finish('tuneFailed', { wrong: wrong.length })
    for (const t of wrong) {
      const blk = blocks.get(t.key)
      if (!blk || blk.note === null) { t.left = 0; continue }
      t.left = (t.to - blk.note + SPAN + 1) % (SPAN + 1)
    }
  }

  function begin() {
    if (job.then === 'idle') return finish('prepared', summary())
    job.phase = 'play'
    job.phaseAt = ticks
    job.startAt = Date.now()
    job.index = 0
    job.pitchKey = new Map(job.plan.use)
    for (const [p, q] of job.plan.substitute) job.pitchKey.set(p, job.plan.use.get(q))
    const total = job.notes.length
    const playable = job.notes.filter(n => job.pitchKey.has(n.p)).length
    ctx.info(ctx.L('musicStart', { name: job.song.name, sec: Math.round(job.song.length / 20 / job.speed), playable, total }))
    // (最初の音は、この tick に鳴らす。次の tick からだと、最初の音だけ遅れる)
    playStep()
  }

  function playStep() {
    const now = ((Date.now() - job.startAt) / 50) * job.speed
    const notes = job.notes
    let hits = 0
    const used = new Set()
    while (job.index < notes.length && notes[job.index].t <= now) {
      const n = notes[job.index++]
      // (bot が止まっていて遅れた音は飛ばす。まとめて鳴らすと、ぐちゃぐちゃに聞こえる)
      if (now - n.t > 3 * job.speed) continue
      const key = job.pitchKey.get(n.p)
      if (!key || used.has(key) || hits >= HITS_PER_TICK) continue
      const blk = blocks.get(key)
      if (!blk) continue
      used.add(key)
      hit(blk)
      hits++
    }
    if (hits) bot().swingArm()
    if (job.index >= notes.length && now > (job.song.length || 0) + 10) {
      if (job.loop) { job.startAt = Date.now(); job.index = 0; return }
      ctx.info(ctx.L('musicDone', { name: job.song.name }))
      finish('done')
    }
  }

  function stop(why = 'stopped') {
    if (!job) return false
    ctx.info(ctx.L('musicStopped', { name: job.song.name }))
    finish(why)
    return true
  }

  // 1 tick ごと(bot の入力を送る直前)
  function gameTick() {
    ticks++
    const b = bot()
    if (!job) {
      if (ticks - scanAt > 40 && b?.spawned) scan()
      return
    }
    if (!b?.spawned || b.dead) return stop('left')
    const mode = blockedMode()
    if (mode) return finish(mode)
    if (ticks - scanAt > 20) scan()
    if (job.phase === 'learn') learnStep()
    else if (job.phase === 'tune') tuneStep()
    else if (job.phase === 'play') playStep()
  }

  function summary() {
    if (!job?.plan) return {}
    return {
      shift: job.shift,
      pitches: job.plan.use.size,
      missing: job.plan.missing.map(noteName),
      substituted: job.plan.substitute.size
    }
  }

  // アプリの画面に渡す様子
  function status() {
    const b = bot()
    const near = scan()
    return {
      spawned: !!b?.spawned,
      mode: blockedMode(),
      blocks: near.map(x => ({ pos: x.pos, inst: x.inst, instrument: x.inst === null ? null : instrumentOf(x.inst).name, note: x.note, name: pitchOf(x) === null ? null : noteName(pitchOf(x)), failed: x.failed })),
      job: job && {
        phase: job.phase,
        song: { id: job.song.id, name: job.song.name, length: job.song.length },
        speed: job.speed,
        loop: job.loop,
        at: job.phase === 'play' ? Math.min(job.song.length, Math.round(((Date.now() - job.startAt) / 50) * job.speed)) : 0,
        tuneLeft: job.phase === 'tune' ? job.pending.reduce((s, t) => s + t.left, 0) : 0,
        ...summary()
      },
      last
    }
  }

  function playById(req, prepareOnly) {
    const song = songs.load(req.song)
    if (!song) return { ok: false, code: 'noSong' }
    if (job) stop()
    return start(song, { ...req, prepareOnly })
  }

  return {
    commands: [{
      // !cmd music list / play 曲名 [速さ] / prepare 曲名 / stop / status
      pattern: /^!cmd\s+music(?:\s+(\S+)(?:\s+(.+))?)?$/i,
      run(m) {
        const sub = (m[1] || 'status').toLowerCase()
        if (sub === 'list') {
          const all = songs.list()
          return ctx.info(all.length ? ctx.L('musicList', { n: all.length, list: all.slice(0, 15).map(s => s.name).join(' / ') }) : ctx.L('musicNoSongs'))
        }
        if (sub === 'stop') { if (!stop()) ctx.info(ctx.L('musicIdle')); return }
        if (sub === 'play' || sub === 'prepare') {
          const args = String(m[2] || '').trim()
          const speed = /\s(\d+(?:\.\d+)?)x?$/.exec(args)
          const song = songs.find(speed ? args.slice(0, speed.index) : args)
          if (!song) return ctx.info(ctx.L('musicNoSong', { name: args }))
          if (job) stop()
          const r = start(song, { speed: speed ? Number(speed[1]) : 1, prepareOnly: sub === 'prepare' })
          if (!r.ok) ctx.info(ctx.L('musicCannot.' + r.code))
          return
        }
        const s = status()
        ctx.info(ctx.L('musicStatus', { n: s.blocks.length, job: s.job ? `${s.job.phase} ${s.job.song.name}` : '-' }))
      }
    }],
    remote: {
      music: () => status(),
      musicplay: req => playById(req, false),
      musicprepare: req => playById(req, true),
      musicstop: () => ({ ok: stop() })
    },
    onSpawn(client) {
      blocks.clear()
      if (job) finish('left')
      // (同じつながりで2回呼ばれても、聞くのは1回)
      if (client && client !== listening) {
        listening = client
        client.on('level_sound_event', onSound)
      }
    },
    gameTick,
    // 演奏・準備のあいだは、その場で止まって音ブロックの方を向く
    stillInput() {
      if (!job) return null
      const b = bot()
      let yaw = null
      let pitch = null
      if (lookAt && b?.spawned) {
        const eye = b.eyePos()
        const dx = lookAt.x + 0.5 - eye.x
        const dy = lookAt.y + 0.5 - eye.y
        const dz = lookAt.z + 0.5 - eye.z
        yaw = (-Math.atan2(dx, dz) * 180) / Math.PI
        pitch = (-Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI
      }
      return { forward: false, back: false, left: false, right: false, jump: false, sneak: false, sprint: false, mine: false, useHold: false, yaw, pitch }
    },
    stop: () => { stop() },
    clear: () => { stop() }
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
