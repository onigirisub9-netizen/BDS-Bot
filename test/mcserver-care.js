// 自作サーバーの世話(バックアップ・戻す・落ちた理由・自動で起動し直す)の試験: node test/mcserver-care.js
// 一時フォルダで本物の自作サーバーを動かし、本当に落として確かめる
const fs = require('fs')
const os = require('os')
const path = require('path')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mccare-'))
process.env.BOT_DATA_DIR = TMP
process.env.MCSERVER_RESTART_MS = '1500'
process.env.MCSERVER_CARE_AFTER_MS = '1'
const { Backups, explain, decideRestart } = require('../src/web/mcserver-care')
const api = require('../src/web/mcserver-api')

let bad = 0
const check = (name, ok, more) => { console.log((ok ? '✅ ' : '❌ ') + name + (ok || more === undefined ? '' : ' → ' + more)); if (!ok) bad++ }
const post = async (p, body) => { let out; await api.handle({ method: 'POST' }, {}, new URL('http://x/api/mcserver/' + p), (_r, code, j) => { out = { code, ...j } }, async () => body); return out }
const until = async (f, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 100)) } return null }
const freePort = () => new Promise(r => { const s = require('net').createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)) }) })

;(async () => {
  // ---- 落ちた理由 ----
  check('ポートがふさがっている', /25565/.test(explain('Error: listen EADDRINUSE: address already in use 0.0.0.0:25565', 1)))
  check('メモリ不足', /メモリ/.test(explain('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', 134)))
  check('端末に止められた', /端末に止められ/.test(explain('', null, 'SIGKILL')))
  check('分からないときは null', explain('なにか', 1) === null)
  // ---- 起動し直す決まり ----
  const now = Date.now()
  check('落ちたら起動し直す', decideRestart({ enabled: true, reachedReady: true, crashes: [] }).again)
  check('切ってあればしない', !decideRestart({ enabled: false, reachedReady: true, crashes: [] }).again)
  check('起動の途中で落ちたらしない', !decideRestart({ enabled: true, reachedReady: false, crashes: [] }).again)
  check('10分に3回でやめる', !decideRestart({ enabled: true, reachedReady: true, crashes: [now, now, now] }).again)
  check('昔の分は数えない', decideRestart({ enabled: true, reachedReady: true, crashes: [1, 2, 3] }).again)
  // ---- 残す数 ----
  {
    const d = path.join(TMP, 'unit'), w = path.join(d, 'worlds', 'w')
    fs.mkdirSync(w, { recursive: true }); fs.writeFileSync(path.join(w, 'level.json'), '{}'); fs.writeFileSync(path.join(w, 'x.tmp'), 'half')
    const b = new Backups(d)
    const mine = await b.create('mcserver', 'w', w, 'manual', 2)
    for (let i = 0; i < 4; i++) await b.create('mcserver', 'w', w, 'auto', 2)
    const l = b.list('mcserver', 'w')
    check('自動は決めた数だけ残り、自分で作った物は消えない', l.filter(x => x.reason === 'auto').length === 2 && l.some(x => x.id === mine.id), JSON.stringify(l))
    check('書きかけの .tmp は入れない', mine.files === 1)
    check('1日に1回', !b.due('mcserver', 'w') && b.due('mcserver', 'w', Date.now() + 25 * 3600e3))
    check('フォルダの外を指す名前は断る', !b.find('mcserver', 'w', '../../worlds/w') && !b.remove('mcserver', 'w', '..'))
    fs.rmSync(path.join(b.dir('mcserver', 'w'), mine.id, 'world', 'level.json'))
    check('壊れたバックアップには戻さない(今のワールドは残る)', await b.restore('mcserver', 'w', w, mine.id, 2).then(() => false, () => fs.existsSync(path.join(w, 'level.json'))))
  }

  // ---- 本物のサーバー ----
  const port = await freePort()
  const r0 = await post('config', { port, java: false, lan: false, mobs: false, worldType: 'flat', viewDistance: 2 })
  check('設定を保存', r0.ok, JSON.stringify(r0))
  check('まだワールドがなければ断る', (await post('backup')).code === 400)
  await post('start')
  const s1 = await until(() => api.status().status)
  check('起動した', !!s1, api.status().log.slice(-600))
  if (!s1) throw new Error('起動しない')
  await post('cmd', { line: 'setblock 3 -50 3 diamond_block' })
  await post('cmd', { line: 'time set 6000' })
  const b1 = await post('backup')
  check('動いたままバックアップ', b1.ok && b1.backup.files >= 2, JSON.stringify(b1))
  const chunks = path.join(TMP, 'mcserver-data', 'worlds', 'world', 'chunks')
  const copy = path.join(TMP, 'mcserver-data', 'backups', 'mcserver', 'world', b1.backup?.id || 'x', 'world', 'chunks')
  check('まだ書いていなかった変更も入っている', fs.existsSync(path.join(copy, '0.0.bin.gz')))
  check('動いている間は戻せない', (await post('restore', { id: b1.backup.id })).code === 400)

  await post('config', { autoBackup: false }); await api.care()
  check('切ってあれば自動では取らない', !api.status().backups.some(b => b.reason === 'auto'))
  await post('config', { autoBackup: true }); await api.care(); await api.care()
  check('自動のバックアップは1日1回だけ', api.status().backups.filter(b => b.reason === 'auto').length === 1 && !api.status().backupError, JSON.stringify(api.status().backupError))

  // 落とす → 自動で起動し直す
  const pid = JSON.parse(fs.readFileSync(path.join(TMP, 'mcserver-data', 'status.json'))).pid
  process.kill(pid, 'SIGKILL')
  const w = await until(() => api.status().restartAt && api.status())
  check('落ちたのに気づいて理由を出す', w && /端末に止められ/.test(w.crash.reason), JSON.stringify(w?.crash))
  const s2 = await until(() => { const s = api.status(); return s.status && s.status.pid !== pid && s })
  check('自動で起動し直した', s2 && /起動し直しました/.test(s2.crash.note), JSON.stringify(s2?.crash))
  // もう一度落として、待っている間に止める
  process.kill(s2.status.pid, 'SIGKILL')
  await until(() => api.status().restartAt)
  await post('stop')
  await new Promise(r => setTimeout(r, 2500))
  check('待っている間に「止める」と、起動し直さない', !api.status().running && !api.status().restartAt)

  // 戻す
  fs.writeFileSync(path.join(chunks, '0.0.bin.gz'), 'こわれた')
  const r2 = await post('restore', { id: b1.backup.id })
  check('戻せる', r2.ok, JSON.stringify(r2))
  check('中身がバックアップと同じ', fs.readFileSync(path.join(chunks, '0.0.bin.gz')).equals(fs.readFileSync(path.join(copy, '0.0.bin.gz'))))
  check('戻す前の控えがある', api.status().backups.some(b => b.reason === 'before'))
  await post('start')
  check('戻したワールドで起動する', await until(() => api.status().status))
  await post('stop')
  check('ふつうに止めたら、落ちたことにしない', await until(() => !api.status().running) && !api.status().crash && !api.status().restartAt)
  check('消せる', (await post('backup-remove', { id: b1.backup.id })).ok && !api.status().backups.some(b => b.id === b1.backup.id))
})().catch(e => { console.error('❌', e); bad++ }).finally(async () => {
  if (api.running()) { api.stop(); await until(() => !api.running(), 20000) }
  fs.rmSync(TMP, { recursive: true, force: true })
  console.log(bad ? '\n❌ ' + bad + ' 件おかしい' : '\n✅ 自作サーバーの世話: 全部OK')
  process.exit(bad ? 1 : 0)
})
