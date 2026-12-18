#!/usr/bin/env node
// 本物の BDS が入ってきた人に送る表(アイテム・レシピ・クリエイティブの一覧など)を記録する(自作サーバーの mcserver/data/<版>/ を作るため)
//   node tools/capture-bds.js <host> <port> <版> <出力フォルダ>   (Microsoft アカウントの bot で入る: BOT_NAME・AUTH=microsoft)
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
require('../src/core/protocol-ext')
const { createClient, probeNetherHttp } = require('../src/core/bedrock-client')

const [host = '127.0.0.1', port = '19132', version = '1.26.70', out = 'capture'] = process.argv.slice(2)
const WANT = ['available_entity_identifiers', 'biome_definition_list', 'camera_aim_assist_presets', 'camera_presets', 'crafting_data', 'creative_content',
  'item_registry', 'jigsaw_structure_data', 'start_game', 'sync_entity_property', 'trim_data', 'voxel_shapes']
const replacer = (k, v) => typeof v === 'bigint' ? { __big: v.toString() } : (v && v.type === 'Buffer' && Array.isArray(v.data)) ? { __buf: Buffer.from(v.data).toString('hex') } : v
fs.mkdirSync(out, { recursive: true })
const save = (name, params) => {
  fs.writeFileSync(path.join(out, name + '.json.gz'), zlib.gzipSync(JSON.stringify(params, replacer)))
  console.log('記録: ' + name)
}
const got = new Set()
const multi = []
const allCount = {}
;(async () => {
if ((process.env.TRANSPORT || 'netherhttp') === 'netherhttp') await probeNetherHttp(host, Number(port))
const client = createClient({ host, port: Number(port), username: process.env.BOT_NAME || 'Bot', version, transport: process.env.TRANSPORT || 'netherhttp', auth: process.env.AUTH || 'microsoft' })
let selfId = null
client.on('packet', p => {
  const name = p.data?.name, params = p.data?.params
  if (!name) return
  // (sync_entity_property は種類ごとに何回も来る。全部を並べて1つにする)
  if (name === 'sync_entity_property') { multi.push(params); got.add(name); save(name, multi) }
  else if (WANT.includes(name) && !got.has(name)) { got.add(name); save(name, params) }
  // (CAPTURE_ALL=1: 届いたパケットを種類ごとに最初の3つまで、all/ に記録する。自作サーバーと比べるため)
  if (process.env.CAPTURE_ALL) { const c = (allCount[name] = (allCount[name] || 0) + 1); if (c <= 3) { fs.mkdirSync(path.join(out, 'all'), { recursive: true }); fs.writeFileSync(path.join(out, 'all', name + '.' + c + '.json'), JSON.stringify(params, replacer, 1)) } }
  if (name === 'start_game') selfId = params.runtime_entity_id
  if (name === 'set_entity_data' && selfId != null && BigInt(params.runtime_entity_id) === BigInt(selfId) && !got.has('player_metadata')) { got.add('player_metadata'); save('player_metadata', params) }
})
client.on('error', e => console.log('エラー: ' + e.message))
client.on('spawn', () => {
  console.log('入れました')
  setTimeout(() => { console.log('記録しなかった物: ' + WANT.filter(w => !got.has(w)).join(', ')); client.close(); process.exit(0) }, Number(process.env.CAPTURE_WAIT || 8000))
})
})()
setTimeout(() => { console.log('時間切れ。記録しなかった物: ' + WANT.filter(w => !got.has(w)).join(', ')); process.exit(1) }, 90000)
