// ============================================================
// チャットコマンド(2026-11 に整理した)
//
// 持ち主が「!コマンド」で話しかけると、頼み事を聞く(アプリのチャット欄からも同じ)。
//   !help !tell !go !stop !let !come !info !pvp(使い方は下の HELP)
// 時間のかかるもの(!go !come !pvp)は「やること」(todo.js)に並べて1つずつやる。すぐ済むものはすぐやる。
// 引数の型: mess(何語でも。空白は "…")・str・int・selector(@a @p @r @s @e[…]・名前)・xyz(x y z。~ は bot の位置から)・json
// ============================================================

const selector = require('./selector')

// !shape の1手(設計図のしくみで1つずつ置く・消す)。終わったら true
function shapeStep(b) {
  const bp = b.survival.blueprints
  const skills = b.survival.skills
  if (!bp.job) return true
  skills.beginTick()
  if (skills.job) { b.lookAround?.(); return false }
  if (skills.continueDig()) return false
  const act = bp.step()
  if (!bp.job) return true
  act?.run()
  return false
}

const HELP = [
  '<文> チャットで言う(アプリのチャット欄)',
  '!tell <相手:@a/名前> <文> その人に言う',
  '!go <人:@a/名前(1人)> | <x y z> その人がいた所・その座標へ(~ は bot の位置から)',
  '!stop 今の作業もやることも全部やめる',
  '!let <own|ally> <@a/名前 | {"ally":["名前",…]}> 持ち主・仲間を決める',
  '!come [one|inf] 持ち主の所へ行く(inf はついていき続ける)',
  '!info <inv|health|mode|todo|all> まとめて出す',
  '!pvp <相手:@e/名前> [sec|death|kill|inf] [回数] 倒すまで戦う(既定 kill 1)',
  '!cpvp <on|off|surround|status|相手:@e/名前> クリスタルPvPモード切替・指定相手とCPvP戦',
  '!pvplevel <dummy|easy|medium|hard|god|hacker|off> [相手:@e/名前] 練習 bot の強さ(剣だけで戦う。相手を付けると、そのままずっと戦う)',
  '!shape <line|wall|floor|cube|circle|cylinder|sphere|dome|pyramid|cone|slope> <ブロック> [大きさ…] [hollow] [mirror] [x3|x3up|x3front] [gap2] 形でまとめて建てる(bot の前に。例: !shape sphere glass 5 hollow・!shape wall stone,andesite*2 5 3 x3・!shape undo で消す)',
  '!get <物> [数] 材料集めから自分で考えて、その物を手に入れる(例: !get 鉄のツルハシ・!get bucket 2)'
]
const GET_HELP = HELP.find(line => line.startsWith('!get'))

// 日本語の別名は使わない(2026-11 にコマンドを整理した。前の !来て などは消した)
const ALIASES = {}

// 物の名前(日本語・英語) -> 持ち物から探す条件
const ITEMS = {
  木: name => /_log$/.test(name), 丸太: name => /_log$/.test(name), wood: name => /_log$/.test(name),
  板: name => name.endsWith('_planks'), 板材: name => name.endsWith('_planks'),
  石: name => name === 'cobblestone', 丸石: name => name === 'cobblestone', stone: name => name === 'cobblestone',
  鉄: name => name === 'iron_ingot' || name === 'raw_iron', iron: name => name === 'iron_ingot' || name === 'raw_iron',
  石炭: name => name === 'coal' || name === 'charcoal', coal: name => name === 'coal' || name === 'charcoal',
  ダイヤ: name => name === 'diamond', diamond: name => name === 'diamond',
  土: name => name === 'dirt', 棒: name => name === 'stick',
  食べ物: name => /^(cooked_|baked_potato|bread|apple|golden_carrot)/.test(name),
  肉: name => /^(cooked_)?(beef|porkchop|chicken|mutton|rabbit)$/.test(name),
  たいまつ: name => name === 'torch'
}

// !集めて の種類
const GATHER = {
  木: 'wood', 丸太: 'wood', wood: 'wood', 石: 'stone', 丸石: 'stone', stone: 'stone',
  鉄: 'iron', iron: 'iron', 石炭: 'coal', coal: 'coal', ダイヤ: 'diamond', diamond: 'diamond', ダイヤモンド: 'diamond', ダイアモンド: 'diamond',
  食べ物: 'food', 肉: 'food', food: 'food'
}

// !作って の名前
const CRAFT_NAMES = {
  ツルハシ: 'iron_pickaxe', 剣: 'iron_sword', 斧: 'stone_axe', かまど: 'furnace', チェスト: 'chest',
  作業台: 'crafting_table', ベッド: 'bed', たいまつ: 'torch'
}

// !mine のブロック名 → そのブロックか(日本語の呼び方と、英語の名前の一部)
const MINE_WORDS = {
  ダイヤ: /(^|_)diamond_ore$/, ダイヤモンド: /(^|_)diamond_ore$/, 鉄: /(^|_)iron_ore$/, 石炭: /(^|_)coal_ore$/, 金: /(^|_)gold_ore$/,
  銅: /(^|_)copper_ore$/, エメラルド: /(^|_)emerald_ore$/, ラピス: /(^|_)lapis_ore$/, レッドストーン: /(^|_)redstone_ore$/,
  石: /^(stone|cobblestone|deepslate)$/, 木: /_log$/, 原木: /_log$/, 土: /^(dirt|grass_block)$/, 砂: /^sand$/,
  黒曜石: /^obsidian$/, ネザライト: /^ancient_debris$/, 古代の残骸: /^ancient_debris$/, クォーツ: /quartz_ore$/
}
function mineMatcher(word) {
  if (MINE_WORDS[word]) return name => MINE_WORDS[word].test(name)
  const w = word.toLowerCase().replace(/^minecraft:/, '')
  return name => name === w || name.includes(w)
}

// コマンドの言葉を分ける。"…" でくくると、空白を含めて1つ(!say "hello world"・!tell "Some Name" やあ)
function splitArgs(text) {
  const out = []
  for (const m of String(text).matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2])
  return out
}

// !const で決めた地点(<名前>.places.json に残す。!go 名前 で使う)
function placesFile(bot) {
  return require('../paths').root(String(bot.username || 'bot').toLowerCase() + '.places.json')
}
function loadPlaces(bot) {
  try { return JSON.parse(require('fs').readFileSync(placesFile(bot), 'utf8')) } catch (_) { return {} }
}
function savePlaces(bot, places) {
  try { require('fs').writeFileSync(placesFile(bot), JSON.stringify(places, null, 1)) } catch (_) {}
}
// 座標: "0,0,0" / "0 0 0" / "x z"。~ は bot の今の位置から
function parseCoords(args, base) {
  const parts = args.join(' ').split(/[\s,]+/).filter(Boolean)
  if (parts.length < 2 || parts.length > 3 || !parts.every(t => /^~?-?\d*\.?\d*$/.test(t))) return null
  const rel = (t, b) => (/^~/.test(t) ? b + (Number(t.slice(1)) || 0) : Number(t))
  const nums = parts.length === 3 ? [rel(parts[0], base.x), rel(parts[1], base.y), rel(parts[2], base.z)] : [rel(parts[0], base.x), rel(parts[1], base.z)]
  if (!nums.every(Number.isFinite)) return null
  return nums.length === 3 ? { x: nums[0], y: nums[1], z: nums[2] } : { x: nums[0], z: nums[1] }
}

// ---- 引数の型 ----
// xyz: 3つの数(~ は bot の今の位置から。小数でもよい)
const COORD = /^~?-?\d*\.?\d*$/
function parseXyz(tokens, base) {
  if (tokens.length !== 3 || !tokens.every(t => COORD.test(t) && t !== '' && t !== '-')) return null
  const out = ['x', 'y', 'z'].map((axis, i) => (tokens[i].startsWith('~') ? base[axis] + (Number(tokens[i].slice(1)) || 0) : Number(tokens[i])))
  return out.every(Number.isFinite) ? { x: out[0], y: out[1], z: out[2] } : null
}
// JSON の引数({ … }。空白を含むので、コマンドの残りをそのまま読む)
function parseJson(text) {
  try { return JSON.parse(String(text).trim()) } catch (_) { return undefined }
}
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`

class Commands {
  constructor(bot) {
    this.bot = bot
  }

  // 処理したら true
  handle(sender, message) {
    const bot = this.bot
    const text = message.trim()
    if (!text.startsWith('!')) return false
    const [rawCommand = '', ...args] = splitArgs(text.slice(1))
    const rest = text.slice(1).trim().slice(rawCommand.length).trim() // コマンドの名前より後ろ(そのまま)
    const command = rawCommand.toLowerCase()
    const usage = line => (bot.say(`使い方: ${line}`), true)

    switch (command) {
      // !help: 使えるコマンドの一覧
      case 'help': {
        bot.say('コマンドの一覧:\n!help この一覧\n' + HELP.join('\n'))
        return true
      }
      // !tell <target : selector-player> <message : mess>: [1] に [2] と言う(見えていなくても、オンラインならよい)
      case 'tell': {
        const [target, ...words] = args
        if (!target || !words.length) return usage(HELP[1])
        const names = selector.resolve(bot, target, { players: true }).filter(e => !e.self).map(e => e.name)
        if (!names.length) return bot.say(`${target} に当たる人がいません`), true
        const said = words.join(' ')
        for (const name of names) bot.runCommand(`/tell ${/\s/.test(name) ? `"${name}"` : name} ${said}`)
        console.log(`💬 ${names.join(', ')} に言った: ${said}`)
        return true
      }

      // !go <target : selector-player(1人) | xyz : xyz>: 今そのプレイヤーがいる所を覚えて、そこへ / その座標へ
      case 'go': {
        if (!args.length) return usage(HELP[2])
        const base = { x: bot.pos.x, y: bot.pos.y, z: bot.pos.z }
        let at = parseXyz(args, base)
        let label
        if (at) label = null
        else {
          if (args.length !== 1) return usage(HELP[2])
          const found = selector.resolve(bot, args[0], { players: true }).filter(e => !e.self)
          if (found.length > 1) return bot.say(`${args[0]} に ${found.length} 人当たります。1人にしてください(@p・名前など)`), true
          const who = found[0]
          if (!who) return bot.say(`${args[0]} に当たる人がいません`), true
          if (!who.pos) return bot.say(`${who.name} は見えません(違うディメンションか、遠くて位置が分かりません)`), true
          at = { x: who.pos.x, y: who.pos.y, z: who.pos.z }
          label = who.name
        }
        const goal = { x: Math.floor(at.x), y: Math.floor(at.y + 0.01), z: Math.floor(at.z) }
        label = label ? `${label} がいた所(${fmt(goal)})へ行く` : `(${fmt(goal)})へ行く`
        bot.todo.add({
          label,
          by: sender,
          move: true,
          start: b => { b.enabled = true; b.orders.goto = { ...goal, quiet: true } },
          // 着いた: そのブロックの真ん中から2ブロック以内で、地面に立っている(目的地は gotoStep が消さないので、ここで決める)
          step: b => {
            if (!b.orders.goto) return 'たどり着けなかった'
            const d = Math.hypot(goal.x + 0.5 - b.pos.x, goal.y - b.pos.y, goal.z + 0.5 - b.pos.z)
            return d < 2 && b.body?.onGround !== false
          },
          end: b => { b.orders.goto = null; b.path = null }
        })
        return true
      }

      // !stop: 今の作業をログに残して、全部やめる(やることの列も消す)。そのあとは止まったまま
      case 'stop': {
        const doing = bot.mode === 'survival' ? `サバイバル(${bot.survival?.status?.() || '-'})` : bot.mode
        console.log(`⏹️ !stop: 今の作業は「${doing}」${bot.target ? `・狙っていた相手 ${bot.target.name}` : ''}`)
        const { current, cleared } = bot.todo.clear('!stop')
        bot.stopEverything()
        bot.say(`止まりました${current ? `(やっていたこと: ${current}` : '('}${cleared ? `・消したやること ${cleared} 個` : ''}${current || cleared ? ')' : 'やることはありませんでした)'}`)
        return true
      }

      // !let <own | ally> <target : selector | {"ally":["ゲーマータグ", …]}>: 持ち主・仲間を [2] にする
      case 'let': {
        const kind = (args[0] || '').toLowerCase()
        if (!['own', 'ally'].includes(kind) || args.length < 2) return usage(HELP[4])
        const value = rest.slice(args[0].length).trim()
        let names
        if (value.startsWith('{') || value.startsWith('[')) {
          const json = parseJson(value)
          const list = Array.isArray(json) ? json : json?.[kind]
          if (!Array.isArray(list) || !list.every(n => typeof n === 'string')) return bot.say(`JSON は {"${kind}":["名前", …]} の形で書いてください`), true
          names = list
        } else {
          names = selector.resolve(bot, value, { players: true }).filter(e => !e.self).map(e => e.name)
          if (!names.length) return bot.say(`${value} に当たる人がいません`), true
        }
        bot.setRoster(kind, names)
        bot.say(`${kind === 'own' ? '持ち主' : '仲間'}: ${names.length ? names.join(', ') : 'なし'}`)
        return true
      }

      // !come [one | inf]: 持ち主の所へ1回行く / ついていき続ける(!stop まで)
      case 'come': {
        const times = (args[0] || 'one').toLowerCase()
        if (!['one', 'inf'].includes(times)) return usage(HELP[5])
        const owner = bot.findOwner(sender)
        if (!owner) return bot.say('持ち主が見えません(近くに来てください)'), true
        const name = owner.name
        if (times === 'inf') {
          bot.todo.add({
            label: `${name} についていく`,
            by: sender,
            move: true,
            reply: false,
            start: b => { b.enabled = true; b.followName = name },
            step: () => false,
            end: b => { b.followName = null; b.path = null }
          })
        } else {
          let lostAt = 0
          bot.todo.add({
            label: `${name} の所へ行く`,
            by: sender,
            move: true,
            start: b => { b.enabled = true },
            step: b => {
              const p = b.findPlayer(name)
              if (!p) {
                lostAt ||= Date.now()
                return Date.now() - lostAt > 15000 ? `${name} が見えなくなった` : false
              }
              lostAt = 0
              // 着いた: 3ブロック以内で、地面に立っている(積んで跳んだ一瞬に近づいただけでは着いたことにしない)
              if (Math.hypot(p.pos.x - b.pos.x, p.pos.y - b.pos.y, p.pos.z - b.pos.z) < 3 && b.body?.onGround !== false) return true
              // 相手が1ブロック以上動いたときだけ目的地を決め直す(毎回決め直すと、近づけない時間の数え直しになり、
              // 積む・橋を架けるのが遅れる。「目的地へ向かう」のログも毎回出ていた)
              const g = { x: Math.floor(p.pos.x), y: Math.floor(p.pos.y + 0.01), z: Math.floor(p.pos.z), quiet: true }
              const cur = b.orders.goto
              if (!cur || Math.abs(cur.x - g.x) + Math.abs((cur.y ?? g.y) - g.y) + Math.abs(cur.z - g.z) >= 1) b.orders.goto = g
              return false
            },
            end: b => { b.orders.goto = null; b.path = null }
          })
        }
        return true
      }

      // !info <inv | health | mode | todo | all>
      case 'info': {
        const what = (args[0] || '').toLowerCase()
        if (!['inv', 'health', 'mode', 'todo', 'all'].includes(what)) return usage(HELP[6])
        const lines = []
        if (what === 'health' || what === 'all') lines.push(`体力 ${bot.health.toFixed(0)}/20 満腹 ${bot.hunger.toFixed(0)}/20 防具 ${bot.inventory.totalArmor()}`)
        if (what === 'mode' || what === 'all') {
          const pvp = bot.pvp ? `・PvP ${bot.pvp.target}(倒した ${bot.pvp.kills}・やられた ${bot.pvp.deaths})` : ''
          lines.push(`動き方 ${bot.behaviorMode?.() || '-'}・今 ${bot.todo.current?.label || (bot.todo.busy() ? '-' : '止まって待つ')}${pvp}`)
        }
        if (what === 'todo' || what === 'all') {
          const list = bot.todo.labels()
          lines.push(list.length ? `やること: ${list.join(' / ')}` : 'やること: なし')
        }
        if (what === 'inv' || what === 'all') lines.push(`持ち物: ${bot.inventory.summary() || 'なし'}`)
        const chunks = []
        for (const line of lines) for (let i = 0; i < line.length; i += 180) chunks.push(line.slice(i, i + 180))
        chunks.forEach((c, i) => setTimeout(() => bot.say(c), i * 400))
        return true
      }

      // !pvp <target : selector> [sec | death | kill | inf] [int]: 決めた回数(秒・やられた回数・倒した回数)になるまで戦う
      case 'pvp': {
        const [target, untilRaw = 'kill', countRaw = '1'] = args
        const until = untilRaw.toLowerCase()
        if (!target || !selector.isSelector(target) || !['sec', 'death', 'kill', 'inf'].includes(until) || !/^\d{1,9}$/.test(countRaw)) return usage(HELP[7])
        const count = until === 'inf' ? Infinity : Math.max(1, parseInt(countRaw))
        // @p・@r・名前は、今の相手に決める(戦っている間に「いちばん近い人」が変わらないように)。@a・@e は、新しく見えた相手も含める
        const fixed = /^@[pr]/.test(target) || !target.startsWith('@')
          ? selector.resolve(bot, target, { onlyVisible: true }).filter(e => !e.self).map(e => e.id)
          : null
        if (fixed && !fixed.length) return bot.say(`${target} に当たる相手が見えません`), true
        const goal = until === 'inf' ? 'ずっと' : `${until === 'sec' ? `${count}秒` : until === 'kill' ? `${count}回倒す` : `${count}回やられる`}まで`
        let missingSince = 0
        bot.todo.add({
          label: `${target} と戦う(${goal})`,
          by: sender,
          start: b => b.startPvp({ target, fixed, until, count }),
          step: b => {
            const p = b.pvp
            if (!p) return 'PvP が止まった'
            if (until === 'sec' && Date.now() - p.since >= count * 1000) return true
            if (until === 'kill' && p.kills >= count) return true
            if (until === 'death' && p.deaths >= count) return true
            if (b.pvpCandidates().length) missingSince = 0
            else if (!b.dead) {
              missingSince ||= Date.now()
              if (Date.now() - missingSince > 30000) return '相手が30秒見えない'
            }
            return false
          },
          end: b => b.endPvp()
        })
        return true
      }

      // !pvplevel <強さ|off> [相手]: 練習 bot の強さ(PvP 練習アドオンの bot と同じ6段階)
      case 'pvplevel': {
        const name = (args[0] || '').toLowerCase()
        const levels = ['dummy', 'easy', 'medium', 'hard', 'god', 'hacker']
        if (!name) {
          const lv = bot.pvpLevelInfo()
          bot.say(lv ? `練習 bot の強さ: ${lv.name}(${lv.label}・届く距離 ${lv.reach})` : '練習 bot の強さ: off(ふだんの戦い方)')
          return true
        }
        if (![...levels, 'off'].includes(name) || args.length > 2) return usage(HELP[9])
        bot.pvpLevel = name === 'off' ? null : name
        const lv = bot.pvpLevelInfo()
        bot.say(lv ? `練習 bot の強さを ${lv.name}(${lv.label})にしました${lv.reach < (name === 'hacker' ? 3.5 : lv.reach) ? '(このサーバーでは届く距離を 3.0 までにします)' : ''}` : '練習 bot の強さを off にしました(ふだんの戦い方)')
        // (相手を付けたら、そのままずっと戦う)
        if (args[1] && lv) return this.handle(sender, '!pvp ' + args[1] + ' inf')
        return true
      }

      // !get <物> [数]: 材料をたどって、集める・焼く・作るを自分で考えて手に入れる(getter.js)
      case 'get': {
        const amountRaw = args.length > 1 && /^\d{1,4}$/.test(args[args.length - 1]) ? args.pop() : '1'
        const word = args.join(' ')
        const amount = Number(amountRaw)
        if (!word || amount < 1) return usage(GET_HELP)
        const getter = bot.survival.getter
        const item = getter.resolve(word)
        if (!item) return bot.say(`「${word}」という物が分かりません(英語の名前でも書けます。例: iron_pickaxe)`), true
        if (bot.inventory.count(item) >= amount) return bot.say(`${item} は、もう ${bot.inventory.count(item)} 個持っています`), true
        if (!bot.isCreative?.()) {
          const plan = getter.plan(item, amount)
          if (!plan) return bot.say(`${item} の取り方が分かりません(ネザーやエンドの物・モブからだけ取れる物の一部は、まだできません)`), true
        }
        const request = { kind: 'get', item, amount, label: `${item} ${amount}個` }
        bot.todo.add({
          label: `${item} を ${amount} 個手に入れる`,
          request: true, // bot.js が、頼まれた仕事だけを進める
          by: sender,
          start: b => { b.enabled = true; b.survival.request = request; b.say(`${item} を ${amount} 個、手に入れます`) },
          step: b => {
            if (request.result === undefined) {
              if (b.survival.request !== request) return '別の仕事に代わった'
              return false
            }
            if (request.result === true) { b.say(`${item} を手に入れました(${b.inventory.count(item)}個)`); return true }
            b.say(`${item}: ${request.result}`)
            return request.result
          },
          end: b => { if (b.survival.request === request) b.survival.request = null }
        })
        return true
      }

      // !shape <形> <ブロック> [大きさ…] [hollow]: 直線・壁・球などの形で建てる(shapes.js。置き方は設計図と同じ)
      case 'shape': {
        const { parseShape, buildBlocks } = require('./shapes')
        // !shape undo: 最後に建てた形を消す(自分が空いている所に置いて、今もそのままのブロックだけ)
        if (/^(undo|戻す|もどす|消す)$/i.test(args[0] || '')) {
          const last = (bot.shapeHistory || []).pop()
          if (!last) return bot.say('消せる形がありません(bot が起動してから建てた物だけ消せます)'), true
          // 今も自分が置いたままの所だけ、建てる前の物に戻す(空いていた所は空気に。どけた土などは置き直す)
          const creative = bot.isCreative?.()
          const mine = []
          for (const p of last.blocks) {
            const prev = last.before.get(p.x + ',' + p.y + ',' + p.z)
            if (prev === undefined || prev === p.name) continue
            if (bot.survival.world.getBlock(p.x, p.y, p.z)?.name !== p.name) continue
            const name = !creative && /^(grass_block|podzol|mycelium|grass_path)$/.test(prev) ? 'dirt' : prev
            mine.push({ x: p.x, y: p.y, z: p.z, name, force: true })
          }
          if (!mine.length) return bot.say(`「${last.title}」のブロックは、もう残っていません`), true
          const title = `消す: ${last.title}`
          bot.todo.add({
            label: title,
            by: sender,
            start: b => { b.survival.blueprints.startBlocks(title, mine); b.say(`「${last.title}」を消します(${mine.length} ブロック)`) },
            step: b => shapeStep(b),
            end: b => { if (b.survival.blueprints.job?.title === title) b.survival.blueprints.job = null }
          })
          return true
        }
        const spec = parseShape(args)
        if (spec.error) return bot.say(spec.error + '\n使い方: ' + HELP[10]), true
        const built = buildBlocks(spec, bot.pos, bot.yaw)
        if (built.error) return bot.say(built.error), true
        let info = null
        bot.todo.add({
          label: `形を建てる: ${built.title}`,
          by: sender,
          start: b => {
            // 元に戻せるように、建てる前の物を覚えておく(空いていた所は 'air'・読めていない所は覚えない = 戻すときもさわらない)
            const before = new Map()
            for (const p of built.blocks) {
              const h = b.survival.world.getBlock(p.x, p.y, p.z)
              if (h) before.set(p.x + ',' + p.y + ',' + p.z, h.boxes.length === 0 ? 'air' : h.name)
            }
            b.shapeHistory = (b.shapeHistory || []).slice(-4)
            b.shapeHistory.push({ title: built.title, blocks: built.blocks, before })
            info = b.survival.blueprints.startBlocks(built.title, built.blocks)
            const have = Object.keys(info.need).map(n => `${n} ${b.inventory.count(m => m === n)}/${info.need[n]}`).join('・')
            b.say(`「${built.title}」を建てます(${info.count} ブロック${b.isCreative?.() ? '' : `・持っている数: ${have}`})`)
          },
          step: b => shapeStep(b),
          end: b => { if (b.survival.blueprints.job?.title === built.title) b.survival.blueprints.job = null }
        })
        return true
      }

      // !cpvp [on | off | surround [on|off] | status | <target> [sec|death|kill|inf] [count]]
      case 'cpvp': {
        const sub = (args[0] || 'status').toLowerCase()
        if (sub === 'status') {
          const inv = bot.inventory
          const c = inv.count('end_crystal')
          const o = inv.count('obsidian')
          const t = inv.count('totem_of_undying') + (inv.name(inv.offhand) === 'totem_of_undying' ? 1 : 0)
          bot.say(`CPvP=${bot.cpvp.isActive() ? 'ON' : 'OFF'} サラウンド=${bot.cpvp.surroundEnabled ? 'ON' : 'OFF'} (クリスタル=${c} 黒曜石=${o} トーテム=${t})`)
          return true
        }
        if (sub === 'on') {
          // (すでに保存済みなら上書きしない。!cpvp <相手> との組み合わせで、途中の false を覚えてしまわないように)
          if (bot.cpvp.survivalWas === null) bot.cpvp.survivalWas = bot.survival.enabled
          bot.cpvp.enabled = true
          bot.survival.enabled = false
          bot.enabled = true
          bot.setBehavior('auto')
          bot.say('クリスタルPvP(CPvP)モード ON')
          return true
        }
        if (sub === 'off') {
          bot.cpvp.enabled = false
          // (on にする前のサバイバル状態に戻す。off のあと両方 OFF のまま止まっていた)
          if (bot.cpvp.survivalWas !== null) { bot.survival.enabled = bot.cpvp.survivalWas; bot.cpvp.survivalWas = null }
          // 進行中の !cpvp <相手> の対戦も止める(終われば pvp.survivalWas でサバイバルが戻る。こちらを後に、より新しい値で上書きする)
          bot.endPvp()
          bot.say('クリスタルPvP(CPvP)モード OFF')
          return true
        }
        if (sub === 'surround') {
          const val = (args[1] || '').toLowerCase()
          bot.cpvp.surroundEnabled = val === 'off' ? false : val === 'on' ? true : !bot.cpvp.surroundEnabled
          bot.say(`サラウンド: ${bot.cpvp.surroundEnabled ? 'ON' : 'OFF'}`)
          return true
        }
        // ターゲット指定なら CPvP を有効化して !pvp と同じ流れで戦う(有効化は検証後、todo の start で)
        const [target, untilRaw = 'kill', countRaw = '1'] = args
        const until = untilRaw.toLowerCase()
        if (!target || !selector.isSelector(target) || !['sec', 'death', 'kill', 'inf'].includes(until) || !/^\d{1,9}$/.test(countRaw)) return usage(HELP[8])
        const count = until === 'inf' ? Infinity : Math.max(1, parseInt(countRaw))
        const fixed = /^@[pr]/.test(target) || !target.startsWith('@')
          ? selector.resolve(bot, target, { onlyVisible: true }).filter(e => !e.self).map(e => e.id)
          : null
        if (fixed && !fixed.length) return bot.say(`${target} に当たる相手が見えません`), true
        const goal = until === 'inf' ? 'ずっと' : `${until === 'sec' ? `${count}秒` : until === 'kill' ? `${count}回倒す` : `${count}回やられる`}まで`
        let missingSince = 0
        let cpvpWasEnabled = false
        bot.todo.add({
          label: `${target} と CPvP(${goal})`,
          by: sender,
          start: b => { cpvpWasEnabled = b.cpvp.enabled; b.cpvp.enabled = true; b.startPvp({ target, fixed, until, count }) },
          step: b => {
            const p = b.pvp
            if (!p) return 'PvP が止まった'
            if (until === 'sec' && Date.now() - p.since >= count * 1000) return true
            if (until === 'kill' && p.kills >= count) return true
            if (until === 'death' && p.deaths >= count) return true
            if (b.pvpCandidates().length) missingSince = 0
            else if (!b.dead) {
              missingSince ||= Date.now()
              if (Date.now() - missingSince > 30000) return '相手が30秒見えない'
            }
            return false
          },
          // (始める前に CPvP が OFF だったら、この対戦だけの ON だったはず。終わったら戻す。
          //  対戦の途中で !cpvp off が先に OFF にしていたら、それを勝手に ON へ戻さない)
          end: b => { b.endPvp(); if (b.cpvp.enabled) b.cpvp.enabled = cpvpWasEnabled }
        })
        return true
      }

    }

    return false
  }
}

module.exports = { Commands, ALIASES, GATHER, HELP, splitArgs, parseXyz }
