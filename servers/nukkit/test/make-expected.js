// 比べる試験の正解を作る(bedrock-protocol で書いた大きなパケット): node servers/nukkit/test/make-expected.js
//   そのあと: java -cp build/classes:build/test ProtoCheck ../../mcserver/data/1.26.60 test/expected.txt
//            php ../pmmp/test/proto-check.php ../../mcserver/data/1.26.60 test/expected.txt
const path = require('path')
const fs = require('fs')
const root = path.join(__dirname, '..', '..', '..')
const { Registry } = require(path.join(root, 'mcserver/src/registry'))
const { createSerializer } = require(path.join(root, 'node_modules/bedrock-protocol/src/transforms/serializer'))
const r = new Registry()
const s = createSerializer('1.26.60')
const out = []
for (const n of ['start_game', 'item_registry', 'biome_definition_list', 'available_entity_identifiers', 'creative_content', 'crafting_data', 'voxel_shapes', 'camera_presets', 'camera_aim_assist_presets', 'trim_data']) {
  out.push(n + ' ' + s.createPacketBuffer({ name: n, params: r.load(n) }).toString('hex'))
}
for (const p of r.load('sync_entity_property')) out.push('sync_entity_property ' + s.createPacketBuffer({ name: 'sync_entity_property', params: p }).toString('hex'))
fs.writeFileSync(path.join(__dirname, 'expected.txt'), out.join('\n'))
console.log(out.length + ' 個の正解を書きました')
