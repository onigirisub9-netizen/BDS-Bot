// チャットの命令を読む(Minecraft の機能を使わないので、node のテストからも読める: test/addon.js)
//   !bot spawn アリス      … bot を出す(名前は 1〜16 文字)
//   !bot アリス 来て        … その bot に頼む
//   !bot 来て              … 自分の bot 全員に頼む(all と同じ)
//   !bot アリス 掘って 丸太 8

export const COMMANDS = {
  spawn: ['spawn', '出して', 'だして', '出て'],
  remove: ['remove', '消して', 'けして', '帰って', 'かえって'],
  list: ['list', '一覧', 'いちらん'],
  help: ['help', 'ヘルプ', '?', '？'],
  come: ['come', '来て', 'きて'],
  follow: ['follow', 'ついて来て', 'ついてきて', 'ついて'],
  stop: ['stop', '止まって', 'とまって', '止まれ', 'やめて'],
  guard: ['guard', '守って', 'まもって'],
  mine: ['mine', '掘って', 'ほって', '集めて', 'あつめて'],
  drop: ['drop', '渡して', 'わたして', 'ちょうだい'],
  say: ['say', '言って', 'いって'],
  tp: ['tp', '呼ぶ', 'よぶ'],
  status: ['status', '様子', 'ようす'],
  owner: ['owner', 'あげる'],
  members: ['members'],
}
const BY_WORD = new Map()
for (const [cmd, words] of Object.entries(COMMANDS)) for (const w of words) BY_WORD.set(w.toLowerCase(), cmd)

// 名前だけで動く命令(bot の名前が要らない)
const GLOBAL = new Set(['spawn', 'remove', 'list', 'help', 'members'])

export const MAX_NAME = 16
export function validName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= MAX_NAME && /^[\p{L}\p{N}_]+$/u.test(name)
}
// bot の名前に使えない言葉(all と命令の言葉。使うと「!bot all ...」「!bot 来て ...」がその bot を指せない)
export function reservedName(name) {
  return String(name).toLowerCase() === 'all' || BY_WORD.has(String(name).toLowerCase())
}

export function commandOf(word) {
  return BY_WORD.get(String(word || '').toLowerCase()) || null
}

// 「!bot ...」でなければ null。読めないときは { error }
export function parse(text) {
  const m = /^\s*[!！]bot(?:\s+|$)(.*)$/i.exec(String(text || ''))
  if (!m) return null
  const words = m[1].trim().split(/\s+/).filter(Boolean)
  if (!words.length) return { cmd: 'help', target: null, args: [] }
  let cmd = commandOf(words[0])
  let target = null
  let args
  if (cmd) {
    args = words.slice(1)
    if (cmd === 'spawn' || cmd === 'remove') {
      target = args.shift() || null
      if (!target) return { error: cmd === 'spawn' ? '名前を書いてください(例: !bot spawn アリス)' : '名前か all を書いてください(例: !bot remove アリス)' }
      if (cmd === 'spawn' && !validName(target)) return { error: `名前は 1〜${MAX_NAME} 文字の文字・数字・_ だけにしてください` }
      if (cmd === 'spawn' && reservedName(target)) return { error: `「${target}」は命令の言葉なので、bot の名前にできません` }
    } else if (!GLOBAL.has(cmd)) {
      target = 'all'
    }
  } else {
    target = words[0]
    cmd = commandOf(words[1])
    if (!cmd) return { error: words[1] ? `「${words[1]}」という命令は知りません(!bot help で一覧)` : `${target} に何をしてほしいか書いてください(!bot help で一覧)` }
    if (GLOBAL.has(cmd)) return { error: `${cmd} は「!bot ${cmd} 名前」の形で書いてください` }
    args = words.slice(2)
  }
  if (cmd === 'mine') {
    const what = blockMatcher(args[0])
    if (!what) return { error: args[0] ? `「${args[0]}」は掘る物として知りません(例: 丸太・石・土・石炭・鉄・minecraft:sand)` : '何を掘るか書いてください(例: !bot 掘って 丸太 8)' }
    const count = args[1] === undefined ? 8 : Number(args[1])
    if (!Number.isInteger(count) || count < 1 || count > 64) return { error: '数は 1〜64 にしてください' }
    return { cmd, target, args, what, count }
  }
  if (cmd === 'say' && !args.length) return { error: '言うことを書いてください' }
  // (ゲーマータグには空白が入ることがあるので、残り全部を名前にする)
  if (cmd === 'owner') {
    const to = args.join(' ').trim()
    if (!to || to.length > 32) return { error: '渡す相手のプレイヤー名を書いてください(例: !bot アリス owner Steve)' }
    return { cmd, target, args: [to] }
  }
  return { cmd, target, args }
}

// 掘る物の名前 → { label, ids: [...], suffix: [...] }(どちらかに合えば掘る)
const BLOCKS = {
  log: { label: '丸太', words: ['丸太', 'まるた', '木', 'き', 'log', 'wood'], suffix: ['_log', '_stem'] },
  stone: { label: '石', words: ['石', 'いし', 'stone', 'cobblestone', '丸石'], ids: ['minecraft:stone', 'minecraft:cobblestone', 'minecraft:deepslate', 'minecraft:cobbled_deepslate'] },
  dirt: { label: '土', words: ['土', 'つち', 'dirt'], ids: ['minecraft:dirt', 'minecraft:grass_block', 'minecraft:coarse_dirt'] },
  sand: { label: '砂', words: ['砂', 'すな', 'sand'], ids: ['minecraft:sand', 'minecraft:red_sand'] },
  coal: { label: '石炭', words: ['石炭', 'せきたん', 'coal'], ids: ['minecraft:coal_ore', 'minecraft:deepslate_coal_ore'] },
  iron: { label: '鉄', words: ['鉄', 'てつ', 'iron'], ids: ['minecraft:iron_ore', 'minecraft:deepslate_iron_ore'] },
  copper: { label: '銅', words: ['銅', 'どう', 'copper'], ids: ['minecraft:copper_ore', 'minecraft:deepslate_copper_ore'] },
  gold: { label: '金', words: ['金', 'きん', 'gold'], ids: ['minecraft:gold_ore', 'minecraft:deepslate_gold_ore'] },
  diamond: { label: 'ダイヤ', words: ['ダイヤ', 'だいや', 'diamond'], ids: ['minecraft:diamond_ore', 'minecraft:deepslate_diamond_ore'] },
}
export function blockMatcher(word) {
  if (!word) return null
  const w = String(word).toLowerCase()
  for (const b of Object.values(BLOCKS)) if (b.words.includes(w)) return { label: b.label, ids: b.ids || [], suffix: b.suffix || [] }
  // そのままのブロック名(minecraft: は付けても付けなくてもよい)
  if (/^(minecraft:)?[a-z0-9_]+$/.test(w)) {
    const id = w.includes(':') ? w : 'minecraft:' + w
    return { label: id.replace('minecraft:', ''), ids: [id], suffix: [] }
  }
  return null
}
export function matches(what, typeId) {
  return what.ids.includes(typeId) || what.suffix.some(s => typeId.endsWith(s))
}

// 道具の選び方: ブロックに合う道具の種類
export function toolKind(typeId) {
  if (/_log$|_stem$|planks|_wood$/.test(typeId)) return 'axe'
  if (/^minecraft:(dirt|coarse_dirt|rooted_dirt|dirt_path|grass_block|podzol|mycelium|farmland|sand|red_sand|suspicious_sand|gravel|suspicious_gravel|clay|snow|snow_layer|mud|muddy_mangrove_roots|soul_sand|soul_soil|concrete_powder|[a-z_]+_concrete_powder)$/.test(typeId)) return 'shovel'
  return 'pickaxe'
}
const TIERS = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']
// 道具の強さ(大きいほど強い)。種類が違えば -1
export function toolRank(itemId, kind) {
  const m = /^minecraft:([a-z]+)_([a-z]+)$/.exec(itemId || '')
  if (!m || m[2] !== kind) return -1
  const i = TIERS.indexOf(m[1])
  return i < 0 ? -1 : TIERS.length - i
}
export function weaponRank(itemId) {
  const m = /^minecraft:([a-z]+)_(sword|axe)$/.exec(itemId || '')
  if (!m) return -1
  const i = TIERS.indexOf(m[1])
  return i < 0 ? -1 : (TIERS.length - i) * 2 + (m[2] === 'sword' ? 1 : 0)
}

export const FOODS = ['minecraft:cooked_beef', 'minecraft:cooked_porkchop', 'minecraft:cooked_mutton', 'minecraft:cooked_chicken', 'minecraft:cooked_salmon', 'minecraft:cooked_cod', 'minecraft:baked_potato', 'minecraft:bread', 'minecraft:cooked_rabbit', 'minecraft:carrot', 'minecraft:apple', 'minecraft:golden_carrot', 'minecraft:beef', 'minecraft:porkchop', 'minecraft:mutton', 'minecraft:chicken', 'minecraft:potato', 'minecraft:sweet_berries', 'minecraft:melon_slice', 'minecraft:cookie']

export const HELP = [
  '§e!bot spawn 名前§r … bot を出す   §e!bot remove 名前|all§r … 消す   §e!bot list§r … 一覧',
  '§e!bot [名前] 来て / ついて来て / 止まって / 守って§r(名前を省くと自分の bot 全員)',
  '§e!bot [名前] 掘って 丸太|石|土|砂|石炭|鉄|銅|金|ダイヤ|ブロック名 [数]§r … 見えている所から集める',
  '§e!bot [名前] 渡して§r … 持ち物を足元に出す   §e!bot [名前] 言って 文§r   §e!bot [名前] 呼ぶ§r … そばに瞬間移動',
  '§e!bot 名前 様子§r … 体力・空腹・持ち物   §e!bot 名前 owner プレイヤー名§r … 持ち主を変える',
]
