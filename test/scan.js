// !cmd scan: 半径の読み取り・届いているチャンクからチェストを探す・一覧の文
process.env.BOT_LANG_FIXED = 'ja' // 文は日本語で比べる
const assert = require('assert')
const { World } = require('../src/core/world')
const scan = require('../src/app/scan')

let ok = 0
const check = (label, fn) => { fn(); ok++; console.log(`✅ ${label}`) }

check('半径は既定 100000', () => assert.strictEqual(scan.parseScanArgs('').radius, 100000))
check('半径 1000000 まで', () => assert.strictEqual(scan.parseScanArgs('1000000').radius, 1000000))
check('1,000,000 と書いても読める', () => assert.strictEqual(scan.parseScanArgs('1,000,000').radius, 1000000))
check('1000000 より大きいと 1000000', () => assert.strictEqual(scan.parseScanArgs('5000000').radius, 1000000))
check('種類と chat', () => {
  const a = scan.parseScanArgs('500 player チェスト chat')
  assert.deepStrictEqual([a.radius, [...a.kinds].sort(), a.chat], [500, ['chest', 'player'], true])
})
check('種類を書かなければ全部', () => assert.deepStrictEqual([...scan.parseScanArgs('100000').kinds].sort(), ['chest', 'entity', 'item', 'mob', 'particle', 'player']))

check('入れ物とスポナーだけを探す', () => {
  for (const n of ['chest', 'trapped_chest', 'ender_chest', 'barrel', 'red_shulker_box', 'shulker_box', 'mob_spawner', 'minecraft:chest']) assert(scan.isContainer(n), n)
  for (const n of ['stone', 'chest_minecart', 'crafting_table', 'oak_log']) assert(!scan.isContainer(n), n)
})

// 小さなワールド: チャンク 0,0 にチェストと樽、ずっと遠い(x=160000)チャンクにチェスト
const palette = new Map([[1, { name: 'chest' }], [2, { name: 'stone' }], [3, { name: 'barrel' }]])
const at = (x, y, z) => ((x & 15) << 8) | ((z & 15) << 4) | (y & 15)
const near = new Int32Array(4096).fill(2)
near[at(1, 2, 3)] = 1
near[at(5, 6, 7)] = 3
const far = new Int32Array(4096).fill(2)
far[at(0, 0, 0)] = 1
const fake = {
  palette,
  columns: new Map([
    ['0,0', new Map([[4, near], [5, 2], [6, 'missing']])],
    ['10000,0', new Map([[4, far]])]
  ])
}
const scanBlocks = (center, opts) => World.prototype.scanBlocks.call(fake, center, opts)
const center = { x: 0, y: 64, z: 0 }

check('近いチェストと樽が、近い順・正しい座標で見つかる', () => {
  const found = scanBlocks(center, { radius: 1000, match: scan.isContainer })
  assert.deepStrictEqual(found.map(f => `${f.name} ${f.x} ${f.y} ${f.z}`), ['chest 1 66 3', 'barrel 5 70 7'])
})
check('半径の外(160000 ブロック先)は入らない', () => {
  assert.strictEqual(scanBlocks(center, { radius: 100000, match: scan.isContainer }).length, 2)
})
check('半径 1000000 なら遠いチェストも入る', () => {
  const found = scanBlocks(center, { radius: 1000000, match: scan.isContainer })
  assert.deepStrictEqual(found.map(f => `${f.x} ${f.y} ${f.z}`), ['1 66 3', '5 70 7', '160000 64 0'])
})
check('見えている範囲の広さ', () => assert.strictEqual(World.prototype.loadedRadius.call(fake, center), 160008))

check('矢・経験値・トロッコなどは mob に数えない', () => {
  for (const n of ['zombie', 'cow', 'drowned', 'skeleton', 'wolf', 'villager_v2', 'glow_squid']) assert(scan.isMob(n), n)
  for (const n of ['arrow', 'xp_orb', 'minecart', 'chest_minecart', 'oak_boat', 'snowball', 'ender_pearl', 'armor_stand', 'tnt', 'falling_block', 'wind_charge']) assert(!scan.isMob(n), n)
})
check('一覧の文: 自分は入れない・mob は種類ごと・半径の外は入れない', () => {
  const entities = [
    { type: 'player', name: 'Me', pos: { x: 0, y: 64, z: 0 } },
    { type: 'player', name: 'OwnerOne', pos: { x: 10, y: 64, z: 0 } },
    { type: 'player', name: 'Faraway', pos: { x: 200000, y: 64, z: 0 } },
    { type: 'mob', name: 'zombie', pos: { x: 30, y: 64, z: 0 } },
    { type: 'mob', name: 'zombie', pos: { x: 5, y: 64, z: 0 } },
    { type: 'mob', name: 'cow', pos: { x: 50, y: 64, z: 0 } },
    { type: 'mob', name: 'arrow', pos: { x: 2, y: 64, z: 0 } },
    { type: 'item', name: 'dirt', pos: { x: 1, y: 64, z: 0 } }
  ]
  const blocks = scanBlocks(center, { radius: 100000, match: scan.isContainer })
  const lines = scan.summarize({ center, radius: 100000, kinds: new Set(['player', 'mob', 'chest']), entities, blocks, loadedRadius: 160, isSelf: n => n === 'Me' })
  assert.deepStrictEqual(lines, [
    '🔍 半径 100,000 の中(bot が見えているのは約 160 ブロックまで): プレイヤー 1人・mob 3匹・チェストなど 2個',
    '🔍 👤 OwnerOne 10 64 0(10m)',
    '🔍 🐾 zombie ×2 いちばん近い 5 64 0(5m)',
    '🔍 🐾 cow ×1 いちばん近い 50 64 0(50m)',
    '🔍 📦 chest 1 66 3(4m)',
    '🔍 📦 barrel 5 70 7(10m)'
  ])
})
check('いちばん近い・いちばん遠いを、種類ごとに1件ずつ別の行に', () => {
  const entities = [
    { type: 'player', name: 'Me', pos: { x: 0, y: 64, z: 0 } },
    { type: 'player', name: 'Near', pos: { x: 10, y: 64, z: 0 } },
    { type: 'player', name: 'Far', pos: { x: 90, y: 64, z: 0 } },
    { type: 'mob', name: 'zombie', pos: { x: 5, y: 64, z: 0 } },
    { type: 'mob', name: 'arrow', pos: { x: 300, y: 64, z: 0 } }
  ]
  const blocks = World.prototype.scanBlocks.call(fake, center, { radius: 1000000, match: scan.isContainer, limit: Infinity })
  const lines = scan.extremes({ center, radius: 1000000, kinds: new Set(['player', 'mob', 'chest']), entities, blocks, isSelf: n => n === 'Me' })
  assert.deepStrictEqual(lines, [
    'いちばん近い プレイヤー: Near 10 64 0(10m)',
    'いちばん遠い プレイヤー: Far 90 64 0(90m)',
    'いちばん近い mob: zombie 5 64 0(5m)',
    'いちばん遠い mob: zombie 5 64 0(5m)',
    'いちばん近い チェストなど: chest 1 66 3(4m)',
    'いちばん遠い チェストなど: chest 160000 64 0(160000m)'
  ])
})
check('ひとつもない種類は「なし」', () => {
  assert.deepStrictEqual(scan.extremes({ center, radius: 100, kinds: new Set(['player']), entities: [], blocks: [] }), ['プレイヤー: なし'])
})
check('種類をしぼると、その種類だけ', () => {
  const lines = scan.summarize({ center, radius: 100, kinds: new Set(['player']), entities: [{ type: 'mob', name: 'zombie', pos: center }], blocks: [], loadedRadius: 160 })
  assert.deepStrictEqual(lines, ['🔍 半径 100 の中(bot が見えているのは約 160 ブロックまで): プレイヤー 0人'])
})

// 速さ: 見える範囲 10 チャンク(21×21 = 441 チャンク)・高さ 24 段が全部届いていても、すぐ終わる
check('441 チャンク × 24 段を 3 秒以内に調べる', () => {
  const big = { palette, columns: new Map() }
  for (let cx = -10; cx <= 10; cx++) for (let cz = -10; cz <= 10; cz++) {
    const col = new Map()
    for (let y = -4; y < 20; y++) { const a = new Int32Array(4096).fill(2); a[(cx * 7 + cz * 13 + y) & 4095] = 1; col.set(y, a) }
    big.columns.set(`${cx},${cz}`, col)
  }
  const t = Date.now()
  const found = World.prototype.scanBlocks.call(big, center, { radius: 100000, match: scan.isContainer, limit: 100000 })
  const ms = Date.now() - t
  console.log(`   (${ms}ms で ${found.length} 個)`)
  assert.strictEqual(found.length, 441 * 24)
  assert(ms < 3000, `${ms}ms かかった`)
})

check('英語にすると英語の文', () => {
  process.env.BOT_LANG_FIXED = 'en'
  const lines = scan.extremes({ center, radius: 100, kinds: new Set(['player']), entities: [{ type: 'player', name: 'Bob', pos: { x: 3, y: 64, z: 4 } }], blocks: [] })
  const head = scan.summarize({ center, radius: 100, kinds: new Set(['player']), entities: [], blocks: [], loadedRadius: 160 })
  process.env.BOT_LANG_FIXED = 'ja'
  assert.deepStrictEqual(lines, ['Nearest player: Bob 3 64 4(5m)', 'Farthest player: Bob 3 64 4(5m)'])
  assert.deepStrictEqual(head, ['🔍 Within radius 100 (the bot can see about 160 blocks): players 0'])
})

check('アイテム・エンティティ・パーティクルも、近い・遠いを1件ずつ', () => {
  const entities = [
    { type: 'item', name: 'diamond', pos: { x: 2, y: 64, z: 0 } },
    { type: 'item', name: 'dirt', pos: { x: 20, y: 64, z: 0 } },
    { type: 'mob', name: 'arrow', pos: { x: 3, y: 64, z: 0 } },
    { type: 'mob', name: 'minecart', pos: { x: 30, y: 64, z: 0 } },
    { type: 'mob', name: 'zombie', pos: { x: 1, y: 64, z: 0 } }
  ]
  const particles = [{ name: 'crit', pos: { x: 4, y: 64, z: 0 } }, { name: 'explode', pos: { x: 40, y: 64, z: 0 } }]
  const lines = scan.extremes({ center, radius: 100, kinds: new Set(['item', 'entity', 'particle']), entities, blocks: [], particles })
  assert.deepStrictEqual(lines, [
    'いちばん近い アイテム: diamond 2 64 0(2m)', 'いちばん遠い アイテム: dirt 20 64 0(20m)',
    'いちばん近い エンティティ: arrow 3 64 0(3m)', 'いちばん遠い エンティティ: minecart 30 64 0(30m)',
    'いちばん近い パーティクル: crit 4 64 0(4m)', 'いちばん遠い パーティクル: explode 40 64 0(40m)'
  ])
  const sum = scan.summarize({ center, radius: 100, kinds: new Set(['item', 'particle']), entities, blocks: [], particles, loadedRadius: 50 })
  assert.match(sum[0], /アイテム 2個・パーティクル 2個/)
  assert(sum.some(l => /💎 diamond ×1/.test(l)) && sum.some(l => /✨ crit ×1/.test(l)))
})

console.log(`✅ まわりの一覧 ${ok} 件 OK`)
