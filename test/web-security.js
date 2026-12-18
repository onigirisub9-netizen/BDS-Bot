// 管理画面のセキュリティ(src/web/bot-name.js・server.js): 一時フォルダと一時ポートだけで動かす(実データには触れない)
//  - bot 名の検査: ../ や / や壊れた %エンコード は通さない(サーバーも落とさない)
//  - ログアウト・削除: 登録のない bot は 404、フォルダの外は消さない、登録のある bot は auth/<名前> だけ消す
//  - 未ログインの LAN の入り口: 401(中身は変わらない)。ログインすると操作できる
//  - LAN の止めて始め直し: 直後も入り口が開いている
//  - 動いている BDS の探し方: ゾンビは数えない
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { spawn } = require('child_process')
const { botNameFromSegment, insideDir } = require('../src/web/bot-name')
const { isZombie } = require('../src/web/proc')

// ---- 単体 ----
for (const ok of ['Mikan', 'a_1', 'A'.repeat(16)]) assert.strictEqual(botNameFromSegment(ok), ok)
for (const bad of ['..', '..%2F', '%2e%2e', '..%2F..%2Fx', 'a%2Fb', 'a%5Cb', 'a%00b', '%E0%A4%A', 'A'.repeat(17), '', 'a.b', 'あ', 'a%20b'])
  assert.strictEqual(botNameFromSegment(bad), null, `通してはいけない: ${bad}`)
assert.strictEqual(insideDir('/data', 'auth', 'Mikan'), path.resolve('/data/auth/Mikan'))
assert.strictEqual(insideDir('/data', 'auth', '..'), null)
assert.strictEqual(insideDir('/data', 'auth', '../../etc'), null)
assert.strictEqual(insideDir('/', 'auth', 'x'), path.resolve('/auth/x'), 'base が / でも中は中')
assert.strictEqual(insideDir('/data', '..data'), path.resolve('/data/..data'), '..で始まる名前のファイルは中')
assert.strictEqual(insideDir('/data'), null, 'base そのものは中に数えない')
assert.strictEqual(isZombie('1 (a) Z 1'), true)
assert.strictEqual(isZombie('1 (a) S 1'), false)
assert.strictEqual(isZombie('1 (x) y) Z 1'), true)
console.log('✅ bot 名の検査・フォルダの外に出ない・ゾンビの見分け')

// ---- 一時フォルダで管理画面を起動 ----
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'web-security-'))
const data = path.join(base, 'data')
fs.mkdirSync(path.join(data, 'auth', 'Mikan'), { recursive: true })
fs.writeFileSync(path.join(data, 'bots.json'), JSON.stringify([{ name: 'Mikan', mode: 'bds' }]))
fs.writeFileSync(path.join(data, 'keep.txt'), 'keep')
fs.writeFileSync(path.join(data, 'auth', 'Mikan', 'token.json'), 'tok')
fs.writeFileSync(path.join(data, 'auth', 'Mikan', 'device.json'), 'dev')
fs.mkdirSync(path.join(data, 'skins'), { recursive: true })
fs.writeFileSync(path.join(data, 'skins', 'mikan.png'), 'png')
fs.writeFileSync(path.join(data, 'skins', 'mikan.json'), JSON.stringify({ slim: true }))
const port = 20000 + Math.floor(Math.random() * 20000)
const lanPort = port + 1
// 一時の BDS: start.sh は何もしない。PATH を空にして bash を見つからなくする(起動の失敗で管理画面が落ちないか)
const fakeBds = path.join(base, 'bds')
fs.mkdirSync(fakeBds)
fs.writeFileSync(path.join(fakeBds, 'start.sh'), 'exit 0\n')
fs.writeFileSync(path.join(data, 'remote.json'), JSON.stringify({ password: 'pass-123456', token: 'a'.repeat(48) }))

const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'web', 'server.js')], {
  env: { ...process.env, BOT_DATA_DIR: data, WEB_PORT: String(port), WEB_LAN_PORT: String(lanPort), WEB_HOST: '127.0.0.1', BDS_DIR: fakeBds, PATH: '', PREFIX: path.join(base, 'no-termux') },
  stdio: ['ignore', 'pipe', 'pipe']
})
let childLog = ''
child.stdout.on('data', d => { childLog += d })
child.stderr.on('data', d => { childLog += d })
const cleanup = () => { try { child.kill() } catch (_) {} ; fs.rmSync(base, { recursive: true, force: true }) }

// 生の path を送る(URL を直さない)
function req(p, method, { headers = {}, body, port: prt = port, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers }
    if (cookie) h.cookie = cookie
    const r = http.request({ host: '127.0.0.1', port: prt, path: p, method, headers: h, timeout: 8000 }, res => {
      let text = ''
      res.on('data', c => { text += c })
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }))
    })
    r.on('error', reject)
    r.on('timeout', () => { r.destroy(new Error('timeout')) })
    if (Array.isArray(body)) {
      // いくつかに分けて送る(UTF-8 の 1 文字の途中で切って、届く塊が分かれるようにする)
      ;(async () => { for (const part of body) { r.write(part); await new Promise(z => setTimeout(z, 150)) } r.end() })()
      return
    }
    if (body) r.write(body)
    r.end()
  })
}
const UI = { 'x-bot-ui': '1', 'content-type': 'application/json' }
const wait = ms => new Promise(r => setTimeout(r, ms))
const exists = p => fs.existsSync(path.join(data, p))

;(async () => {
  for (let i = 0; i < 60; i++) { try { await req('/api/state', 'GET'); break } catch (_) { await wait(250) } }

  // ---- 不正な bot 名は 400、サーバーは落ちない ----
  let r = await req('/api/bots/%E0%A4%A', 'GET')
  assert.strictEqual(r.status, 400, `壊れた %エンコードは 400 のはず: ${r.status}`)
  r = await req('/api/bots/..%2F', 'POST', { headers: UI, body: '{}' })
  assert.strictEqual(r.status, 400)
  r = await req('/api/bots/..%2F/logout', 'POST', { headers: UI, body: '{}' })
  assert.strictEqual(r.status, 400)
  assert.ok(exists('keep.txt') && exists('auth/Mikan/token.json') && exists('bots.json'), 'パストラバーサルでファイルが消えた')
  r = await req('/api/bots/..%2F..%2Fx/logout', 'POST', { headers: UI, body: '{}' })
  assert.strictEqual(r.status, 400)
  r = await req('/api/bots/..%2F', 'DELETE', { headers: UI })
  assert.strictEqual(r.status, 400)
  assert.ok(exists('bots.json'), 'DELETE のパストラバーサルで bots.json が消えた')
  r = await req('/api/feed/..%2Fx', 'GET')
  assert.strictEqual(r.status, 400)
  r = await req('/api/bots/..%2F/chat', 'POST', { headers: UI, body: JSON.stringify({ text: 'hi' }) })
  assert.strictEqual(r.status, 400)
  r = await req('/api/bots/..%2F/skin', 'POST', { headers: UI, body: JSON.stringify({ png: '' }) })
  assert.strictEqual(r.status, 400)
  assert.ok(!fs.existsSync(path.join(data, '..', 'x.json')), 'スキンの保存が外に出た')
  r = await req('/api/state', 'GET')
  assert.strictEqual(r.status, 200, '壊れた入力のあとでサーバーが落ちた')
  console.log('✅ 不正な bot 名は 400・フォルダの外のファイルは消えない・サーバーは落ちない')

  // ---- 登録のない bot はログアウト・削除できない ----
  r = await req('/api/bots/Nobody/logout', 'POST', { headers: UI, body: '{}' })
  assert.strictEqual(r.status, 404)
  r = await req('/api/bots/Nobody', 'DELETE', { headers: UI })
  assert.strictEqual(r.status, 404)
  // 書き込みは UI からだけ(x-bot-ui なし = 403)
  r = await req('/api/bots/Mikan/logout', 'POST', { body: '{}' })
  assert.strictEqual(r.status, 403)
  assert.ok(exists('auth/Mikan/token.json'), '403 なのにログアウトされた')
  console.log('✅ 登録のない bot は 404・UI 以外からの書き込みは 403')

  // ---- DELETE は /api/bots/<名前> だけ(/stop などのサブパスつきで bot を消さない) ----
  for (const sub of ['stop', 'start', 'logout', 'chat'])  {
    r = await req(`/api/bots/Mikan/${sub}`, 'DELETE', { headers: UI })
    assert.strictEqual(r.status, 405, `DELETE /api/bots/Mikan/${sub} が ${r.status}`)
  }
  r = await req('/api/bots/Nobody/stop', 'DELETE', { headers: UI })
  assert.strictEqual(r.status, 405)
  assert.ok(JSON.parse(fs.readFileSync(path.join(data, 'bots.json'), 'utf8')).some(b => b.name === 'Mikan'), 'サブパスつき DELETE で bot が消えた')
  console.log('✅ サブパスつき DELETE は 405 で、bot は消えない')

  // ---- 大きすぎる body は 413 で、設定を書き換えない ----
  r = await req('/api/bots/Mikan/skin', 'POST', { headers: UI, body: JSON.stringify({ slim: false, pad: 'x'.repeat(500000) }) }).catch(e => ({ status: 'ERR ' + e.message }))
  const r0 = r.status
  assert.ok(r.status === 413 || String(r.status).startsWith('ERR'), `大きすぎる body が ${r.status}`)
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(data, 'skins', 'mikan.json'), 'utf8')), { slim: true }, '大きすぎる body でスキンの設定が書き換わった')
  r = await req('/api/state', 'GET')
  assert.strictEqual(r.status, 200, '大きすぎる body のあとでサーバーが落ちた')
  console.log(`✅ 大きすぎる body は 413・設定はそのまま・サーバーは落ちない(返事: ${r0})`)

  // ---- 登録のある bot のログアウト: auth/Mikan の中だけ(device.json は残す) ----
  r = await req('/api/bots/Mikan/logout', 'POST', { headers: UI, body: '{}' })
  assert.strictEqual(r.status, 200, r.text)
  assert.ok(!exists('auth/Mikan/token.json'), 'ログアウトで token.json が残った')
  assert.ok(exists('auth/Mikan/device.json') && exists('keep.txt') && exists('bots.json'), 'ログアウトで消してはいけないものが消えた')
  console.log('✅ 登録のある bot のログアウトは auth/<名前> の中だけ')

  // ---- LAN の入り口: 未ログインは中身が見えず、操作もできない ----
  await wait(300)
  const lanState = await req('/api/state', 'GET', { port: lanPort }).catch(e => ({ status: 'ERR ' + e.message }))
  assert.strictEqual(lanState.status, 401, `未ログインの LAN で /api/state が ${lanState.status}`)
  fs.writeFileSync(path.join(data, 'auth', 'Mikan', 'token.json'), 'tok')
  r = await req('/api/bots/Mikan/logout', 'POST', { port: lanPort, headers: UI, body: '{}' })
  assert.strictEqual(r.status, 401, '未ログインの LAN でログアウトできてしまった')
  assert.ok(exists('auth/Mikan/token.json'), '未ログインの操作で消えた')
  r = await req('/login', 'POST', { port: lanPort, body: 'password=wrong' })
  assert.strictEqual(r.status, 401)
  r = await req('/login', 'POST', { port: lanPort, body: 'password=pass-123456' })
  assert.strictEqual(r.status, 303)
  const cookie = /bdsbot=([0-9a-f]+)/.exec(r.headers['set-cookie'][0])[0]
  r = await req('/api/state', 'GET', { port: lanPort, cookie })
  assert.strictEqual(r.status, 200, 'ログイン後の LAN で /api/state が開けない')
  // 壊れた入力の LAN からの呼び出しも 400 で、落ちない
  r = await req('/api/bots/..%2F/logout', 'POST', { port: lanPort, headers: UI, cookie, body: '{}' })
  assert.strictEqual(r.status, 400)
  assert.ok(exists('keep.txt'))
  console.log('✅ 未ログインの LAN は 401・ログイン後だけ操作できる・LAN からの不正入力も 400')

  // ---- LAN の止めて始め直し: 直後も入り口が開いている ----
  r = await req('/api/remote', 'POST', { headers: UI, body: JSON.stringify({ password: 'pass-654321' }) })
  assert.strictEqual(r.status, 200, r.text)
  await wait(300)
  const again = await req('/login', 'POST', { port: lanPort, body: 'password=pass-654321' })
  assert.strictEqual(again.status, 303, '入り口の作り直しのあと、LAN が開いていない')
  console.log('✅ LAN の設定を変えても入り口が開き直る')

  // ---- 壊れた JSON は 400 で、設定を書き換えない(LAN のパスワードが消えない) ----
  const remoteBefore = fs.readFileSync(path.join(data, 'remote.json'), 'utf8')
  r = await req('/api/remote', 'POST', { headers: UI, body: '{"password": ' })
  assert.strictEqual(r.status, 400, `壊れた JSON が ${r.status}`)
  assert.strictEqual(fs.readFileSync(path.join(data, 'remote.json'), 'utf8'), remoteBefore, '壊れた JSON で LAN の設定が変わった')
  console.log('✅ 壊れた JSON は 400・LAN のパスワードはそのまま')

  // ---- 登録も起動もしていない bot 名には、受信箱を作らない ----
  r = await req('/api/bots/Nobody/chat', 'POST', { headers: UI, body: JSON.stringify({ text: '!cmd auto 1 say hi' }) })
  assert.strictEqual(r.status, 404, `登録のない bot への chat が ${r.status}`)
  assert.ok(!exists('nobody.inbox'), '登録のない bot の受信箱ができた')
  console.log('✅ 登録のない bot への chat は 404・受信箱は作らない')

  // ---- 💬 チャット オン/オフ: bot が読む autochat-<名前>.json に書く(止まっていても次の起動で効く) ----
  const quietFile = path.join(data, 'autochat-Mikan.json')
  const quietNow = () => { try { return JSON.parse(fs.readFileSync(quietFile, 'utf8')).on === false } catch (_) { return false } }
  const stateQuiet = async () => JSON.parse((await req('/api/state', 'GET')).text).bots.find(b => b.name === 'Mikan').quiet
  assert.strictEqual(await stateQuiet(), false)
  r = await req('/api/bots/Mikan/quiet', 'POST', { headers: UI, body: JSON.stringify({ quiet: true }) })
  assert.strictEqual(r.status, 200); assert.strictEqual(quietNow(), true, 'autochat のファイルに書いていない')
  assert.strictEqual(await stateQuiet(), true, '画面に quiet が出ない')
  r = await req('/api/bots/Mikan/quiet', 'POST', { headers: UI, body: JSON.stringify({ quiet: 'yes' }) })
  assert.strictEqual(r.status, 400); assert.strictEqual(quietNow(), true, 'おかしな値で変わった')
  r = await req('/api/bots/Mikan/quiet', 'POST', { body: JSON.stringify({ quiet: false }) })
  assert.strictEqual(r.status, 403); assert.strictEqual(quietNow(), true)
  r = await req('/api/bots/Nobody/quiet', 'POST', { headers: UI, body: JSON.stringify({ quiet: true }) })
  assert.strictEqual(r.status, 404); assert.ok(!exists('autochat-Nobody.json'))
  // ゲームで !cmd autochat off にしてあった bot も、止まったまま画面でオンに戻せば次の起動で話す
  r = await req('/api/bots/Mikan/quiet', 'POST', { headers: UI, body: JSON.stringify({ quiet: false }) })
  assert.strictEqual(r.status, 200); assert.strictEqual(quietNow(), false); assert.strictEqual(await stateQuiet(), false)
  assert.ok(!JSON.parse(fs.readFileSync(path.join(data, 'bots.json'), 'utf8')).some(b => 'quiet' in b), 'bots.json に書いた')
  assert.ok(!exists('mikan.inbox') || !fs.readFileSync(path.join(data, 'mikan.inbox'), 'utf8').includes('autochat'), '動いていない bot の受信箱に書いた')
  console.log('✅ 💬 チャット オン/オフ: autochat のファイルに書く・画面に出る・おかしな値 400・登録なし 404・UI 以外 403')

  // ---- 日本語が届く塊の境目で切れても文字化けしない ----
  const text = '!cmd echo あいうえお日本語'
  const bytes = Buffer.from(JSON.stringify({ text }))
  const cut = bytes.indexOf(Buffer.from('う')) + 1 // 「う」の 1 バイト目のあとで切る
  fs.rmSync(path.join(data, 'mikan.inbox'), { force: true })
  r = await req('/api/bots/Mikan/chat', 'POST', { headers: { ...UI, 'content-length': String(bytes.length) }, body: [bytes.subarray(0, cut), bytes.subarray(cut)] })
  assert.strictEqual(r.status, 200, r.text)
  assert.strictEqual(fs.readFileSync(path.join(data, 'mikan.inbox'), 'utf8'), text + '\n', '日本語が文字化けした')
  console.log('✅ UTF-8 の文字の途中で塊が分かれても文字化けしない')

  // ---- BDS の起動に失敗しても(bash が見つからない)管理画面は落ちない ----
  r = await req('/api/bds/start', 'POST', { headers: UI, body: '{}' })
  await wait(500)
  r = await req('/api/state', 'GET').catch(e => ({ status: 'ERR ' + e.message }))
  assert.strictEqual(r.status, 200, `BDS の起動に失敗したあと管理画面が ${r.status}`)
  console.log('✅ BDS の起動に失敗しても管理画面は落ちない')

  // ---- 事後の確認: 管理画面は最後まで生きていた ----
  assert.ok(child.exitCode === null, 'サーバーが終了していた: ' + child.exitCode)
  console.log('✅ テストの間じゅう管理画面は動いていた')
  cleanup()
  console.log('✅ 管理画面のセキュリティ: すべて OK')
})().catch(e => {
  console.error('❌', e.message)
  console.error('--- サーバーの出力(末尾) ---\n' + childLog.slice(-1500))
  cleanup()
  process.exit(1)
})
