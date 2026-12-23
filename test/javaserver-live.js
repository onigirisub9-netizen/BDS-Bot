'use strict'
// ☕ Java 版サーバーを本当に入れる試験(ネットにつなぐ・数分かかる)
// node test/javaserver-live.js [種類] [Minecraft の版]  例: node test/javaserver-live.js fabric 1.21.1
// 一時フォルダに管理画面を立てて、API から 作る → 準備 → (EULA の前は起動できない) を試す。
// Minecraft の EULA は、使う人が自分で読んで同意するもの。試験が代わりに同意することはしない。
// 起動から先(コマンド・バックアップ・再起動・戻す)は、EULA を読んで同意した人が
// JAVASERVER_TEST_EULA_ACCEPTED=1 を付けて動かしたときだけ試す
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')

const type = process.argv[2] || 'fabric'
const mc = process.argv[3] || '1.21.1'
const PORT = 18000 + Math.floor(Math.random() * 1000)
const GAME_PORT = 25700 + Math.floor(Math.random() * 200)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdsbot-javaserver-'))
const B = 'http://127.0.0.1:' + PORT + '/api/javaserver'
const call = async (m, u, b) => (await fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Bot-UI': '1' }, body: b && JSON.stringify(b) })).json()
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const ok = (c, msg) => { console.log((c ? '  ✓ ' : '  ✗ ') + msg); if (!c) failed++ }
async function waitFor(fn, ms, what) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(2000) } throw new Error(what + ' を待ちきれませんでした') }

const web = spawn(process.execPath, ['web.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, BOT_DATA_DIR: dir, WEB_PORT: String(PORT) }, stdio: 'ignore' })
;(async () => {
  await waitFor(() => call('GET', '/').catch(() => null), 30000, '管理画面')
  const lv = await call('GET', '/versions?type=' + type + '&mc=' + mc)
  ok(!lv.error && (type === 'vanilla' || lv.recommended), type + ' ' + mc + ' の版の一覧(おすすめ ' + lv.recommended + '・Java ' + lv.java + ')')
  const c = await call('POST', '/create', { name: type + ' の試験', type, mc, loader: lv.recommended })
  ok(c.profile && !c.profile.installed, '構成を作る')
  const id = c.profile.id
  const eula0 = await call('POST', '/start', { id })
  ok(!!eula0.error, '準備の前は起動できない(' + eula0.error + ')')
  await call('POST', '/setup', { id })
  const t0 = Date.now()
  const st = await waitFor(async () => { const s = await call('GET', '/'); return s.install && s.install.done ? s : null }, 15 * 60000, '準備')
  ok(!st.install.error, '準備(' + Math.round((Date.now() - t0) / 1000) + '秒)' + (st.install.error ? ': ' + st.install.error : ''))
  if (st.install.error) throw new Error(st.install.error)
  const pr = await call('GET', '/profile?id=' + id)
  ok(pr.profile.installed && pr.profile.launch.length > 0, '起動の引数: ' + pr.profile.launch.join(' '))
  const noEula = await call('POST', '/start', { id })
  ok(/EULA/.test(noEula.error || ''), 'EULA に同意する前は起動できない')
  if (process.env.JAVASERVER_TEST_EULA_ACCEPTED !== '1') { console.log('  - 起動から先は、EULA を読んで同意した人が JAVASERVER_TEST_EULA_ACCEPTED=1 を付けて動かしたときだけ試します'); return }
  await call('POST', '/eula', { id, accepted: true })
  // (試験ではポートを変える。ほかのサーバーとぶつからないように)
  fs.writeFileSync(path.join(dir, 'javaserver', 'profiles', id, 'server', 'server.properties'), 'server-port=' + GAME_PORT + '\nwhite-list=true\nonline-mode=true\n')
  await call('POST', '/props', { id, props: { motd: 'BDS Bot の試験', difficulty: 'peaceful' } })
  const s1 = await call('POST', '/start', { id })
  ok(s1.ok, '起動する')
  const t1 = Date.now()
  await waitFor(async () => (await call('GET', '/')).server.state === 'running', 6 * 60000, '起動')
  ok(true, '起動した(' + Math.round((Date.now() - t1) / 1000) + '秒)')
  ok(await new Promise(r => { const s = net.connect(GAME_PORT, '127.0.0.1', () => { s.destroy(); r(true) }); s.on('error', () => r(false)) }), 'ポート ' + GAME_PORT + ' でつながる')
  await call('POST', '/cmd', { line: '/list' })
  await sleep(2000)
  const log = await call('GET', '/log?from=0')
  ok(log.lines.some(l => /There are 0 of a max/.test(l.text)), 'コマンドが通る(list)')
  const props = (await call('GET', '/profile?id=' + id)).props
  ok(props.motd === 'BDS Bot の試験' && props['server-port'] === String(GAME_PORT), 'server.properties を書き換えた(ほかの行は残る)')
  const b = await call('POST', '/backup', { id })
  ok(b.ok && b.backup.size > 0, '動いている間のバックアップ(' + (b.backup ? Math.round(b.backup.size / 1024) + 'KB' : b.error) + ')')
  await call('POST', '/restart')
  await waitFor(async () => (await call('GET', '/')).server.state !== 'running', 30000, '再起動の始まり')
  await waitFor(async () => (await call('GET', '/')).server.state === 'running', 6 * 60000, '再起動')
  ok(true, '再起動のボタンで止めてまた起動した')
  await call('POST', '/stop')
  await waitFor(async () => (await call('GET', '/')).server.state === 'idle', 120000, '止まる')
  const s2 = await call('GET', '/')
  ok(!s2.server.autoRestartAt && !s2.server.lastDown, '止めたあとは起動し直さない')
  const r = await call('POST', '/restore', { id, backup: b.backup.id })
  ok(r.ok, '止めてからバックアップに戻す')
  const bl = (await call('GET', '/profile?id=' + id)).backups
  ok(bl.some(x => x.reason === 'before'), '戻す前のバックアップを取った')
})().catch(e => { console.log('  ✗ ' + e.message); failed++ }).finally(() => {
  web.kill('SIGTERM')
  web.on('exit', () => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
    console.log(failed ? '❌ ' + failed + ' 個だめでした' : '✅ ' + type + ' ' + mc + ' 通りました')
    process.exit(failed ? 1 : 0)
  })
})
