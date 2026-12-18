
// 自作サーバー(mcserver/)に、本当につないで試す(2人で入って、見え方・動き・チャット・コマンド・ブロック・持ち物・死んで起き上がる)
//   npm run test:mcserver   (一時フォルダにサーバーを起動して、終わったら止める)
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createClient } = require('../src/core/bedrock-client')
const port = Number(process.env.MCSERVER_TEST_PORT || 19170 + Math.floor(Math.random() * 500))
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-live-'))
// LIVE_SERVER=nukkit: 自作 Nukkit(Java)を試す。LIVE_SERVER=pmmp: 自作 PMMP(PHP)を試す。なければ自作サーバー(JavaScript)
const kind = process.env.LIVE_SERVER || 'mcserver'
let server
if (kind === 'nukkit') {
  fs.writeFileSync(path.join(dataDir, 'server.properties'), 'server-port=' + port + '\nview-distance=6\n')
  fs.writeFileSync(path.join(dataDir, 'ops.txt'), 'TestA\n')
  server = spawn('java', ['-jar', path.join(__dirname, '..', 'servers', 'nukkit', 'build', 'bds-nukkit.jar'), dataDir], { stdio: ['ignore', 'pipe', 'pipe'] })
} else if (kind === 'nukkit-mot') {
  fs.writeFileSync(path.join(dataDir, 'server.properties'), 'server-port=' + port + '\nview-distance=6\n')
  fs.writeFileSync(path.join(dataDir, 'ops.txt'), 'TestA\n')
  server = spawn('java', ['-jar', path.join(__dirname, '..', 'servers', 'nukkit', 'build', 'bds-nukkit-mot.jar'), dataDir], { stdio: ['ignore', 'pipe', 'pipe'] })
} else if (kind === 'pmmp') {
  fs.writeFileSync(path.join(dataDir, 'server.properties'), 'server-port=' + port + '\nview-distance=6\n')
  fs.writeFileSync(path.join(dataDir, 'ops.txt'), 'TestA\n')
  server = spawn('php', [path.join(__dirname, '..', 'servers', 'pmmp', 'start.php'), dataDir], { stdio: ['ignore', 'pipe', 'pipe'] })
} else {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--no-lan', '--no-java', '--op', 'TestA', '--offline-ops'], { env: { ...process.env, MCSERVER_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] })
}
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const ready = new Promise((resolve, reject) => {
  const t = setInterval(() => { if (/サーバーを起動しました/.test(serverLog)) { clearInterval(t); resolve() } }, 100)
  server.on('exit', code => reject(new Error('サーバーが起動しませんでした(' + code + ')\n' + serverLog)))
  setTimeout(() => reject(new Error('サーバーが 60 秒たっても起動しません\n' + serverLog)), 60000)
})
const finish = code => {
  server.kill()
  setTimeout(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch (_) {} process.exit(code) }, 1500)
}
const results = []
const ok = (name, cond, extra = '') => { results.push((cond ? '✅ ' : '❌ ') + name + (cond || !extra ? '' : ' ' + String(extra).slice(0, 300))) }
// (LIVE_VERSION_A / LIVE_VERSION_B: それぞれの版。いくつもの版に対応するサーバーを試すとき)
const versionOf = name => (name === 'TestB' ? process.env.LIVE_VERSION_B : process.env.LIVE_VERSION_A) || require('../mcserver/src/registry').LATEST
function join(name) {
  return new Promise((resolve, reject) => {
    const c = createClient({ host: '127.0.0.1', port, username: name, version: versionOf(name), transport: 'raknet', auth: 'offline' })
    c.texts = []; c.players = new Map(); c.blocks = []; c.items = []; c.moves = 0; c.slots = []
    c.on('text', p => c.texts.push(p.message))
    c.on('add_player', p => c.players.set(p.username, p))
    c.on('move_player', p => { c.moves++; c.lastMove = p })
    c.on('update_block', p => c.blocks.push(p))
    c.on('add_item_entity', p => { c.items.push(p); (c.itemPos = c.itemPos || new Map()).set(String(p.runtime_entity_id), { ...p.position }) })
    c.on('move_entity_delta', p => { const k = String(p.runtime_entity_id); const q = c.itemPos?.get(k); if (q) { if (p.x !== undefined) q.x = p.x; if (p.y !== undefined) q.y = p.y; if (p.z !== undefined) q.z = p.z } })
    c.on('inventory_slot', p => c.slots.push(p))
    c.on('start_game', p => { c.sg = p })
    c.got = new Set()
    for (const n of ['item_registry', 'creative_content', 'crafting_data', 'set_entity_data', 'update_abilities', 'biome_definition_list', 'available_entity_identifiers']) c.on(n, () => c.got.add(n))
    c.on('level_chunk', p => { c.chunks = (c.chunks || 0) + 1 })
    c.on('item_stack_response', p => { c.stackResponses = (c.stackResponses || []).concat(p.responses) })
    c.on('container_open', p => { c.opened = p })
    c.on('respawn', p => { c.respawns = (c.respawns || []).concat(p) })
    c.on('update_attributes', p => { const h = p.attributes.find(a => a.name === 'minecraft:health'); if (h) c.health = h.current })
    c.on('take_item_entity', p => { c.taken = (c.taken || 0) + 1 })
    c.on('spawn', () => resolve(c))
    c.on('error', reject)
    c.on('kick', k => reject(new Error('kick ' + JSON.stringify(k))))
    setTimeout(() => reject(new Error(name + ' が入れない')), 30000)
  })
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const input = (c, pos, extra = {}) => c.queue('player_auth_input', {
  pitch: 0, yaw: 0, position: pos, move_vector: { x: 0, z: 0 }, head_yaw: 0, input_data: { block_action: !!extra.block_action }, // (古い版は、この印がないと壊す操作を入れない) input_mode: 'touch', play_mode: 'normal', interaction_model: 'touch',
  interact_rotation: { x: 0, z: 0 }, tick: 0n, delta: { x: 0, y: 0, z: 0 }, analogue_move_vector: { x: 0, z: 0 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 0 }, ...extra })
const say = (c, msg) => c.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: c.username, message: msg, xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '' })
;(async () => {
  await ready
  const a = await join('TestA')
  ok('A が入れた', true, 'chunks=' + a.chunks + ' gamemode=' + a.sg.player_gamemode)
  await sleep(500)
  // (入るときの表が全部届くこと。1つでも欠けると、本物の Minecraft はインベントリで落ちる・重力や泡がおかしくなる)
  const need = ['item_registry', 'creative_content', 'crafting_data', 'set_entity_data', 'update_abilities', 'biome_definition_list', 'available_entity_identifiers']
  ok('入るときの表が全部届く', need.every(n => a.got.has(n)), 'なし: ' + need.filter(n => !a.got.has(n)).join(','))
  const b = await join('TestB')
  await sleep(1500)
  ok('A から B が見える', a.players.has('TestB'))
  ok('B から A が見える', b.players.has('TestA'))
  const sp = a.sg.player_position
  // 動き
  const before = b.moves
  for (let i = 0; i < 5; i++) { input(a, { x: sp.x + i * 0.2, y: sp.y, z: sp.z }); await sleep(60) }
  await sleep(500)
  ok('A の動きが B に届く', b.moves > before, (b.moves - before) + ' 回')
  // チャット
  say(a, 'こんにちは')
  await sleep(500)
  ok('チャットが B に届く', b.texts.some(t => t === 'こんにちは'))
  // コマンド(A は OP)
  say(a, '/gamemode creative')
  await sleep(500)
  ok('/gamemode が効く', a.texts.some(t => /creative/.test(t)), a.texts.slice(-1)[0])
  say(b, '/gamemode creative')
  await sleep(500)
  ok('OP でない B は /gamemode を使えない', b.texts.some(t => /OP だけ/.test(t)))
  say(a, '/give TestB diamond 5')
  await sleep(600)
  ok('/give で B にダイヤ', b.slots.some(s => s.item.network_id > 0 && s.item.count === 5), JSON.stringify(b.slots.map(s => s.item.network_id + 'x' + s.item.count)))
  // 置く: 石を持って、足元の下のブロックの上面をクリック
  say(a, '/give TestA stone 10')
  await sleep(500)
  const top = Math.floor(sp.y) + 30
  const at = { x: Math.floor(sp.x) + 2, y: 0, z: Math.floor(sp.z) }
  const place = (pos, from) => a.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: {
    action_type: 'click_block', trigger_type: 'player_input', block_position: pos, face: 1, hotbar_slot: 0, hand: 'main_hand',
    held_item: { network_id: 0 }, player_pos: from, click_pos: { x: 0.5, y: 1, z: 0.5 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } } })
  say(a, '/setblock ' + at.x + ' ' + (top - 1) + ' ' + at.z + ' dirt')
  await sleep(400)
  const nb2 = b.blocks.length
  place({ x: at.x, y: top - 1, z: at.z }, sp)
  await sleep(600)
  ok('遠くには置けない', !b.blocks.slice(nb2).some(u => u.position.y === top), JSON.stringify(b.blocks.slice(nb2).map(u => u.position.y)))
  say(a, '/tp ' + at.x + ' ' + top + ' ' + (at.z + 2))
  await sleep(400)
  const here = { x: at.x + 0.5, y: top + 1.62, z: at.z + 2.5 }
  input(a, here)
  place({ x: at.x, y: top - 1, z: at.z }, here)
  await sleep(600)
  ok('置いた石が B に届く', b.blocks.slice(nb2).some(u => u.position.y === top && u.block_runtime_id === -2144268767), JSON.stringify(b.blocks.slice(nb2).map(u => [u.position.y, u.block_runtime_id])))
  const nb = b.blocks.length
  input(a, here, { block_action: [{ action: 'start_break', position: { x: at.x, y: top, z: at.z }, face: 1 }] })
  await sleep(500)
  ok('壊した(クリエイティブ)のが B に届く', b.blocks.slice(nb).some(u => u.position.y === top && u.block_runtime_id !== -2144268767), JSON.stringify(b.blocks.slice(nb).map(u => [u.position.y, u.block_runtime_id])))
  // クリエイティブの一覧から取る(A はクリエイティブ)
  a.queue('item_stack_request', { requests: [{ request_id: -5, actions: [
    { type_id: 'craft_creative', legacy_type_id: 14, item_id: 1, times_crafted: 1 },
    { type_id: 'take', legacy_type_id: 0, count: 1, source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: -5 }, destination: { slot_type: { container_id: 'hotbar' }, slot: 8, stack_id: 0 } }
  ], custom_names: [], cause: 'chat_public' }] })
  await sleep(500)
  ok('クリエイティブの一覧から取れる', a.stackResponses?.some(r => r.request_id === -5 && r.status === 'ok'), JSON.stringify(a.stackResponses))
  // チェストを置いて開く
  say(a, '/give TestA chest 1')
  await sleep(400)
  const chestSlot = a.slots.filter(s => s.item.network_id > 0).at(-1)?.slot ?? 1
  const cpos = { x: at.x + 2, y: top - 1, z: at.z }
  say(a, '/setblock ' + cpos.x + ' ' + cpos.y + ' ' + cpos.z + ' stone')
  await sleep(300)
  const use = (pos, face, slot) => a.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: {
    action_type: 'click_block', trigger_type: 'player_input', block_position: pos, face, hotbar_slot: slot, hand: 'main_hand',
    held_item: { network_id: 0 }, player_pos: here, click_pos: { x: 0.5, y: 1, z: 0.5 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } } })
  use(cpos, 1, chestSlot)
  await sleep(500)
  use({ x: cpos.x, y: cpos.y + 1, z: cpos.z }, 1, 0)
  await sleep(500)
  ok('チェストを置いて開ける', a.opened?.window_type === 'container', String(a.opened?.window_type))
  // サバイバルで壊すと物が落ちて、近くにいれば拾う
  say(a, '/gamemode survival TestB')
  say(a, '/tp TestB ' + (at.x + 0.5) + ' ' + top + ' ' + (at.z - 1.5))
  say(a, '/setblock ' + at.x + ' ' + (top - 2) + ' ' + (at.z - 3) + ' stone')
  say(a, '/setblock ' + at.x + ' ' + (top - 1) + ' ' + (at.z - 3) + ' dirt')
  await sleep(600)
  const bHere = { x: at.x + 0.5, y: top + 1.62, z: at.z - 1.5 }
  input(b, bHere)
  const takenBefore = b.taken || 0
  input(b, bHere, { block_action: [{ action: 'start_break', position: { x: at.x, y: top - 1, z: at.z - 3 }, face: 1 }] })
  await sleep(200)
  input(b, bHere, { block_action: [{ action: 'predict_break', position: { x: at.x, y: top - 1, z: at.z - 3 }, face: 1 }] })
  await sleep(1500)
  for (let i = 0; i < 10; i++) { input(b, { x: at.x + 0.5, y: top - 1 + 1.62 + 0.1, z: at.z - 2.5 }); await sleep(100) }
  await sleep(800)
  // (アイテムはサーバーで動く(本物と同じく少し飛ぶ・崖なら落ちる)。拾えていなければ、落ちた所まで行く)
  if (!((b.taken || 0) > takenBefore || b.slots.some(s => s.item.network_id === 3)) && b.itemPos?.size) {
    const last = [...b.itemPos.values()].pop()
    for (let i = 0; i < 10; i++) { input(b, { x: last.x, y: last.y + 1.62, z: last.z }); await sleep(100) }
    await sleep(800)
  }
  ok('サバイバルで壊した物を拾える', (b.taken || 0) > takenBefore || b.slots.some(s => s.item.network_id === 3), 'taken=' + b.taken + ' slots=' + JSON.stringify(b.slots.map(s => s.item.network_id + 'x' + s.item.count)))
  // 倒されて起き上がる
  say(a, '/kill TestB')
  await sleep(600)
  ok('倒されると体力 0 と起き上がる場所が届く', b.health === 0 && b.respawns?.some(r => r.state === 1), 'health=' + b.health)
  b.queue('respawn', { position: { x: 0, y: 0, z: 0 }, state: 2, runtime_entity_id: 0n })
  await sleep(600)
  ok('起き上がると体力が戻る', b.health === 20, 'health=' + b.health)
  // 抜ける
  const leaveSeen = new Promise(r => b.on('remove_entity', r))
  a.disconnect()
  ok('A が抜けたら B から消える', await Promise.race([leaveSeen.then(() => true), sleep(6000).then(() => false)]))
  console.log(results.join('\n'))
  b.disconnect()
  const bad = results.filter(r => r.startsWith('❌')).length
  console.log(bad ? '\n❌ ' + bad + ' 件おかしい' : '\n✅ ' + kind + '(つないで試す): 全部OK')
  if (bad) console.log(serverLog.slice(-3000))
  finish(bad ? 1 : 0)
})().catch(e => { console.log(results.join('\n')); console.log('❌', e.stack || e); console.log(serverLog.slice(-2000)); finish(1) })
