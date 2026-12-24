'use strict'
// 🌐 playit.gg のつなぎ方の試験(ネットにはつながない。にせの playit の API と、にせのエージェントで確かめる)
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')

const KEY = 'ab'.repeat(32)
let setupSeq = [], exchangeSeq = [], rundata = null, calls = [], slowExchange = 0, slowRundata = 0
const srv = http.createServer((req, res) => {
  let b = ''
  req.on('data', d => { b += d })
  req.on('end', () => {
    calls.push({ url: req.url, auth: req.headers.authorization || null, body: b })
    let out
    if (req.url === '/claim/setup') out = { status: 'success', data: setupSeq.length > 1 ? setupSeq.shift() : setupSeq[0] }
    else if (req.url === '/claim/exchange') out = exchangeSeq.length > 1 ? exchangeSeq.shift() : exchangeSeq[0]
    else if (req.url === '/v1/agents/rundata') out = req.headers.authorization === 'Agent-Key ' + KEY ? { status: 'success', data: rundata } : { status: 'error', data: 'bad key' }
    else { res.writeHead(404); return res.end('{}') }
    const delay = req.url === '/claim/exchange' ? slowExchange : req.url === '/v1/agents/rundata' ? slowRundata : 0
    setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }, delay)
  })
})

const wait = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 30)) } throw new Error('時間切れ') }

;(async () => {
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  process.env.PLAYIT_API = 'http://127.0.0.1:' + srv.address().port
  const { Playit, desktopAsset, localPortOf, playitLink } = require('../src/web/javaserver/playit')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'playit-test-'))
  // にせのエージェント: 引数を書き出して、止められるまで動く
  const fake = path.join(base, 'fake-playitd.js')
  fs.writeFileSync(fake, "const fs=require('fs');fs.writeFileSync(process.env.FAKE_OUT, JSON.stringify(process.argv.slice(2)));if(process.argv.includes('--help')){console.log('--secret-path');process.exit(0)};console.log('\\x1b[32mINFO\\x1b[0m agent started key=' + process.env.FAKE_KEY);if(process.env.FAKE_DIE==='1')process.exit(3);setInterval(()=>{},1000);process.on('SIGTERM',()=>{if(process.env.FAKE_IGNORE!=='1')process.exit(0)})")
  const outFile = path.join(base, 'args.json')
  process.env.FAKE_OUT = outFile
  process.env.FAKE_KEY = KEY
  const logs = []
  let serverLive = true, curWorld = 'world1abc'
  const pl = new Playit({ base, log: t => logs.push(t), command: [process.execPath, fake], isServerLive: () => serverLive, runningWorld: () => serverLive ? curWorld : null })
  pl.claimStepMs = 20; pl.firstPollMs = 10; pl.pollMs = 100000; pl.watchMs = 50; pl.restartMs = 50

  // 配布物の名前
  assert.strictEqual(desktopAsset('linux', 'arm64'), 'playit-linux-aarch64')
  assert.strictEqual(desktopAsset('linux', 'x64'), 'playit-linux-amd64')
  assert.strictEqual(desktopAsset('win32', 'x64'), 'playitd-windows-x86_64-signed.exe')
  assert.strictEqual(desktopAsset('darwin', 'arm64'), null)
  assert.strictEqual(localPortOf({ agent_config: { fields: [{ name: 'local_port', value: '25565' }] } }), 25565)
  assert.strictEqual(localPortOf({ agent_config: { fields: [{ name: 'local_port', value: '99999' }] } }), null)
  assert.strictEqual(localPortOf({ local_port: true }), null)
  assert.strictEqual(localPortOf({ local_port: [25565] }), null)
  assert.strictEqual(playitLink('https://playit.gg/account'), 'https://playit.gg/account')
  assert.strictEqual(playitLink('javascript:alert(1)'), null)
  assert.strictEqual(playitLink('https://playit.gg.evil.example/'), null)
  console.log('✅ 配布物の名前・ローカルのポートの読み取り')

  // 連携の前は動かせない
  assert.strictEqual(pl.phase(), 'not_linked')
  assert.match(await pl.start(), /連携/)
  // 連携: ページを開く → 承認 → 鍵を受け取る(まだ承認していない間の NotAccepted は待つ)
  setupSeq = ['WaitingForUserVisit', 'WaitingForUser', 'UserAccepted']
  exchangeSeq = [{ status: 'fail', data: 'NotAccepted' }, { status: 'success', data: { secret_key: KEY } }]
  const { url } = pl.startClaim()
  assert.match(url, /^https:\/\/playit\.gg\/claim\/[0-9a-f]{10}$/)
  assert.strictEqual(pl.phase(), 'linking')
  assert.strictEqual(pl.status().claimUrl, url)
  await pl.claim.done
  assert.strictEqual(pl.secret(), KEY)
  assert.strictEqual(pl.phase(), 'ready')
  const st = fs.statSync(pl.secretFile)
  if (process.platform !== 'win32') assert.strictEqual(st.mode & 0o777, 0o600)
  assert.match(fs.readFileSync(pl.secretFile, 'utf8'), /^secret_key = "[0-9a-f]+"\n$/)
  const setupBody = JSON.parse(calls.find(c => c.url === '/claim/setup').body)
  assert.strictEqual(setupBody.agent_type, 'assignable')
  assert.strictEqual(setupBody.code, url.slice(-10))
  assert.ok(!JSON.stringify(pl.status()).includes(KEY), '鍵を画面に出さない')
  console.log('✅ 連携: コード → 承認待ち → 鍵を受け取る・自分だけ読めるファイル・鍵は画面に出さない')

  // 断られたとき・やめたとき・おかしな鍵
  const pl2 = new Playit({ base: fs.mkdtempSync(path.join(os.tmpdir(), 'playit-test2-')), log: t => logs.push(t), command: [process.execPath, fake] })
  pl2.claimStepMs = 20
  setupSeq = ['UserRejected']
  pl2.startClaim(); await pl2.claim.done
  assert.strictEqual(pl2.secret(), null)
  assert.ok(logs.some(l => /承認されませんでした/.test(l)))
  setupSeq = ['WaitingForUser']
  pl2.startClaim(); await pl2.cancelClaim()
  assert.ok(logs.some(l => /連携をやめました/.test(l)))
  setupSeq = ['UserAccepted']; exchangeSeq = [{ status: 'success', data: { secret_key: 'xyz; rm -rf /' } }]
  pl2.startClaim(); await pl2.claim.done
  assert.strictEqual(pl2.secret(), null)
  assert.ok(logs.some(l => /鍵の形が正しくありません/.test(l)))
  pl2.claimMs = 1; setupSeq = ['WaitingForUser']
  pl2.startClaim(); await pl2.claim.done
  assert.ok(logs.some(l => /時間切れ/.test(l)))
  pl2.claimMs = 0
  // やめたあとに届いた鍵は保存しない(交換の答えが遅いとき)
  setupSeq = ['UserAccepted']; exchangeSeq = [{ status: 'success', data: { secret_key: KEY } }]; slowExchange = 300
  pl2.startClaim(); await new Promise(r => setTimeout(r, 100)); await pl2.forget(); slowExchange = 0
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(pl2.secret(), null, 'やめたあとに鍵を保存しない')
  assert.strictEqual(pl2.phase(), 'not_linked')
  console.log('✅ 断られた・やめた・おかしな鍵・時間切れでは鍵を保存しない')

  // 動かす: 鍵はファイルで渡す(引数に鍵を入れない)・ログの色と鍵を消す
  rundata = { agent_id: 'x', tunnels: [
    { name: 'b', display_address: 'bed.example.gl.joinmc.link:1111', port_type: 'udp', tunnel_type_display: 'Minecraft Bedrock', agent_config: { fields: [] }, disabled_reason: null },
    { name: 'j', display_address: 'java.example.gl.joinmc.link', port_type: 'tcp', tunnel_type_display: 'Minecraft Java', agent_config: { fields: [{ name: 'local_port', value: '25565' }] }, disabled_reason: null }
  ], pending: [], notices: [{ priority: 'Low', message: 'hello', resolve_link: 'https://evil.example/' }], permissions: { account_status: 'guest' } }
  assert.strictEqual(await pl.start(), null)
  await wait(() => fs.existsSync(outFile))
  const args = JSON.parse(fs.readFileSync(outFile, 'utf8'))
  assert.deepStrictEqual(args.slice(0, 2), ['--secret-path', pl.secretFile])
  assert.ok(!args.includes(KEY), '鍵を引数に入れない')
  await wait(() => pl.status().address)
  const s = pl.status()
  assert.strictEqual(s.phase, 'running')
  assert.strictEqual(s.address, 'java.example.gl.joinmc.link')
  assert.strictEqual(s.account, 'guest')
  assert.strictEqual(s.notices[0].link, null, 'playit.gg 以外のリンクは出さない')
  const rd = calls.find(c => c.url === '/v1/agents/rundata')
  assert.strictEqual(rd.auth, 'Agent-Key ' + KEY)
  await wait(() => logs.some(l => /agent started/.test(l)))
  const al = logs.find(l => /agent started/.test(l))
  assert.ok(!al.includes(KEY) && al.includes('****'), 'ログの鍵を伏せる')
  assert.ok(!al.includes(String.fromCharCode(27)), 'ログの色の文字を消す')
  assert.strictEqual(pl.javaAddress([{ address: 'a:1', proto: 'tcp', kind: 'Custom', localPort: 19132 }, { address: 'b:2', proto: 'tcp', kind: 'Custom', localPort: null }]), 'b:2')
  console.log('✅ 起動: 鍵はファイルで渡す・アドレスを API から取る・Java の TCP トンネルを選ぶ・ログの鍵を伏せる')

  // 止める → 止まる。前のアドレスは覚えている
  await pl.stop()
  assert.strictEqual(pl.phase(), 'ready')
  assert.strictEqual(pl.status().address, null)
  assert.strictEqual(pl.status().lastAddress, 'java.example.gl.joinmc.link')
  console.log('✅ 止める・前のアドレスを覚えている')

  // サーバーと一緒に動かしたときは、サーバーが止まったら止める
  serverLive = true
  assert.strictEqual(await pl.start({ auto: true }), null)
  assert.ok(pl.proc)
  serverLive = false
  await wait(() => !pl.proc)
  assert.ok(logs.some(l => /ワールドが止まったので/.test(l)))
  // 一緒に公開したワールドから、別のワールドに変わったら止める
  serverLive = true; curWorld = 'world1abc'
  assert.strictEqual(await pl.start({ auto: true }), null)
  curWorld = 'world2abc'
  await wait(() => !pl.proc)
  serverLive = false; curWorld = 'world1abc'
  // 自分で始めたときは、サーバーが止まっても止めない
  assert.strictEqual(await pl.start(), null)
  await new Promise(r => setTimeout(r, 200))
  assert.ok(pl.proc, '手で始めた公開は続ける')
  await pl.stop()
  console.log('✅ サーバーと一緒の公開は、サーバーが止まると止まる(手で始めたものは続ける)')

  // 一緒に公開していて落ちたあと、動かし直しを待つ間にサーバーが止まったら、動かし直さない
  serverLive = true
  process.env.FAKE_DIE = '1'
  pl.restartMs = 300
  await pl.start({ auto: true })
  await wait(() => logs.some(l => /秒後に動かし直します/.test(l)))
  serverLive = false
  await new Promise(r => setTimeout(r, 500))
  assert.strictEqual(pl.proc, null)
  assert.strictEqual(pl.wanted, false)
  pl.restartMs = 50
  delete process.env.FAKE_DIE
  console.log('✅ 落ちて待っている間にサーバーが止まったら、動かし直さない')

  // 落ちたら動かし直す(10分に5回まで)
  process.env.FAKE_DIE = '1'
  await pl.start()
  await wait(() => logs.some(l => /何度も止まるので/.test(l)), 8000)
  assert.strictEqual(pl.proc, null)
  assert.strictEqual(pl.wanted, false)
  delete process.env.FAKE_DIE
  console.log('✅ 落ちたら動かし直す・何度も落ちたらやめる')

  // 止めたあとに届いた古いアドレスの答えは使わない
  rundata = { tunnels: [{ display_address: 'new.example', port_type: 'tcp', tunnel_type_display: 'Minecraft Java', agent_config: {} }], pending: [], notices: [], permissions: {} }
  pl.firstPollMs = 100000
  assert.strictEqual(await pl.start(), null)
  slowRundata = 300
  const late = pl.fetchAddresses()
  await new Promise(r => setTimeout(r, 50))
  await pl.stop()
  await late
  slowRundata = 0
  assert.deepStrictEqual(pl.tunnels, [])
  assert.strictEqual(pl.status().lastAddress, 'java.example.gl.joinmc.link', '止めたあとの答えで覚えたアドレスを書き換えない')
  // 壊れた答え(data が配列)は、前の様子を消さない
  assert.strictEqual(await pl.start(), null)
  rundata = []
  await pl.fetchAddresses()
  assert.match(pl.addressError || '', /取得できません/)
  await pl.stop()
  pl.firstPollMs = 10
  console.log('✅ 止めたあとに届いた答え・壊れた答えでは、様子を書き換えない')

  // SIGTERM で止まらないエージェントも、切って止める(止めている間の起動は断る)
  process.env.FAKE_IGNORE = '1'
  pl.killMs = 300
  assert.strictEqual(await pl.start(), null)
  await new Promise(r => setTimeout(r, 200))
  const stopping = pl.stop()
  assert.match(await pl.start(), /止めています/)
  await stopping
  assert.strictEqual(pl.proc, null)
  delete process.env.FAKE_IGNORE
  console.log('✅ 止まらないエージェントは切る・止めている間は起動しない')

  // ワールドごとの「一緒に公開」
  pl.setAuto('world1abc', true)
  assert.ok(pl.isAuto('world1abc'))
  assert.ok(!pl.isAuto('world2abc'))
  pl.setAuto('world1abc', false)
  assert.ok(!pl.isAuto('world1abc'))
  assert.throws(() => pl.setAuto('../x', true))
  console.log('✅ 「一緒に公開」はワールドごと')

  // 状態のファイルの一時ファイルにリンクがあっても、リンクの先に書かない
  const victim = path.join(base, 'victim.txt'); fs.writeFileSync(victim, 'keep')
  pl.saveState({ x: 1 })
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep')
  // 実行ファイルの途中にリンクがあれば動かさない
  const pl3 = new Playit({ base: fs.mkdtempSync(path.join(os.tmpdir(), 'playit-test3-')) })
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'playit-out-'))
  fs.mkdirSync(path.join(outside, 'bin')); fs.writeFileSync(path.join(outside, 'bin', 'playitd'), 'x')
  fs.mkdirSync(pl3.dir); fs.symlinkSync(path.join(outside, 'bin'), path.join(pl3.dir, 'bin'))
  assert.strictEqual(pl3.binary(), null, 'リンクの先の実行ファイルは使わない')
  fs.symlinkSync(victim, pl3.secretFile)
  assert.strictEqual(pl3.secret(), null)
  console.log('✅ リンクの先の実行ファイル・鍵は使わない')

  // 連携の解除で鍵が消える
  await pl.forget()
  assert.strictEqual(pl.secret(), null)
  assert.ok(!fs.existsSync(pl.secretFile))
  assert.strictEqual(pl.phase(), 'not_linked')
  // 壊れた鍵のファイルは読まない
  fs.writeFileSync(pl.secretFile, 'secret_key = "zz"\n')
  assert.strictEqual(pl.secret(), null)
  console.log('✅ 連携の解除で鍵を消す・壊れた鍵のファイルは使わない')

  srv.close()
  fs.rmSync(base, { recursive: true, force: true })
  console.log('✅ playit.gg: すべて OK')
  process.exit(0)
})().catch(e => { console.error('❌', e); process.exit(1) })
