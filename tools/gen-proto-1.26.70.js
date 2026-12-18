#!/usr/bin/env node
// 統合版 1.26.70(プロトコル 2259)の通信の形を、minecraft-data の 1.26.60 から作る
//   Mojang の公式の資料(bedrock-protocol-docs の 1.26.70 の変更点)をもとに、変わった所だけ直す
//   出力: data/protocol/bedrock_1.26.70/protocol.json(src/core/protocol-ext.js が読み込む)
const fs = require('fs')
const path = require('path')
const base = require('minecraft-data')('bedrock_1.26.60').protocol
const P = JSON.parse(JSON.stringify(base))
const T = P.types
const fields = t => { if (!T[t] || T[t][0] !== 'container') throw new Error(t + ' がない'); return T[t][1] }
const add = (t, f, after) => { const a = fields(t); const i = after ? a.findIndex(x => x.name === after) + 1 : a.length; if (after && i === 0) throw new Error(t + '.' + after); a.splice(i, 0, f) }

// NetworkSettings: SCTP の回復のしかた(必ず要る)
add('packet_network_settings', { name: 'sctp_recovery_profile', type: ['mapper', { type: 'u8', mappings: { 0: 'default', 1: 'fast', 2: 'balanced' } }] })
// PassengerOfBlock: ブロックの種類と、パックの UUID
add('PassengerOfBlockData', { name: 'block_type', type: 'lu64' })
add('PassengerOfBlockData', { name: 'pack_uuid', type: 'uuid' })
// TextPacket: translation・popup・jukebox_popup の最後に「並べるか」
{
  const sw = fields('packet_text').find(f => f.anon && f.type[0] === 'switch').type[1].fields
  for (const k of ['translation', 'popup', 'jukebox_popup']) sw[k][1].push({ name: 'queue', type: 'bool' })
}
// PlaySound: 鳴らすまでの秒数・くっつける相手
add('packet_play_sound', { name: 'start_delay_seconds', type: ['option', 'lf32'] })
add('packet_play_sound', { name: 'attach_options', type: ['option', ['container', [{ name: 'entity_runtime_id', type: 'varint64' }]]] })
// Transfer: 移るときの画面
add('packet_transfer', { name: 'transfer_ui_options', type: ['option', ['container', [
  { name: 'title_text', type: ['option', 'string'] }, { name: 'body_text', type: ['option', 'string'] },
  { name: 'title_visible', type: ['option', 'bool'] }, { name: 'body_visible', type: ['option', 'bool'] },
  { name: 'cancel_button_text', type: ['option', 'string'] }, { name: 'cancel_button_visible', type: ['option', 'bool'] },
  { name: 'cancel_button_delay_seconds', type: ['option', 'lf32'] }]]] })
// StructureBlockUpdate: 最後に keep_structure_void
add('packet_structure_block_update', { name: 'keep_structure_void', type: 'bool' })
// CommandOutput: 1行ごとに、生の文(rawtext)を足せる
{
  const out = fields('packet_command_output').find(f => f.name === 'output').type[1].type[1]
  out.push({ name: 'raw_message', type: ['option', 'string'] })
}
// CommandBlockUpdate: 最後に「最後の出力が生の文か」
add('packet_command_block_update', { name: 'last_output_is_raw_message', type: 'bool' })
// ResourcePackStack: has_editor_packs(bool)→ editor_pack_types(ビットの印。1 バイトなので形は同じ)
{ const f = fields('packet_resource_pack_stack').find(x => x.name === 'has_editor_packs'); f.name = 'editor_pack_types'; f.type = 'u8' }
// StartGame の server_join_info: 最後に managed chat
fields('ServerJoinInformation').push({ name: 'managed_chat_info', type: ['option', ['container', [{ name: 'enabled', type: 'bool' }]]] })
// ItemStackRequest: 16 番は Disc Press で作る
{
  const isr = fields('ItemStackRequest').find(f => f.name === 'actions').type[1].type[1]
  const map = isr.find(f => f.name === 'type_id').type[1].mappings
  const old = map[16]; map[16] = 'craft_disc_press'
  const sw = isr.find(f => f.anon).type[1].fields
  delete sw[old]
  sw.craft_disc_press = ['container', [{ name: 'track_sound_event_id', type: 'string' }, { name: 'num_crafts', type: 'u8' }]]
}
// パケットの番号: 166・167 は消えた。361〜367 が増えた
{
  const mp = T.mcpe_packet[1].find(f => f.name === 'name').type[1].mappings
  const sw = T.mcpe_packet[1].find(f => f.name === 'params').type[1].fields
  for (const id of ['166', '167']) { const n = mp[id]; delete mp[id]; delete sw[n] }
  const NEW = {
    361: ['chat', ['container', [
      { name: 'signed_chat', type: ['container', ['key_id', 'sender_id', 'message_id', 'scan_text', 'redacted_text', 'author_name', 'signature'].map(name => ({ name, type: 'string' }))] },
      { name: 'room_id', type: ['option', 'string'] },
      { name: 'formatting', type: ['option', ['container', ['name_prefix', 'name_postfix', 'message_prefix', 'message_postfix'].map(name => ({ name, type: ['option', 'string'] }))]] }]]],
    362: ['serverbound_request_online_music_playback', ['container', [{ name: 'request_id', type: 'lu32' }, { name: 'sound_event_name', type: 'string' }]]],
    363: ['clientbound_online_music_playback_response', ['container', [{ name: 'request_id', type: 'lu32' }, { name: 'state', type: 'string' }, { name: 'shared_metadata', type: 'string' }, { name: 'playback_content', type: 'string' }]]],
    364: ['player_toggle_armor_visibility_request', ['container', [{ name: 'hide_armor', type: 'bool' }]]],
    365: ['clientbound_music_playback_failure', ['container', [{ name: 'failures', type: ['array', { countType: 'varint', type: ['container', [{ name: 'state', type: 'string' }, { name: 'description', type: 'string' }]] }] }]]],
    366: ['virtual_container_open', ['container', [{ name: 'container_id', type: 'u8' }, { name: 'session_id', type: 'varint64' }, { name: 'title', type: 'string' }, { name: 'slots', type: ['array', { countType: 'varint', type: 'ItemV4' }] }]]],
    367: ['virtual_container_close', ['container', [{ name: 'session_id', type: 'varint64' }, { name: 'kind', type: 'u8' }, { name: 'cause', type: 'u8' }]]]
  }
  for (const [id, [name, def]] of Object.entries(NEW)) { mp[id] = name; sw[name] = 'packet_' + name; T['packet_' + name] = def }
}
if (!T.ItemV4) throw new Error('ItemV4 がない')
const out = path.join(__dirname, '..', 'data', 'protocol', 'bedrock_1.26.70', 'protocol.json')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(P))
console.log('書きました: ' + out + '(' + Math.round(fs.statSync(out).size / 1024) + 'KB)')
