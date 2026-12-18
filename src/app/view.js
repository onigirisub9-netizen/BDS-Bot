// ============================================================
// bot の視点を、アプリの 3D 画面に渡す形にする
//
// snapshot: bot のまわりのブロックを、色の番号の並び(x → z → y の順。0 = 空気)と色の表にする
// pose:     bot の位置・向き・体力と、近くの相手(箱で描く)
// 色はブロックの名前から決める(本物のテクスチャは使わない)
// ============================================================

// 模様の番号(アプリの android/src/jp/bdsbot/app/Atlas.java と同じ順番。変えるときは両方)
const T = {
  noise: 0, grass_top: 1, grass_side: 2, dirt: 3, stone: 4, log_side: 5, log_top: 6, planks: 7, leaves: 8, sand: 9,
  water: 10, glass: 11, brick: 12, cloth: 13, gravel: 14, cobble: 15, ore_coal: 16, ore_iron: 17, ore_gold: 18, ore_diamond: 19,
  ore_redstone: 20, ore_lapis: 21, ore_emerald: 22, ore_copper: 23, snow: 24, lava: 25, bedrock: 26, deepslate: 27, obsidian: 28,
  chest: 29, crafting_top: 30, furnace: 31
}
const WHITE = 0xffffffff
// 羊毛・コンクリート・テラコッタの色
const DYES = {
  white: 0xffe9ecec, orange: 0xfff07613, magenta: 0xffbd44b3, light_blue: 0xff3aafd9, yellow: 0xfff8c527, lime: 0xff70b919,
  pink: 0xffed8dac, gray: 0xff3e4447, light_gray: 0xff8e8e86, cyan: 0xff158991, purple: 0xff792aac, blue: 0xff35399d,
  brown: 0xff724728, green: 0xff546d1b, red: 0xffa12722, black: 0xff141519
}
const dyeOf = name => DYES[Object.keys(DYES).sort((x, y) => y.length - x.length).find(d => name.startsWith(d + '_'))] ?? 0xffb5a08c

// 名前 → { tint: かける色(0xAARRGGBB。AA < 255 は透ける), top, side, bottom: 模様, light: 発光の強さ(0〜15、省略時0) }。
// 上から順に見て、最初に合ったもの。null は描かない
const MATERIALS = [
  [/^(air|cave_air|void_air|light_block.*|structure_void|barrier)$/, null],
  // 植物などは X 形に描く(本物と同じ)
  [/(short_grass|tall_grass|^grass$|fern|flower|dandelion|poppy|tulip|orchid|allium|bluet|daisy|cornflower|lily_of|sapling|seagrass|kelp|sugar_cane|wheat|carrots|potatoes|beetroot|sweet_berry|dead_bush|mushroom$|cobweb|bamboo_sapling|torchflower|pitcher|nether_sprouts|roots$|fungus$|pink_petals|hanging_roots|cave_vines|weeping_vines|twisting_vines|glow_lichen|small_dripleaf)/, { tint: 0xff5fa03a, all: T.leaves, cross: true }],
  [/(torch|button|lever|rail|redstone_wire|snow_layer|pressure_plate|tripwire|ladder|sign|banner|frame|candle|^vine$|lily_pad)/, null],
  [/water|bubble_column/, { tint: 0xa03a6fd8, all: T.water }],
  [/lava|magma/, { tint: WHITE, all: T.lava, light: 15 }],
  [/glass|^ice$|frosted_ice/, { tint: 0x90cfe8f2, all: T.glass }],
  [/leaves|azalea/, { tint: 0xff4f8f37, all: T.leaves }],
  [/grass_block|^grass_path|dirt_path/, { tint: WHITE, top: T.grass_top, side: T.grass_side, bottom: T.dirt }],
  [/moss/, { tint: 0xff5f8f3a, all: T.noise }],
  [/^(dirt|coarse_dirt|rooted_dirt|farmland|mud|podzol|mycelium)/, { tint: WHITE, all: T.dirt }],
  [/sandstone/, { tint: 0xffd8c890, all: T.sand }],
  [/red_sand/, { tint: 0xffd07a3a, all: T.sand }],
  [/sand/, { tint: WHITE, all: T.sand }],
  [/gravel/, { tint: WHITE, all: T.gravel }],
  [/clay/, { tint: 0xffa0a6b3, all: T.noise }],
  [/snow|powder_snow/, { tint: WHITE, all: T.snow }],
  [/(log|wood|stem|hyphae)$/, { tint: WHITE, top: T.log_top, side: T.log_side, bottom: T.log_top }],
  [/crafting_table/, { tint: WHITE, top: T.crafting_top, side: T.planks, bottom: T.planks }],
  [/chest|barrel/, { tint: WHITE, all: T.chest }],
  [/furnace|smoker/, { tint: WHITE, top: T.stone, side: T.furnace, bottom: T.stone }],
  [/planks|bookshelf|fence|door|trapdoor|stairs|slab|scaffolding|composter|lectern/, { tint: WHITE, all: T.planks }],
  [/diamond_ore/, { tint: WHITE, all: T.ore_diamond }],
  [/emerald_ore/, { tint: WHITE, all: T.ore_emerald }],
  [/gold_ore/, { tint: WHITE, all: T.ore_gold }],
  [/iron_ore/, { tint: WHITE, all: T.ore_iron }],
  [/copper_ore/, { tint: WHITE, all: T.ore_copper }],
  [/redstone_ore/, { tint: WHITE, all: T.ore_redstone }],
  [/lapis_ore/, { tint: WHITE, all: T.ore_lapis }],
  [/coal_ore/, { tint: WHITE, all: T.ore_coal }],
  [/diamond_block/, { tint: 0xff5fe0d6, all: T.noise }],
  [/gold_block/, { tint: 0xffe8c84a, all: T.noise }],
  [/iron_block/, { tint: 0xffd8d8d8, all: T.noise }],
  [/obsidian|crying/, { tint: WHITE, all: T.obsidian }],
  [/bedrock/, { tint: WHITE, all: T.bedrock }],
  [/deepslate|tuff|basalt|blackstone/, { tint: WHITE, all: T.deepslate }],
  [/cobble/, { tint: WHITE, all: T.cobble }],
  [/brick/, { tint: WHITE, all: T.brick }],
  [/wool|carpet|concrete|terracotta|bed$/, name => ({ tint: dyeOf(name), all: T.cloth })],
  [/netherrack|nether_wart|crimson/, { tint: 0xff8a3434, all: T.noise }],
  [/warped/, { tint: 0xff2b7a72, all: T.noise }],
  [/end_stone/, { tint: 0xffe6e2a8, all: T.noise }],
  [/granite/, { tint: 0xffb98a74, all: T.stone }],
  [/diorite|calcite|quartz/, { tint: 0xffd8d8d4, all: T.stone }],
  [/andesite/, { tint: 0xff9a9a9a, all: T.stone }],
  // 光るブロック(torch などの薄い物は描かないままだが、これらは箱として描くのでいっしょに光らせる)
  [/glowstone|shroomlight/, { tint: 0xfff2e6a0, all: T.ore_gold, light: 15 }],
  [/sea_lantern|beacon/, { tint: 0xffe8ffff, all: T.glass, light: 15 }],
  [/^(lantern|soul_lantern|campfire|soul_campfire|fire|soul_fire)$/, { tint: 0xffffcc66, all: T.furnace, light: 14 }],
  [/stone|ore|dripstone/, { tint: WHITE, all: T.stone }]
]
const DEFAULT_MATERIAL = { tint: 0xff9a9a9a, all: T.noise }

const materialCache = new Map()
function blockMaterial(name) {
  name = String(name || '').replace(/^minecraft:/, '')
  if (materialCache.has(name)) return materialCache.get(name)
  let m = DEFAULT_MATERIAL
  for (const [re, def] of MATERIALS) {
    if (!re.test(name)) continue
    m = typeof def === 'function' ? def(name) : def
    break
  }
  const result = m && {
    tint: m.tint | 0,
    // 模様: 上 | 横 << 8 | 下 << 16
    tex: (m.top ?? m.all) | ((m.side ?? m.all) << 8) | ((m.bottom ?? m.all) << 16),
    // 形(bit0): 1 = X 形(植物)。発光の強さ(bit1〜4): 0〜15(torch・lava など。アプリ側の明るさ計算で使う)
    flags: (m.cross ? 1 : 0) | ((m.light || 0) << 1)
  }
  materialCache.set(name, result)
  return result
}
// (前の版の名前。色だけ)
const blockColor = name => blockMaterial(name)?.tint ?? null

// まわりのブロック。radius: 横、below / above: 下・上
function snapshot(world, center, { radius = 24, below = 16, above = 24 } = {}) {
  const ox = Math.floor(center.x) - radius
  const oy = Math.floor(center.y) - below
  const oz = Math.floor(center.z) - radius
  const sx = radius * 2 + 1
  const sy = below + above + 1
  const sz = sx
  const blocks = Buffer.alloc(sx * sy * sz)
  const palette = [0] // 0 = 空気(描かない)
  const textures = [0]
  const names = ['air']
  const flags = [0]
  const index = new Map()
  let hash = 0
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const block = world.getBlock(ox + x, oy + y, oz + z)
        const material = block ? blockMaterial(block.name) : null
        if (!material) continue
        const key = block.name
        let i = index.get(key)
        if (i === undefined) {
          if (palette.length >= 255) i = palette.length - 1
          else {
            i = palette.length
            palette.push(material.tint); textures.push(material.tex); flags.push(material.flags)
            names.push(String(block.name).replace(/^minecraft:/, ''))
            index.set(key, i)
          }
        }
        const at = (y * sz + z) * sx + x
        blocks[at] = i
        hash = (hash * 31 + at * 7 + i) | 0
      }
    }
  }
  return {
    origin: { x: ox, y: oy, z: oz },
    size: { x: sx, y: sy, z: sz },
    palette: palette.map(c => c | 0),
    textures,
    names,
    flags,
    blocks: blocks.toString('base64'),
    rev: `${ox},${oy},${oz}:${hash}`
  }
}

// 相手の種類 → 箱の色
function entityKind(entity, category) {
  if (entity.type === 'player') return 'player'
  if (entity.type === 'item') return 'item'
  return category || 'mob'
}

// サーバーのフォーム(ボタンの画面・はい/いいえ・入力欄)を、アプリで出せる形に
function formOf(pending) {
  if (!pending) return null
  const { formButtons, formContent, cleanText: clean } = require('../core/forms')
  const f = pending.form
  return {
    id: pending.id,
    type: f.type, // form(ボタン)・modal(はい/いいえ)・custom_form(入力欄)
    title: clean(f.title),
    content: formContent(f),
    buttons: formButtons(f),
    // 入力欄の形(説明だけ。答えは既定の値で送る)
    elements: Array.isArray(f.content) ? f.content.map(e => ({ type: e.type, text: clean(e.text) })) : []
  }
}

function pose(bot, { radius = 32, category = () => null, isSelf = () => false, manual = false } = {}) {
  const entities = []
  for (const e of bot.entities.values()) {
    if (!e.pos || e.id === bot.runtimeId || (e.type === 'player' && isSelf(e.name))) continue
    const dx = e.pos.x - bot.pos.x
    const dz = e.pos.z - bot.pos.z
    if (dx * dx + dz * dz > radius * radius) continue
    entities.push({
      id: String(e.id), x: e.pos.x, y: e.pos.y, z: e.pos.z, w: e.width || 0.6, h: e.height || 1.8, yaw: e.yaw ?? 0,
      kind: entityKind(e, category(e)), name: e.name || '', tag: e.type === 'player' ? e.name : (e.nametag || '').replace(/§./g, '')
    })
  }
  // ホットバー(9枠の名前と数)・持っている枠・見ているブロック
  const inv = bot.inventory
  const hotbar = inv ? inv.slots.slice(0, 9).map(item => (item?.network_id ? { name: inv.name(item) || '?', count: item.count || 1 } : null)) : []
  const look = bot.raycastBlock?.(4.5)
  return {
    x: bot.pos.x, y: bot.pos.y, z: bot.pos.z, yaw: bot.yaw, pitch: bot.pitch, hp: bot.health ?? null, food: bot.hunger ?? null, manual,
    time: bot.timeOfDay ?? null,
    selected: inv?.selected ?? 0, hotbar, look: look ? { ...look.pos, name: look.name } : null, digging: !!bot.manualDig,
    form: formOf(bot.pendingForm),
    gamemode: bot.gamemode ?? null, creative: !!bot.isCreative?.(), flying: !!bot.flying, mayFly: !!bot.mayFly, windowOpen: !!(inv?.window && inv.window.type !== 'inventory'), entities
  }
}

module.exports = { blockColor, blockMaterial, TILES: T, snapshot, pose, formOf }
