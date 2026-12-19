// !shape(形でまとめて建てる)を、自作サーバーと本物の bot で試す
//   npm run test:shape
//   クリエイティブの bot に「!shape wall stone 4 3」と「!shape cube glass 3 3 3 hollow」を頼み、ブロックが置かれるのを見る
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createClient } = require('../src/core/bedrock-client')
const port = Number(process.env.MCSERVER_TEST_PORT || 19400 + Math.floor(Math.random() * 300))
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-shape-'))
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--no-lan', '--no-java', '--flat'], { env: { ...process.env, MCSERVER_DATA: dataDir, MCSERVER_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const ok = (name, cond, extra = '') => results.push((cond ? '✅ ' : '❌ ') + name + (extra ? ' (' + String(extra).slice(0, 400) + ')' : ''))
let bot = null
let botLog = ''
const finish = code => {
  try { bot?.kill() } catch (_) {}
  server.kill()
  console.log(results.join('\n'))
  if (code && process.env.DEBUG) console.log('--- bot ---\n' + botLog.slice(-3000))
  console.log(code ? '\n❌ !shape: 失敗あり' : '\n✅ !shape: 全部OK')
  setTimeout(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch (_) {} process.exit(code) }, 1500)
}

;(async () => {
  const t0 = Date.now()
  while (!/サーバーを起動しました/.test(serverLog)) { if (Date.now() - t0 > 60000) { ok('サーバーが起動する', false, serverLog.slice(-500)); return finish(1) } await sleep(200) }
  const boss = createClient({ host: '127.0.0.1', port, username: 'Boss', version: require('../mcserver/src/registry').LATEST, transport: 'raknet', auth: 'offline' })
  await new Promise((resolve, reject) => { boss.on('spawn', resolve); boss.on('error', reject); setTimeout(() => reject(new Error('Boss が入れない')), 30000) })
  boss.on('start_game', p => { boss.sg = p })
  const placed = new Map() // "x,y,z" → ブロックの番号
  const updates = [] // ["x,y,z", 番号] を来た順に
  boss.on('update_block', p => { if (p.layer === 0 || p.layer === undefined) { const k = p.position.x + ',' + p.position.y + ',' + p.position.z; placed.set(k, p.block_runtime_id); updates.push([k, p.block_runtime_id]) } })
  const say = msg => boss.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Boss', message: msg, xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '' })
  const chats = []
  boss.on('text', p => { if (p.source_name === 'ShapeBot' || /ShapeBot/.test(p.message || '')) chats.push(p.message) })

  bot = spawn(process.execPath, ['bot.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BOT_NAME: 'ShapeBot', OWNER: 'Boss', BOT_LANG_FIXED: 'ja', NETHERNET: '0', TEAM_DIR: dataDir } })
  bot.stdout.on('data', d => { botLog += d })
  bot.stderr.on('data', d => { botLog += d })
  const t1 = Date.now()
  while (!/ShapeBot がゲームに参加/.test(serverLog)) { if (Date.now() - t1 > 60000) { ok('bot が入れた', false, botLog.slice(-400)); return finish(1) } await sleep(200) }
  ok('bot が入れた', true)
  server.stdin.write('gamemode creative ShapeBot\n')
  await sleep(4000)

  const wait = async (sec, cond) => { const end = Date.now() + sec * 1000; while (Date.now() < end) { if (cond()) return true; await sleep(500) } return false }
  const before = placed.size
  say('!shape wall stone 4 3')
  const wallOk = await wait(90, () => /建て終わりました/.test(chats.join('\n')))
  await sleep(1500)
  ok('!shape wall stone 4 3 で 12 ブロック置いた', wallOk && placed.size - before >= 12, 'ブロックの更新 ' + (placed.size - before) + '・チャット ' + chats.slice(-3).join(' / '))
  ok('建て始めと建て終わりを言った', /を建てます/.test(chats.join('\n')) && /建て終わりました/.test(chats.join('\n')), chats.slice(-4).join(' / '))
  const b2 = placed.size
  const uCube = updates.length
  const c2 = chats.length
  // (毎回 bot を空き地へ移す。前に建てた物と重ならないように)
  server.stdin.write('tp ShapeBot ~16 ~ ~\n'); await sleep(2500)
  say('!shape cube glass 3 3 3 hollow')
  const cubeOk = await wait(120, () => /建て終わりました/.test(chats.slice(c2).join('\n')))
  await sleep(1500)
  ok('!shape cube glass 3 3 3 hollow で 26 ブロック置いた(中は空ける)', cubeOk && placed.size - b2 >= 26, 'ブロックの更新 ' + (placed.size - b2))
  ok('クリエイティブでは「材料が足りません」と言わない', !/材料が足りません/.test(chats.join('\n')), chats.filter(c => /材料/.test(c)).join(' / '))
  // !shape undo: いま建てた箱を消す(箱の 26 か所が別のブロック = 空気になる)
  const cubeKeys = [...new Set(updates.slice(uCube).map(u => u[0]))]
  // (いちばん多い番号 = ガラス)
  const freq = {}; for (const k of cubeKeys) freq[placed.get(k)] = (freq[placed.get(k)] || 0) + 1
  const glassId = Number(Object.entries(freq).sort((a, b) => b[1] - a[1])[0][0])
  const c3 = chats.length
  say('!shape undo')
  const undoOk = await wait(120, () => /消し終わりました/.test(chats.slice(c3).join('\n')))
  await sleep(1500)
  const left = cubeKeys.filter(k => placed.get(k) === glassId).length
  ok('!shape undo で箱を消した', undoOk && left === 0 && cubeKeys.length >= 26, '残ったガラス ' + left + '/' + cubeKeys.length + '・チャット ' + chats.slice(c3).join(' / '))
  // 混ぜて並べる: 石とガラスを混ぜた 3×2 の壁を2つ(12 ブロック・2 種類)
  const u4 = updates.length
  const c4 = chats.length
  server.stdin.write('tp ShapeBot ~16 ~ ~\n'); await sleep(2500)
  say('!shape wall stone,glass 3 2 x2')
  const mixOk = await wait(120, () => /建て終わりました/.test(chats.slice(c4).join('\n')))
  await sleep(1500)
  const newKeys = [...new Set(updates.slice(u4).map(u => u[0]))]
  ok('!shape wall stone,glass 3 2 x2 で 12 ブロック・2 種類', mixOk && newKeys.length >= 12 && new Set(newKeys.map(k => placed.get(k))).size >= 2, 'ブロックの更新 ' + newKeys.length + '・種類 ' + new Set(newKeys.map(k => placed.get(k))).size)
  await sleep(3000)
  const mid = updates.length
  say('!shape sphere stone 999')
  await sleep(2500)
  ok('大きすぎる形は断る', /多すぎ|形:|わからない|数は/.test(chats.join('\n')), chats.slice(-2).join(' / '))
  ok('断ったときは何も置かない', updates.length === mid, (updates.length - mid) + ' 個の更新')
  finish(results.some(r => r.startsWith('❌')) ? 1 : 0)
})().catch(e => { ok('例外なし', false, e.stack); finish(1) })
setTimeout(() => { ok('時間内に終わる', false); finish(1) }, 420000)
