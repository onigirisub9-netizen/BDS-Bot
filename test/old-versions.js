// 古い版(1.16.201〜1.16.220)でも、bot が送る通信がその版の形で書けて、受け取った物が今の形に読みかえられるか調べる
// (サーバーは要らない。その版の本物の書き方(bedrock-protocol)で書いて読み戻す)
//   node test/old-versions.js
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { packetFixes } = require('../src/core/bedrock-client')
const { supported } = require('../src/core/version')

let bad = 0
const check = (label, ok, detail = '') => {
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : detail)
}

// (1.17.0 は比べる基準。見本の形は 1.17〜1.21 ごろのもので、最新版は形が大きく違うので test/packets.js などで調べる)
const VERSIONS = ['1.16.201', '1.16.210', '1.16.220', '1.17.0']
// (OLDEST_VERSION で下限を変えて走らせたときは調べない)
if (!process.env.OLDEST_VERSION) check('一番古い対応版は 1.16.201', supported()[0] === '1.16.201', supported()[0])
const pos = { x: 10, y: 64, z: -5 }
const vec = { x: 10.5, y: 65.62, z: -4.5 }
const sword = { network_id: 307, count: 1, metadata: 0, has_stack_id: 1, stack_id: 5, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
const dirt = { network_id: 3, count: 32, metadata: 2, has_stack_id: 1, stack_id: 7, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
const empty = { network_id: 0 }
const slot = (container_id, s, stack_id) => ({ slot_type: { container_id }, slot: s, stack_id })

// bot が送る形(bot.js・skills.js・inventory.js と同じ)
const SENT = {
  player_auth_input: { pitch: 0, yaw: 90, position: vec, move_vector: { x: 0, z: 1 }, head_yaw: 90, input_data: ['up', 'sprinting', 'start_sprinting', 'block_action', 'vertical_collision'], input_mode: 'game_pad', play_mode: 'normal', interaction_model: 'classic', interact_rotation: { x: 0, z: 90 }, tick: 100n, delta: { x: 0, y: -0.08, z: 0.1 }, block_action: [{ action: 'start_break', position: pos, face: 1 }], analogue_move_vector: { x: 0, z: 1 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 1 } },
  player_action: { runtime_entity_id: 12n, action: 'start_break', position: pos, result_position: pos, face: 1 },
  respawn: { position: vec, state: 2, runtime_entity_id: 12n },
  interact: { action_id: 'mouse_over_entity', target_entity_id: 40n, has_position: true, position: vec },
  animate: { action_id: 'swing_arm', runtime_entity_id: 12n, data: 0, has_swing_source: false },
  mob_equipment: { runtime_entity_id: 12n, item: sword, slot: 0, selected_slot: 0, window_id: 'inventory' },
  network_stack_latency: { timestamp: 123000000n, needs_response: false },
  container_close: { window_id: 'inventory', window_type: 'inventory', server: false },
  text: { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Bot', message: 'hi', xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '', chat: 'chat', whisper: 'whisper', announcement: 'announcement' },
  command_request: { command: '/help', origin: { type: 'player', uuid: '00000000-0000-0000-0000-000000000001', request_id: '', player_entity_id: 0n }, internal: false, version: 'latest' },
  request_chunk_radius: { chunk_radius: 6, max_radius: 6 },
  'inventory_transaction(壊す)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'break_block', trigger_type: 'player_input', block_position: pos, face: 1, hotbar_slot: 0, hand: 'main_hand', held_item: sword, player_pos: vec, click_pos: { x: 0, y: 0, z: 0 }, block_runtime_id: 1234, client_prediction: 'success', client_cooldown_state: 'off' } } }],
  'inventory_transaction(置く)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_block', trigger_type: 'player_input', block_position: pos, face: 1, hotbar_slot: 1, hand: 'main_hand', held_item: dirt, player_pos: vec, click_pos: { x: 0.5, y: 1, z: 0.5 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } } }],
  'inventory_transaction(殴る)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use_on_entity', actions: [], transaction_data: { entity_runtime_id: 40n, action_type: 'attack', hotbar_slot: 0, held_item: sword, player_pos: vec, click_pos: { x: 0, y: 0, z: 0 } } } }],
  'inventory_transaction(食べ終わり)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_release', actions: [], transaction_data: { action_type: 'consume', hotbar_slot: 2, held_item: empty, head_pos: vec } } }],
  'item_stack_request(動かす・作る)': ['item_stack_request', { requests: [{ request_id: -3, actions: [
    { type_id: 'take', count: 32, source: slot('hotbar', 1, 7), destination: slot('cursor', 0, 0) },
    { type_id: 'place', count: 32, source: slot('cursor', 0, 7), destination: slot('inventory', 12, 0) },
    { type_id: 'craft_recipe', recipe_network_id: 25, times_crafted: 1 },
    { type_id: 'results_deprecated', legacy_type_id: 19, result_items: [dirt], times_crafted: 1 }
  ], custom_names: [], cause: 'chat_public' }] }]
}

for (const version of VERSIONS) {
  const ser = createSerializer(version)
  const des = createDeserializer(version)
  const types = require('minecraft-data')('bedrock_' + version).protocol.types
  const { prepare, receive } = packetFixes(types)
  const roundTrip = (name, params) => des.parsePacketBuffer(ser.createPacketBuffer({ name, params })).data.params

  // ---- 送る ----
  for (const [label, value] of Object.entries(SENT)) {
    const [name, params] = Array.isArray(value) ? value : [label, value]
    if (!types['packet_' + name]) continue
    let back = null
    try { back = roundTrip(name, prepare(name, params)) } catch (e) { check(`${version} 送る ${label}`, false, String(e.message).slice(0, 300)); continue }
    // 書いた中身が読み戻せる(アイテムの数・種類・位置)
    receive(name, back)
    let ok = true
    if (name === 'mob_equipment') ok = back.item.network_id === 307 && back.item.count === 1
    if (name === 'respawn') ok = back.position?.x === vec.x
    if (label.includes('置く')) ok = back.transaction.transaction_data.held_item.count === 32 && back.transaction.transaction_data.held_item.metadata === 2
    if (label.includes('殴る')) ok = String(back.transaction.transaction_data.entity_runtime_id) === '40'
    if (label.includes('動かす')) ok = back.requests[0].actions[0].count === 32
    check(`${version} 送る ${label}`, ok, JSON.stringify(back, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 300))
  }
  // 古い版では、印の無い入力から block_action を落とす
  const flags = types.InputFlag?.[1]?.flags || {}
  if (!(Array.isArray(flags) ? flags.includes('block_action') : 'block_action' in flags)) {
    const p = prepare('player_auth_input', SENT.player_auth_input)
    check(`${version} その版に無い入力の印を落とす`, !p.input_data.includes('block_action') && p.input_data.includes('up'))
  }

  // ---- 受け取る(その版の形で書いたものを読んで、今の形にする) ----
  if (!JSON.stringify(types.Item || '').includes('auxiliary_value')) continue
  const v201 = !!types.ItemStackRequests
  const legacy = (id, count, meta = 0) => (id ? { network_id: id, auxiliary_value: (meta << 8) | count, has_nbt: 'false', can_place_on: [], can_destroy: [] } : { network_id: 0 })
  const stack = (id, count, meta, sid) => (v201 ? { runtime_id: sid, item: legacy(id, count, meta) } : { stack_id: sid, item: legacy(id, count, meta) })
  const content = roundTrip('inventory_content', { [v201 ? 'inventory_id' : 'window_id']: 'inventory', input: [stack(307, 1, 0, 5), stack(3, 32, 2, 7), stack(0, 0, 0, 0)] })
  receive('inventory_content', content)
  check(`${version} 受け取る 持ち物の一覧`, content.window_id === 'inventory' && content.input[0].network_id === 307 && content.input[0].count === 1 &&
    content.input[1].count === 32 && content.input[1].metadata === 2 && content.input[1].stack_id === 7 && content.input[2].network_id === 0,
  JSON.stringify(content).slice(0, 300))
  const one = roundTrip('inventory_slot', { window_id: 'inventory', slot: 3, item: stack(3, 5, 0, 9) })
  receive('inventory_slot', one)
  check(`${version} 受け取る 持ち物1つ`, one.item.network_id === 3 && one.item.count === 5 && one.item.stack_id === 9, JSON.stringify(one))
  const eq = roundTrip('mob_equipment', { runtime_entity_id: 40, item: legacy(307, 1), slot: 0, selected_slot: 0, [v201 ? 'windows_id' : 'window_id']: 'inventory' })
  receive('mob_equipment', eq)
  check(`${version} 受け取る 相手の持ち物`, eq.item.network_id === 307 && eq.item.count === 1 && eq.window_id === 'inventory', JSON.stringify(eq, (k, v) => (typeof v === 'bigint' ? String(v) : v)))
  const rs = roundTrip('respawn', { x: 1, y: 70, z: 2, state: 1, runtime_entity_id: 12 })
  receive('respawn', rs)
  check(`${version} 受け取る 復活の位置`, rs.position?.y === 70, JSON.stringify(rs, (k, v) => (typeof v === 'bigint' ? String(v) : v)))
  // 拾った物の知らせ(normal の持ち物の操作)
  const tx = v201
    ? { legacy_request_id: 0, transaction_type: 'normal', network_ids: false, inventory_actions: [{ source_type: 'container', inventory_id: 0, slot: 4, old_item: legacy(0), new_item: legacy(3, 10) }] }
    : { legacy: { legacy_request_id: 0 }, transaction_type: 'normal', actions: { network_ids: false, actions: [{ source_type: 'container', inventory_id: 0, slot: 4, old_item: legacy(0), new_item: legacy(3, 10) }] } }
  const got = roundTrip('inventory_transaction', { transaction: tx })
  receive('inventory_transaction', got)
  const a = got.transaction.actions?.[0]
  check(`${version} 受け取る 拾った物`, a?.inventory_id === 'inventory' && a.new_item.count === 10 && a.slot === 4, JSON.stringify(got, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 300))
  // 持ち物の操作の返事
  const resp = v201
    ? { responses: [{ result: 0, request_id: 3, containers: [{ container_id: 27, slots: [{ slot: 1, hotbar_slot: 1, count: 31, item_stack_id: 8, custom_name: '' }] }] }] }
    : { responses: [{ status: 'ok', request_id: 3, containers: [{ slot_type: 'hotbar', slots: [{ slot: 1, hotbar_slot: 1, count: 31, item_stack_id: 8, custom_name: '', durability_correction: 0 }] }] }] }
  const r = roundTrip('item_stack_response', resp)
  receive('item_stack_response', r)
  check(`${version} 受け取る 持ち物の操作の返事`, r.responses[0].status === 'ok' && r.responses[0].containers[0].slot_type?.container_id === 'hotbar', JSON.stringify(r))
  // 壊すのをサーバーが決める仕組みが無い版は、昔のやり方で壊す
  const sg = {}
  receive('start_game', sg)
  const hasField = JSON.stringify(types.packet_start_game).includes('server_authoritative_block_breaking')
  check(`${version} 受け取る start_game: 壊し方`, hasField ? sg.server_authoritative_block_breaking === undefined : sg.server_authoritative_block_breaking === false)
}


// ---- 地形: 1.18 より前のサーバーは段の番号を書かない形(v8)で、下の段から順に送ってくる ----
{
  const { World } = require('../src/core/world')
  const registry = require('minecraft-data')('bedrock_1.16.201')
  const world = new World(registry)
  world.useRuntimeIds([], '1.16.201')
  const stoneId = world.hashes.findIndex((h, id) => world.palette.get(id)?.name === 'stone')
  const zig = n => { const out = []; let v = (n << 1) ^ (n >> 31); while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7 } out.push(v); return out }
  // 1種類だけの段: 形式 8・1枚・(bitsPerBlock 0 = 1種類)・その番号
  const layer = id => [8, 1, 0, ...zig(id)]
  const airId = world.hashes.findIndex((h, id) => world.palette.get(id)?.name === 'air')
  const payload = Buffer.from([...layer(airId), ...layer(airId), ...layer(stoneId)])
  world.loadChunk({ x: 0, z: 0, sub_chunk_count: 3, payload })
  check('1.16: 3段目(y=32〜47)が石になる', world.getBlock(1, 40, 1)?.name === 'stone', JSON.stringify(world.getBlock(1, 40, 1)))
  check('1.16: 1段目(y=0〜15)は空気のまま', world.getBlock(1, 5, 1)?.name === 'air', JSON.stringify(world.getBlock(1, 5, 1)))
}

// ---- 1.16.201: 送れない持ち物の操作は送らない(番号にできない枠・その版に無い操作) ----
{
  const types = require('minecraft-data')('bedrock_1.16.201').protocol.types
  const { prepare } = packetFixes(types)
  const p = prepare('item_stack_request', { requests: [
    { request_id: -1, actions: [{ type_id: 'take', count: 1, source: slot('no_such_slot', 0, 1), destination: slot('cursor', 0, 0) }, { type_id: 'place', count: 1, source: slot('cursor', 0, 1), destination: slot('hotbar', 2, 0) }], custom_names: [] },
    { request_id: -3, actions: [{ type_id: 'mine_block', hotbar_slot: 0, predicted_durability: 1, network_id: 7 }], custom_names: [] }
  ] })
  check('1.16.201: 知らない枠の操作がある頼みは丸ごと送らない(一部だけ送らない・金床(0)と取り違えない)', p === null, JSON.stringify(p))
  const ok = prepare('item_stack_request', { requests: [
    { request_id: -5, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 1, 1), destination: slot('cursor', 0, 0) }, { type_id: 'place', count: 1, source: slot('cursor', 0, 1), destination: slot('hotbar', 2, 0) }], custom_names: [] },
    { request_id: -7, actions: [{ type_id: 'mine_block', hotbar_slot: 0, predicted_durability: 1, network_id: 7 }], custom_names: [] }
  ] })
  check('1.16.201: その版に無い操作(mine_block)の頼みだけ落とし、ほかの頼みは送る', ok?.requests.length === 1 && ok.requests[0].request_id === -5 && ok.requests[0].actions[1].destination.container_id === 27, JSON.stringify(ok))
  // 写しで Buffer が Uint8Array に変わらない(structuredClone だと変わる)
  const buf = packetFixes(types).prepare('text', { type: 'raw', message: 'x', extra: Buffer.from([1, 2]) })
  check('1.16.201: 送る写しの Buffer は Buffer のまま', Buffer.isBuffer(buf.extra))
  // 知らない窓の名前の持ち物の操作は送らない(0 = 普通の持ち物 に化けさせない)
  const tx = prepare('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'normal', actions: [{ source_type: 'container', inventory_id: 'no_such_window', slot: 1, old_item: empty, new_item: empty }] } })
  check('1.16.201: 知らない窓の操作は送らない', tx === null, JSON.stringify(tx))
}
{
  // 1.16.210 も、その版に無い操作の種類がある頼みは送らない
  const types = require('minecraft-data')('bedrock_1.16.210').protocol.types
  const p = packetFixes(types).prepare('item_stack_request', { requests: [{ request_id: -1, actions: [{ type_id: 'no_such_action' }], custom_names: [] }] })
  check('1.16.210: その版に無い操作の種類の頼みは送らない', p === null, JSON.stringify(p))
  const creative = { items: [{ entry_id: 9, item: { network_id: 1, auxiliary_value: 1, has_nbt: 'false', can_place_on: [], can_destroy: [] } }] }
  packetFixes(types).receive('creative_content', creative)
  check('1.16.201: creative_content の entry_id を残す', creative.items[0].entry_id === 9 && creative.items[0].item.count === 1)
}

// ---- 1.16.201・1.16.210: スキンの premium は '' で送る(false と同じ 1 バイト) ----
for (const version of ['1.16.201', '1.16.210']) {
  const types = require('minecraft-data')('bedrock_' + version).protocol.types
  const p = packetFixes(types).prepare('player_skin', { uuid: '12345678-1234-1234-1234-123456789abc', skin: { premium: false, persona: false }, skin_name: '', old_skin_name: '', is_verified: true })
  check(`${version}: 画像を正しく書けないので、入った後のスキン変更は送らない`, p === null)
}

// ---- 新しい版のサーバー: 名乗るプロトコル番号だけ差し替えられる(データは一番新しい版のまま) ----
{
  const { createClient } = require('../src/core/bedrock-client')
  process.env.BOT_DATA_DIR = process.env.BOT_DATA_DIR || require('os').tmpdir()
  const a = createClient({ host: '127.0.0.1', port: 1, username: 'ProtoTest', version: '1.26.60', protocol: 2300 })
  const b = createClient({ host: '127.0.0.1', port: 1, username: 'ProtoTest2', version: '1.26.60' })
  check('protocol を渡すと、その番号を名乗る', a.options.protocolVersion === 2300, a.options.protocolVersion)
  check('渡さなければ、その版の番号のまま', b.options.protocolVersion === 2225, b.options.protocolVersion)
  a.close(); b.close()
}

console.log(bad ? `❌ ${bad} 個だめ` : '✅ 全部 OK')
process.exit(bad ? 1 : 0)
