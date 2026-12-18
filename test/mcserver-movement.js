// 自作サーバーの動きの見張り(BDS と同じ server-auth-with-rewind)を、本当につないで試す
//   npm run test:movement
//   1. ふつうの bot(本物の BDS で確かめた物理で動く)を動かして、まちがって戻されないか
//   2. ずるをする接続(速く動く・空中に止まる)が、正しい位置へ戻されるか
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createClient } = require('../src/core/bedrock-client')
const port = Number(process.env.MCSERVER_TEST_PORT || 19700 + Math.floor(Math.random() * 300))
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-move-'))
const BOT_SECONDS = Number(process.env.BOT_SECONDS || 60)
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--no-lan', '--no-java'], { env: { ...process.env, MCSERVER_DATA: dataDir, MCSERVER_MOVE_DEBUG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const ok = (name, cond, extra = '') => results.push((cond ? '✅ ' : '❌ ') + name + (extra ? ' (' + String(extra).slice(0, 400) + ')' : ''))
let bot = null
const finish = code => {
  try { bot?.kill() } catch (_) {}
  server.kill()
  console.log(results.join('\n'))
  console.log(code ? '\n❌ 動きの見張り: 失敗あり' : '\n✅ 動きの見張り: 全部OK')
  setTimeout(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch (_) {} process.exit(code) }, 1500)
}
const count = name => (serverLog.match(new RegExp('🛡️ ' + name + ' の動きを戻しました', 'g')) || []).length

function join(name) {
  return new Promise((resolve, reject) => {
    const c = createClient({ host: '127.0.0.1', port, username: name, version: require('../mcserver/src/registry').LATEST, transport: 'raknet', auth: 'offline' })
    c.corrections = []
    c.on('correct_player_move_prediction', p => c.corrections.push(p))
    c.on('start_game', p => { c.sg = p })
    c.on('spawn', () => resolve(c))
    c.on('error', reject)
    c.on('kick', k => reject(new Error('kick ' + JSON.stringify(k))))
    setTimeout(() => reject(new Error(name + ' が入れない')), 30000)
  })
}
let tick = 0n
const input = (c, pos, extra = {}) => c.queue('player_auth_input', {
  pitch: 0, yaw: 0, position: pos, move_vector: { x: 0, z: 0 }, head_yaw: 0, input_data: {}, input_mode: 'touch', play_mode: 'normal', interaction_model: 'touch',
  interact_rotation: { x: 0, z: 0 }, tick: tick++, delta: { x: 0, y: 0, z: 0 }, analogue_move_vector: { x: 0, z: 0 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 0 }, ...extra })

;(async () => {
  const t0 = Date.now()
  while (!/サーバーを起動しました/.test(serverLog)) { if (Date.now() - t0 > 60000) { ok('サーバーが起動する', false, serverLog.slice(-500)); return finish(1) } await sleep(200) }
  // ---- 1. ふつうの bot ----
  // (持ち主の Boss が !go で、あちこちへ歩かせる。Boss から見た bot の動いた道のりを数える)
  const boss = await join('Boss')
  let walked = 0, last = null, botId = null
  boss.on('add_player', p => { if (p.username === 'MoveBot') botId = String(p.runtime_id) })
  boss.on('move_player', p => { if (String(p.runtime_id) !== botId) return; if (last) walked += Math.hypot(p.position.x - last.x, p.position.z - last.z); last = { ...p.position } })
  const say = msg => boss.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Boss', message: msg, xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '' })
  let botLog = ''
  bot = spawn(process.execPath, ['bot.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BOT_NAME: 'MoveBot', OWNER: 'Boss', BOT_LANG_FIXED: 'ja', NETHERNET: '0', TEAM_DIR: dataDir } })
  bot.stdout.on('data', d => { botLog += d })
  bot.stderr.on('data', d => { botLog += d })
  const until = Date.now() + BOT_SECONDS * 1000
  const goals = ['!go ~16 ~ ~0', '!go ~0 ~ ~16', '!go ~-16 ~ ~-4', '!go ~6 ~ ~-14', '!come']
  let joined = false, n = 0, nextGo = 0
  while (Date.now() < until) {
    if (!joined && /MoveBot がゲームに参加/.test(serverLog)) { joined = true; nextGo = Date.now() + 4000 }
    if (joined && Date.now() > nextGo) { say(goals[n++ % goals.length]); nextGo = Date.now() + 11000 }
    for (let i = 0; i < 20; i++) { input(boss, boss.sg.player_position, { input_data: { vertical_collision: true } }); await sleep(50) }
  }
  ok('bot が入れた', joined, joined ? '' : botLog.slice(-300))
  ok('bot が歩き回った', walked > 20, '道のり ' + walked.toFixed(1) + ' マス')
  ok('ふつうに動く bot は戻されない(' + BOT_SECONDS + ' 秒)', joined && count('MoveBot') === 0, 'サーバーが戻した回数 ' + count('MoveBot') + '\n' + serverLog.split('\n').filter(l => /🛡️|\[move\] MoveBot/.test(l)).slice(-8).join('\n'))
  ok('止まっている人は戻されない', count('Boss') === 0, count('Boss') + ' 回')
  bot.kill(); bot = null
  await sleep(1500)

  // ---- 2. ずる ----
  const c = await join('Cheat')
  const spawnPos = { ...c.sg.player_position }
  // (しばらく止まって、地面に立つ)
  let pos = { ...spawnPos }
  for (let i = 0; i < 60; i++) { input(c, pos, { input_data: { vertical_collision: true } }); await sleep(50) }
  // 速く動く: 前へ 1 tick に 1 マス(ふつうは走っても 0.28)
  const before = c.corrections.length
  for (let i = 0; i < 60 && c.corrections.length === before; i++) {
    pos = { ...pos, z: pos.z + 1 }
    input(c, pos, { move_vector: { x: 0, z: 1 }, raw_move_vector: { x: 0, z: 1 }, input_data: { up: true, sprinting: true, vertical_collision: true } })
    await sleep(50)
  }
  const fix = c.corrections[before]
  ok('速く動くずるは戻される', !!fix, fix ? 'z ' + pos.z.toFixed(1) + ' → ' + fix.position.z.toFixed(1) : 'なし')
  if (fix) pos = { ...fix.position }
  // 戻された位置から、しばらく止まる
  for (let i = 0; i < 40; i++) { input(c, pos, { input_data: { vertical_collision: true } }); await sleep(50) }
  // 空中に止まる: 5 マス上に浮いたまま
  const before2 = c.corrections.length
  const hover = { ...pos, y: pos.y + 5 }
  for (let i = 0; i < 80 && c.corrections.length === before2; i++) { input(c, hover); await sleep(50) }
  const fix2 = c.corrections[before2]
  ok('空中に止まるずるは戻される', !!fix2 && fix2.position.y < hover.y - 0.5, fix2 ? 'y ' + hover.y.toFixed(1) + ' → ' + fix2.position.y.toFixed(1) : 'なし')
  c.close?.()
  finish(results.some(r => r.startsWith('❌')) ? 1 : 0)
})().catch(e => { ok('とちゅうでエラー', false, e.stack); finish(1) })
