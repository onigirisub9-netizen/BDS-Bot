// Geyser の block_palette.<版>.nbt から、通し番号の順のブロックの表を作る
//   node tools/runtime-palette.js block_palette.26_50.nbt data/runtime-palette-26_50.json.gz
// 元のデータ: GeyserMC/Geyser core/src/main/resources/bedrock(MIT License)
// 通し番号でブロックを送ってくるサーバー(block_network_ids_are_hashes=false)では、
// この表の並びの位置が通し番号になる(公式 BDS 1.26.52 で確かめた)
const fs = require('fs')
const zlib = require('zlib')
const nbt = require('prismarine-nbt')

const [input, output] = process.argv.slice(2)
nbt.parse(zlib.gunzipSync(fs.readFileSync(input))).then(({ parsed }) => {
  const blocks = parsed.value.blocks.value.value
  const names = []
  const nameIndex = new Map()
  const table = { source: 'GeyserMC/Geyser ' + input.split('/').pop() + ' (MIT License)', hashes: [], names, name: [] }
  for (const b of blocks) {
    const name = b.name.value.replace(/^minecraft:/, '')
    if (!nameIndex.has(name)) { nameIndex.set(name, names.length); names.push(name) }
    table.hashes.push(b.network_id.value | 0)
    table.name.push(nameIndex.get(name))
  }
  fs.writeFileSync(output, zlib.gzipSync(JSON.stringify(table)))
  console.log(`${output}: ${blocks.length} 状態、${names.length} 種類`)
})
