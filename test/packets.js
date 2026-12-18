// 送っているパケットが、対応する全バージョンで書き出せるか調べる
//   node test/packets.js
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { supported } = require('../src/core/version')
const { packetFixes } = require('../src/core/bedrock-client')

const v3 = { x: 1, y: 2, z: 3 }
const air = { network_id: 0 }
const item = { network_id: 5, count: 1, metadata: 0, has_stack_id: true, stack_id: 7, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
const slot = (id, s) => ({ slot_type: { container_id: id }, slot: s, stack_id: 0 })

const PACKETS = {
  text: { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Bot', message: 'hi', xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '', chat: 'chat', whisper: 'whisper', announcement: 'announcement' },
  player_auth_input: {
    pitch: 0, yaw: 0, position: v3, move_vector: { x: 0, z: 1 }, head_yaw: 0,
    input_data: { jumping: true, start_sprinting: true, block_action: true },
    input_mode: 'mouse', play_mode: 'normal', interaction_model: 'classic', interact_rotation: { x: 0, z: 0 },
    tick: 1n, delta: v3, block_action: [{ action: 'start_break', position: v3, face: 1 }],
    analogue_move_vector: { x: 0, z: 1 }, camera_orientation: v3, raw_move_vector: { x: 0, z: 1 }
  },
  subchunk_request: { dimension: 0, origin: v3, requests: [{ x: 0, y: -4, z: 0, dx: 0, dy: -4, dz: 0 }] },
  animate: { action_id: 'swing_arm', runtime_entity_id: 1n, data: 0, has_swing_source: false },
  player_action: { runtime_entity_id: 1n, action: 'respawn', position: v3, result_position: v3, face: -1 },
  respawn: { position: v3, state: 2, runtime_entity_id: 1n },
  serverbound_loading_screen: { type: 1, loading_screen_id: 3 },
  interact: { action_id: 'mouse_over_entity', target_entity_id: 1n, has_position: true, position: v3 },
  container_close: { window_id: 'inventory', window_type: 'inventory', server: false },
  mob_equipment: { runtime_entity_id: 1n, item, slot: 0, selected_slot: 0, window_id: 'inventory' },
  'inventory_transaction(click_block)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_block', trigger_type: 'player_input', block_position: v3, face: 1, hotbar_slot: 0, hand: 'main_hand', held_item: item, player_pos: v3, click_pos: v3, block_runtime_id: 5, client_prediction: 'success', client_cooldown_state: 'off' } } }],
  'inventory_transaction(attack)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use_on_entity', actions: [], transaction_data: { entity_runtime_id: 1n, action_type: 'attack', hotbar_slot: 0, held_item: air, player_pos: v3, click_pos: v3 } } }],
  'inventory_transaction(release)': ['inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_release', actions: [], transaction_data: { action_type: 'release', hotbar_slot: 0, held_item: item, head_pos: v3 } } }],
  item_stack_request: {
    requests: [{
      request_id: -1,
      actions: [
        { type_id: 'take', legacy_type_id: 0, count: 1, source: slot('hotbar_and_inventory', 3), destination: slot('cursor', 0) },
        { type_id: 'place', legacy_type_id: 1, count: 1, source: slot('cursor', 0), destination: slot('hotbar_and_inventory', 4) },
        { type_id: 'drop', legacy_type_id: 3, count: 1, source: slot('hotbar_and_inventory', 3), randomly: false },
        { type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: 5, times_crafted: 1 },
        { type_id: 'craft_creative', legacy_type_id: 14, item_id: 3, times_crafted: 1 },
        { type_id: 'results_deprecated', legacy_type_id: 19, result_items: [{ type: 'name', legacy_type: 1, name: 'minecraft:stick', network_id: 5, metadata: 0, count: 4, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }], times_crafted: 1 },
        { type_id: 'consume', legacy_type_id: 5, count: 1, source: slot('crafting_input', 32) }
      ],
      custom_names: [],
      cause: 'chat_public'
    }]
  }
}

let bad = 0
for (const version of supported()) {
  const ser = createSerializer(version)
  const de = createDeserializer(version)
  const types = require('minecraft-data')('bedrock_' + version).protocol.types
  const { prepare, receive } = packetFixes(types)
  const fails = []
  for (const [label, value] of Object.entries(PACKETS)) {
    const [name, params] = Array.isArray(value) ? value : [label, value]
    if (!types['packet_' + name]) continue // そのバージョンに無い(送らない)
    try {
      // ボットと同じように、その版の形に直してから書く
      const buf = ser.createPacketBuffer({ name, params: prepare(name, params) })
      const back = de.parsePacketBuffer(buf)
      if (back.data.name !== name) throw new Error('読み戻せない')
      const got = back.data.params
      receive(name, got)
      // 中身が変わらずに届くか(大事な所だけ)
      if (name === 'player_auth_input') {
        const a = got.block_action?.[0]
        // (1.16.201 には block_action が無い。壊すのは player_action で伝える)
        const hasBlockAction = JSON.stringify(types.packet_player_auth_input || '').includes('block_action')
        if (hasBlockAction && (!a || a.action !== 'start_break' || a.position.y !== 2 || a.face !== 1)) throw new Error('block_action が読み戻せない: ' + JSON.stringify(got.block_action))
        if (Math.abs(got.position.z - 3) > 1e-6 || got.tick !== 1n) throw new Error('位置か tick が読み戻せない')
      }
      // (1.16.210 までは、手に持った物に stack_id を書く場所が無い)
      if (name === 'mob_equipment' && !JSON.stringify(types.Item || '').includes('auxiliary_value') && got.item.stack_id !== 7) throw new Error('stack_id が読み戻せない: ' + JSON.stringify(got.item.stack_id))
    } catch (e) {
      fails.push(`${label}: ${String(e.message).split('\n')[0].slice(0, 120)}`)
    }
  }
  if (fails.length) bad++
  console.log(fails.length ? '❌' : '✅', version, fails.join(' | '))
}

// 持ち物の操作の「種類の番号」(legacy_type_id)。Mojang の資料(プロトコル 2225)の値と、実際に書いたバイトを比べる
// (1.26.60 では 結果 = 20。19 のまま送ると、サーバーが読めずに切る。BDS 1.26.66 で確かめた)
{
  const md = require('minecraft-data')
  const want = { craft_recipe: 12, results_deprecated: 20, craft_creative: 14, craft_grindstone_request: 16, mine_block: 11, consume: 5, place: 1 }
  const { prepare } = packetFixes(md('bedrock_1.26.60').protocol.types)
  const req = { requests: [{ request_id: -3, actions: Object.keys(want).map(t => ({ type_id: t, legacy_type_id: 0 })), custom_names: [], cause: 'chat_public' }] }
  const out = prepare('item_stack_request', req)
  const got = Object.fromEntries(out.requests[0].actions.map(a => [a.type_id, a.legacy_type_id]))
  const ok = JSON.stringify(got) === JSON.stringify(want) && req.requests[0].actions[0].legacy_type_id === 0
  // 実際のバイト: 作る(並び 10・種類 12)と結果(並び 18・種類 20)
  const craft = { requests: [{ request_id: -3, actions: [{ type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: 5, times_crafted: 1 }, { type_id: 'results_deprecated', legacy_type_id: 19, result_items: [], times_crafted: 1 }], custom_names: [], cause: 'chat_public' }] }
  const hex = createSerializer('1.26.60').createPacketBuffer({ name: 'item_stack_request', params: prepare('item_stack_request', craft) }).toString('hex')
  const bytesOk = hex.includes('0a0c0501' + '1214')
  // 古い版(1.26.30)は書いた数字のまま
  const old = packetFixes(md('bedrock_1.26.30').protocol.types).prepare('item_stack_request', craft)
  const oldOk = old === craft
  console.log(ok && bytesOk && oldOk ? '✅' : '❌', '持ち物の操作の種類の番号(1.26.60 は 結果=20)', ok && bytesOk && oldOk ? '' : JSON.stringify({ got, hex, oldOk }))
  if (!(ok && bytesOk && oldOk)) bad++
}
process.exit(bad ? 1 : 0)
