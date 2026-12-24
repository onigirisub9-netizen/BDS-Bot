'use strict'
// ☕ Java 版サーバー(本物の Vanilla・Paper・Fabric・Quilt・Forge・NeoForge)を、アプリや PC から入れて動かす。
// しくみは PocketCube Server(MIT・しろのAIあそびば)と同じ: Termux の Java を linker64 で起動し、サーバー本体は公式の配布元から取る
const fs = require('fs')
const path = require('path')
const os = require('os')
const catalog = require('./javaserver/catalog')
const http = require('./javaserver/http')
const mods = require('./javaserver/mods')
const { JavaRunner, ANDROID } = require('./javaserver/java')
const { Profiles, Settings, Backup } = require('./javaserver/profiles')
const { Installer } = require('./javaserver/installer')
const { Manager, PORT } = require('./javaserver/manager')
const { Playit } = require('./javaserver/playit')

const BASE = process.env.JAVASERVER_DIR || path.join(require('../paths').DATA_ROOT, 'javaserver')
const USE_WORKERS = process.env.BOT_WORKERS === '1'
const UPLOAD_MAX = 200 * 1024 * 1024

let ctx = null
function get() {
  if (ctx) return ctx
  fs.mkdirSync(BASE, { recursive: true })
  const profiles = new Profiles(BASE)
  const settings = new Settings(BASE)
  const manager = new Manager({ runner: null, profiles, settings, backup: new Backup(profiles), log: () => {} })
  const log = t => manager.log(t)
  const runner = new JavaRunner(BASE, log)
  manager.runner = runner
  const installer = new Installer({ base: BASE, runner, profiles, log })
  // (🌐 playit.gg で家の外から入れるようにする。サーバーと一緒に動かしたときは、サーバーが止まったら止める)
  const playit = new Playit({ base: BASE, log, android: ANDROID, isServerLive: () => !!(manager.proc || manager.looping || manager.restartDecide), runningWorld: () => manager.proc ? manager.profileId : null })
  ctx = { profiles, settings, manager, runner, installer, playit }
  return ctx
}

function running() { return !!(ctx && (ctx.manager.proc || ctx.manager.looping || ctx.installer.busy)) }

function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).sort(([a], [b]) => (a.startsWith('wlan') ? 0 : 1) - (b.startsWith('wlan') ? 0 : 1))
  for (const [, list] of all) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address + ':' + PORT
  return null
}

function view(p) {
  const { profiles, manager } = get()
  return { ...p, description: profiles.describe(p), typeLabel: (catalog.TYPES[p.type] || {}).label, addonWord: (catalog.TYPES[p.type] || {}).addonWord, hasAddons: !!(catalog.TYPES[p.type] || {}).addonDir, eula: profiles.eulaAccepted(p), running: manager.profileId === p.id && !!manager.proc }
}

function status() {
  const { profiles, settings, manager, installer, runner } = get()
  return {
    supported: !USE_WORKERS, android: ANDROID, base: BASE, port: PORT, address: lanAddress(),
    types: Object.values(catalog.TYPES), profiles: profiles.all().map(view), settings: settings.get(),
    javas: [17, 21, 25].filter(m => runner.exactMajor(m)),
    server: manager.status(), install: installer.progress, installing: installer.busy,
    playit: get().playit.status()
  }
}

const COMMANDS = p => {
  const rule = (o, n) => catalog.compare(p.mc, '1.21.11') >= 0 ? 'minecraft:' + n : o // (1.21.11 からゲームルールの名前が変わった)
  return [
    { name: 'プレイヤー', items: [['参加している人を見る', 'list'], ['OP(管理者)にする', 'op {p}'], ['OP を外す', 'deop {p}'], ['キックする', 'kick {p}'], ['BAN する', 'ban {p}'], ['BAN を解く', 'pardon {p}'], ['ホワイトリストに追加', 'whitelist add {p}'], ['ホワイトリストから外す', 'whitelist remove {p}'], ['クリエイティブにする', 'gamemode creative {p}'], ['サバイバルにする', 'gamemode survival {p}'], ['スペクテイターにする', 'gamemode spectator {p}'], ['ほかの人の所へ移動させる(後ろに相手の名前)', 'tp {p} '], ['アイテムを渡す', 'give {p} minecraft:diamond 1'], ['経験値をあげる', 'xp add {p} 10 levels'], ['効果を消す', 'effect clear {p}']] },
    { name: '時間と天気', items: [['昼にする', 'time set day'], ['夜にする', 'time set night'], ['晴れにする', 'weather clear'], ['雨にする', 'weather rain'], ['雷雨にする', 'weather thunder']] },
    { name: 'ワールド', items: [['難易度: ピース', 'difficulty peaceful'], ['難易度: イージー', 'difficulty easy'], ['難易度: ノーマル', 'difficulty normal'], ['難易度: ハード', 'difficulty hard'], ['落ちているアイテムを全部消す(重いとき)', 'kill @e[type=item]'], ['シード値を見る', 'seed']] },
    { name: 'ゲームルール', items: [['死んでも持ち物を残す', 'gamerule ' + rule('keepInventory', 'keep_inventory') + ' true'], ['昼と夜の進みを止める', 'gamerule ' + rule('doDaylightCycle', 'advance_time') + ' false'], ['天気が変わらないようにする', 'gamerule ' + rule('doWeatherCycle', 'advance_weather') + ' false'], ['モブが湧かないようにする', 'gamerule ' + rule('doMobSpawning', 'spawn_mobs') + ' false'], ['モブにブロックを壊させない', 'gamerule ' + rule('mobGriefing', 'mob_griefing') + ' false'], ['1人寝れば朝にする', 'gamerule ' + rule('playersSleepingPercentage', 'players_sleeping_percentage') + ' 0']] },
    { name: 'サーバー', items: [['ワールドを保存する', 'save-all'], ['全員にメッセージ', 'say '], ['TPS を測る', get().manager.tpsCommand(p)], ['ホワイトリストをオンにする', 'whitelist on'], ['ホワイトリストをオフにする', 'whitelist off'], ['ホワイトリストを読み直す', 'whitelist reload']] }
  ]
}

// (true・false 以外は受け取らない。おかしい値でオンラインモードを切らない)
const bool = v => v === true || v === 'true' ? true : v === false || v === 'false' ? false : null
// (空の文字は 0 にしない)
const int = (v, lo, hi) => { const s = String(v).trim(); if (!/^-?\d+$/.test(s)) return null; const n = Number(s); return n >= lo && n <= hi ? n : null }
// 画面から変えてよい server.properties の項目
const PROPS = {
  motd: v => String(v).replace(/[\r\n]/g, ' ').slice(0, 59),
  'online-mode': v => bool(v),
  'white-list': v => bool(v),
  'enforce-whitelist': v => bool(v),
  pvp: v => bool(v),
  difficulty: v => ['peaceful', 'easy', 'normal', 'hard'].includes(v) ? v : null,
  gamemode: v => ['survival', 'creative', 'adventure', 'spectator'].includes(v) ? v : null,
  'max-players': v => int(v, 1, 200),
  'view-distance': v => int(v, 3, 32),
  'simulation-distance': v => int(v, 3, 32),
  'level-seed': v => String(v).replace(/[\r\n]/g, ' ').slice(0, 40),
  'spawn-protection': v => int(v, 0, 64)
}

// 送られてきたファイルを、メモリに全部読まずに一時ファイルへ書く(上限を超えた・途中で切れたら消して失敗)
function receiveFile(req, file, limit) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file, { flags: 'wx' })
    let size = 0, done = false
    // (失敗しても、ここではつながりを切らない。返事を送ってから切る)
    const fail = e => { if (done) return; done = true; req.unpipe(out); out.destroy(); fs.rm(file, { force: true }, () => {}); reject(e) }
    req.on('data', c => { size += c.length; if (size > limit) fail(new Error('大きすぎます(' + Math.round(limit / 1048576) + 'MB まで)')) })
    req.on('aborted', () => fail(new Error('送るのが途中で切れました')))
    req.on('close', () => { if (!req.complete) fail(new Error('送るのが途中で切れました')) })
    req.on('error', fail)
    out.on('error', fail)
    out.on('finish', () => { if (done) return; if (!req.complete) return fail(new Error('送るのが途中で切れました')); done = true; resolve(size) })
    req.pipe(out)
  })
}
let uploading = false

async function handle(req, res, url, send, readBody) {
  if (USE_WORKERS) return send(res, 400, { error: 'この端末(iPad など)では Java 版サーバーは動かせません' })
  const c = get()
  const { profiles, settings, manager, installer } = c
  const P = url.pathname.slice('/api/javaserver'.length) || '/'
  const prof = id => { const p = (typeof id === 'string' && /^[a-z0-9]{6,24}$/.test(id)) ? profiles.get(id) : null; if (!p) { send(res, 404, { error: 'その構成はありません' }); return null } return p }

  if (req.method === 'GET') {
    if (P === '/') return send(res, 200, status())
    if (P === '/playit') return send(res, 200, c.playit.status())
    if (P === '/log') { const from = Number(url.searchParams.get('from') || 0); return send(res, 200, { seq: manager.seq, lines: manager.linesSince(from) }) }
    if (P === '/versions') {
      const type = url.searchParams.get('type'), mc = url.searchParams.get('mc')
      if (!catalog.TYPES[type]) return send(res, 400, { error: '種類がおかしいです' })
      try {
        if (mc) { if (!catalog.isSupported(mc)) return send(res, 400, { error: '版がおかしいです' }); return send(res, 200, { ...(await catalog.loaderVersions(type, mc)), java: catalog.javaFor(mc) }) }
        return send(res, 200, { versions: await catalog.gameVersions(type) })
      } catch (e) { return send(res, 502, { error: http.friendly(e) }) }
    }
    if (P === '/profile') {
      const p = prof(url.searchParams.get('id')); if (!p) return
      const dir = profiles.addonDir(p)
      const list = dir ? mods.list(dir) : []
      for (const m of list) m.problem = m.enabled ? mods.fitProblem(m, p) : null
      return send(res, 200, {
        profile: view(p), props: profiles.readProps(p), backups: c.manager.backup.list(p), mods: list, modProblems: dir ? mods.problems(list, p) : [],
        reports: manager.reports(p).slice(0, 20).map(r => ({ name: path.basename(r.f), time: r.t })), commands: COMMANDS(p)
      })
    }
    if (P === '/report') {
      const p = prof(url.searchParams.get('id')); if (!p) return
      const r = manager.readReport(p, String(url.searchParams.get('name') || ''))
      return r ? send(res, 200, r) : send(res, 404, { error: '開けるレポートもログもありません' })
    }
    return send(res, 404, { error: 'not found' })
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'method' })

  if (P === '/upload') {
    const p = prof(url.searchParams.get('id')); if (!p) return
    if (!(catalog.TYPES[p.type] || {}).addonDir) return send(res, 400, { error: 'バニラには MOD を入れられません' })
    if (uploading) return send(res, 400, { error: 'ほかのファイルを入れています。終わってからもう一度' })
    uploading = true
    let err
    const tmpFile = path.join(BASE, 'cache', 'upload-' + Date.now().toString(36) + Math.random().toString(36).slice(2) + '.part')
    try {
      fs.mkdirSync(path.dirname(tmpFile), { recursive: true })
      try { await receiveFile(req, tmpFile, UPLOAD_MAX) } catch (e) {
        if (!res.headersSent && !res.destroyed) { res.setHeader('connection', 'close'); send(res, 400, { error: e.message }) }
        if (!req.complete) { if (res.writableFinished) req.destroy(); else res.once('finish', () => req.destroy()) }
        return
      }
      // (送っている間に消された構成のフォルダは作り直さない)
      if (!profiles.get(p.id)) { fs.rmSync(tmpFile, { force: true }); return send(res, 404, { error: 'その構成はありません' }) }
      err = mods.addFile(profiles.addonDir(p), url.searchParams.get('name'), tmpFile)
    } finally { uploading = false; fs.rm(tmpFile, { force: true }, () => {}) }
    if (err) return send(res, 400, { error: err })
    const dir = profiles.addonDir(p)
    const m = mods.read(path.join(dir, mods.safeName(url.searchParams.get('name'))))
    return send(res, 200, { ok: true, mod: m, problem: mods.fitProblem(m, p), restart: manager.profileId === p.id && !!manager.proc })
  }

  const body = await readBody(req, 20000)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'bad body' })

  if (P === '/create') {
    try { const p = profiles.create(body); return send(res, 200, { ok: true, profile: view(p) }) } catch (e) { return send(res, 400, { error: e.message }) }
  }
  if (P === '/settings') return send(res, 200, { ok: true, settings: settings.set(body) })
  if (P === '/playit') {
    const pl = c.playit
    const a = body.action
    try {
      if (a === 'install') {
        if (pl.proc || pl.stopping) return send(res, 400, { error: '公開を止めてから準備し直してください' })
        if (pl.claim) return send(res, 400, { error: '連携が終わってから準備し直してください' })
        pl.install().catch(() => {})
        return send(res, 200, { ok: true })
      }
      if (a === 'claim') return send(res, 200, { ok: true, ...pl.startClaim() })
      if (a === 'cancel') { await pl.cancelClaim(); return send(res, 200, { ok: true }) }
      if (a === 'start') {
        // (画面が見ていた「動いているワールド」と同じか確かめる。古い画面から、別のワールドを外に出さない)
        const now = manager.proc ? manager.profileId : null
        if ((body.world || null) !== now) return send(res, 409, { error: '動いているワールドが変わりました。画面を確かめてから、もう一度押してください' })
        const error = await pl.start()
        return send(res, error ? 400 : 200, error ? { error } : { ok: true })
      }
      if (a === 'stop') { await pl.stop(); return send(res, 200, { ok: true }) }
      if (a === 'auto') { if (!profiles.get(body.id)) return send(res, 404, { error: 'その構成はありません' }); pl.setAuto(body.id, body.on === true); return send(res, 200, { ok: true }) }
      if (a === 'forget') {
        if (body.confirm !== true) return send(res, 400, { error: '確かめのため confirm が要ります' })
        // (画面を開いたときと同じ連携か確かめる。古い画面から、新しく連携し直した鍵を消さない)
        if (body.link !== pl.linkId()) return send(res, 409, { error: '連携が変わっています。画面を確かめてから、もう一度押してください' })
        await pl.forget()
        return send(res, 200, { ok: true })
      }
    } catch (e) { return send(res, 400, { error: e.message }) }
    return send(res, 400, { error: 'action がおかしいです' })
  }
  // (どのワールドに向けた操作か id で確かめる。古い画面から、別のワールドのサーバーを止めたり、コマンドを送ったりしない)
  const forRunning = () => { if (body.id !== manager.profileId) { send(res, 409, { error: 'そのワールドは動いていません(ほかのワールドが動いています)' }); return false } return true }
  if (P === '/restart-now') { if (!forRunning()) return; manager.restartNow(); return send(res, 200, { ok: true }) }
  if (P === '/cancel-restart') { if (!forRunning()) return; manager.cancelAutoRestart(); return send(res, 200, { ok: true }) }
  if (P === '/stop') { if (!forRunning()) return; manager.stop(); return send(res, 200, { ok: true }) }
  if (P === '/restart') { if (!forRunning()) return; return send(res, 200, { ok: manager.restart() }) }
  if (P === '/cmd') {
    if (!forRunning()) return
    const line = (typeof body.line === 'string' ? body.line : '').replace(/[\r\n]/g, ' ').trim().slice(0, 500)
    if (!line) return send(res, 400, { error: 'empty' })
    return manager.sendCommand(line) ? send(res, 200, { ok: true }) : send(res, 400, { error: 'サーバーが動いていません' })
  }

  const p = prof(body.id); if (!p) return
  const live = manager.profileId === p.id && (manager.proc || manager.restartDecide || manager.looping)
  if (P === '/setup') {
    if (installer.busy) return send(res, 400, { error: 'ほかの構成を準備しています' })
    if (live) return send(res, 400, { error: '動いている間は準備し直せません' })
    if (manager.backingUp) return send(res, 400, { error: 'バックアップが終わるまで待ってください' })
    installer.setup(p).catch(() => {})
    return send(res, 200, { ok: true })
  }
  if (P === '/eula') { profiles.writeEula(p, body.accepted === true); return send(res, 200, { ok: true, eula: profiles.eulaAccepted(p) }) }
  if (P === '/start') {
    if (installer.busy === p.id) return send(res, 400, { error: '準備が終わるまで待ってください' })
    const error = manager.start(p)
    // (「サーバーと一緒に公開する」がオンなら、playit も動かす)
    if (!error && c.playit.isAuto(p.id) && c.playit.secret() && c.playit.binary()) c.playit.start({ auto: true }).then(e2 => { if (e2) manager.log('[playit] ' + e2) }, e2 => manager.log('[playit] ' + e2.message))
    return send(res, error ? 400 : 200, error ? { error } : { ok: true })
  }
  if (P === '/rename') return send(res, 200, { ok: true, profile: view(profiles.rename(p.id, body.name)) })
  if (P === '/remove') {
    if (live || installer.busy === p.id) return send(res, 400, { error: '動いている構成は消せません。止めてから消してください' })
    if (manager.backingUp || uploading) return send(res, 400, { error: 'バックアップやファイルを入れている途中です。終わってから消してください' })
    if (body.confirm !== p.name) return send(res, 400, { error: '確かめのため、ワールドの名前を入れてください' })
    profiles.remove(p.id)
    return send(res, 200, { ok: true })
  }
  if (P === '/props') {
    const changes = {}
    for (const [k, v] of Object.entries(body.props && typeof body.props === 'object' ? body.props : {})) { if (!Object.hasOwn(PROPS, k)) continue; const x = PROPS[k](v); if (x !== null && x !== undefined) changes[k] = x }
    profiles.writeProps(p, changes)
    return send(res, 200, { ok: true, props: profiles.readProps(p), restart: !!live })
  }
  if (P === '/backup') {
    try { const b = await manager.backupNow(p, 'manual'); return b ? send(res, 200, { ok: true, backup: b }) : send(res, 400, { error: 'バックアップするワールドがまだありません' }) } catch (e) { return send(res, 400, { error: e.message }) }
  }
  if (P === '/restore') {
    if (live) return send(res, 400, { error: 'サーバーを止めてから戻してください' })
    if (installer.busy === p.id || manager.backingUp) return send(res, 400, { error: 'ほかの作業が終わるまで待ってください' })
    try { manager.backup.restore(p, body.backup, settings.get().keepBackups, t => manager.log(t)); return send(res, 200, { ok: true }) } catch (e) { return send(res, 400, { error: e.message }) }
  }
  if (P === '/backup-remove') return manager.backup.remove(p, body.backup) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'そのバックアップはありません' })
  if (P === '/mod') {
    const dir = profiles.addonDir(p)
    if (!dir) return send(res, 400, { error: 'MOD はありません' })
    const ok = body.remove ? mods.remove(dir, String(body.file || '')) : mods.setEnabled(dir, String(body.file || ''), body.enabled === true)
    return ok ? send(res, 200, { ok: true, restart: !!live }) : send(res, 400, { error: 'できませんでした(同じ名前のファイルがあるか、もうありません)' })
  }
  return send(res, 404, { error: 'not found' })
}

// 管理画面ごと止めるとき: 保存して止まるのを待つ(最大 ms。止まらなければ切る)
function shutdown(ms = 30000) {
  const pw = ctx ? ctx.playit.stop().catch(() => {}) : Promise.resolve()
  return Promise.all([pw, stopServer(ms)])
}
function stopServer(ms) {
  if (ctx) ctx.manager.stop() // (自動の再起動を待っているところなら、それもやめる)
  if (!ctx || !ctx.manager.proc) return Promise.resolve()
  const proc = ctx.manager.proc
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const t = setTimeout(() => { try { proc.kill('SIGKILL') } catch (_) {} resolve() }, ms)
    proc.once('exit', () => { clearTimeout(t); resolve() })
  })
}

module.exports = { handle, status, running, get, shutdown }
