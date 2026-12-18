// 破壊処理: 必要な道具の強さ・壊すのにかかる tick が、Minecraft と合っているか
//   node test/break.js
// (前は Java 版の material 文字列を見ていて、統合版では必要な強さがいつも 1 になり、
//  木のツルハシで黒曜石やダイヤ鉱石を掘ろうとして何も取れていなかった。その回帰を防ぐ)
const assert = require('assert')
const { Skills } = require('../src/core/skills')

const reg = require('minecraft-data')('bedrock_1.21.60')
let held = ''
const inv = {
  name: x => (typeof x === 'string' ? x : held),
  held: () => held,
  slots: [],
  selected: 0,
  findBestTool: () => -1
}
const bot = { registry: reg, body: { onGround: true, inWater: false }, inventory: inv }
const s = new Skills(bot)
const need = b => s.requiredLevel(b)
const ticks = (b, tool) => { held = tool || ''; return s.breakTicks(b) }

// ---- 必要な道具の強さ(0=素手で取れる / 1=木 / 2=石 / 3=鉄 / 4=ダイヤ) ----
for (const [block, exp] of [
  ['dirt', 0], ['oak_log', 0], ['sand', 0], ['tall_grass', 0],
  ['stone', 1], ['cobblestone', 1], ['coal_ore', 1],
  ['iron_ore', 2], ['lapis_ore', 2],
  ['diamond_ore', 3], ['gold_ore', 3], ['redstone_ore', 3], ['emerald_ore', 3],
  ['obsidian', 4]
]) {
  assert.strictEqual(need(block), exp, `${block} に要る強さが ${need(block)}(期待 ${exp})`)
}

// ---- 壊すのにかかる tick ----
// 硬い岩(hardness<0)は絶対に壊せない
assert.strictEqual(ticks('bedrock', 'diamond_pickaxe'), Infinity, '岩盤は壊せないはず')
// 即壊せるブロック(硬さ0)は 1 tick
assert.strictEqual(ticks('tall_grass', ''), 1, '草は1tick')
// 良い道具ほど速い(か同じ)
assert.ok(ticks('stone', 'wooden_pickaxe') > ticks('stone', 'diamond_pickaxe'), '木より ダイヤの方が速いはず')
assert.ok(ticks('stone', '') > ticks('stone', 'wooden_pickaxe'), '素手より 道具の方が速いはず')
// 正しい道具で掘れる石は、実測どおり(手=150・木=23・ダイヤ=6 tick)
assert.strictEqual(ticks('stone', ''), 150, '石を素手: 7.5秒=150tick')
assert.strictEqual(ticks('stone', 'wooden_pickaxe'), 23, '石を木のツルハシ: 23tick')
assert.strictEqual(ticks('stone', 'diamond_pickaxe'), 6, '石をダイヤのツルハシ: 6tick')
// 必要な強さに足りない道具で掘ると「取れない」= 3倍以上かかる(÷100)
assert.ok(ticks('diamond_ore', 'wooden_pickaxe') > ticks('diamond_ore', 'iron_pickaxe') * 3,
  '木でダイヤ鉱石を掘ると、取れない分だけとても遅いはず')
assert.ok(ticks('obsidian', 'wooden_pickaxe') > ticks('obsidian', 'diamond_pickaxe') * 3,
  '木で黒曜石を掘ると、取れない分だけとても遅いはず')

// ---- 速度が落ちる場面(地面にいない・水中は ÷5)----
held = 'diamond_pickaxe'
const onGround = (() => { bot.body.onGround = true; bot.body.inWater = false; return s.breakTicks('stone') })()
const inAir = (() => { bot.body.onGround = false; bot.body.inWater = false; return s.breakTicks('stone') })()
const inWater = (() => { bot.body.onGround = true; bot.body.inWater = true; return s.breakTicks('stone') })()
assert.ok(inAir > onGround && inWater > onGround, '空中・水中では遅くなるはず')

console.log('✅ 破壊処理 OK')
