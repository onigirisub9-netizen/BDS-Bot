// ============================================================
// コマンド(/help など)。OP だけが使えるものには op: true
// ============================================================

const { makeItem } = require('./inventory')

const GAMEMODES = { s: 'survival', survival: 'survival', 0: 'survival', c: 'creative', creative: 'creative', 1: 'creative', a: 'adventure', adventure: 'adventure', 2: 'adventure', sp: 'spectator', spectator: 'spectator', 6: 'spectator' }

const COMMANDS = {
  help: { desc: 'コマンドの一覧', run(p) { for (const [name, c] of Object.entries(COMMANDS)) if (!c.op || p.game.opOf(p)) p.tell('§e/' + name + (c.usage ? ' ' + c.usage : '') + '§7 - ' + c.desc) } },
  list: { desc: '入っている人', run(p) { const names = [...p.game.players.values()].map(x => x.name); p.tell('§a' + names.length + '/' + p.game.config.maxPlayers + ' 人: §f' + names.join(', ')) } },
  me: { desc: '動作を言う', usage: '<文>', run(p, args) { p.game.message('* ' + p.name + ' ' + args.join(' ')) } },
  tell: { desc: '1人だけに話す', usage: '<名前> <文>', run(p, [who, ...rest]) { const t = findPlayer(p, who); if (!t) return p.tell('§c' + (who || '名前') + ' はいません'); t.tell('§7' + p.name + ' からのささやき: ' + rest.join(' ')); p.tell('§7' + t.name + ' へ: ' + rest.join(' ')) } },
  seed: { desc: 'ワールドのシード', run(p) { p.tell('シード: §a' + p.game.world.seed) } },
  spawn: {
    desc: '出現地点に戻る', usage: '[名前(OP だけ)]',
    run(p, [who]) {
      const s = p.game.world.spawn
      const t = who ? findPlayer(p, who) : p
      if (who && !p.game.opOf(p)) return p.tell('§cほかの人を動かせるのは OP だけです')
      if (!t || t.console) return p.tell('§c' + (who || '名前') + ' はいません')
      t.teleport({ x: s.x + 0.5, y: s.y, z: s.z + 0.5 })
      t.tell('§a出現地点に戻りました')
      if (t !== p) p.tell('§a' + t.name + ' を出現地点に戻しました')
    }
  },
  pos: { desc: '今の場所', run(p) { p.tell('今の場所: §a' + [p.pos.x, p.pos.y, p.pos.z].map(v => Math.floor(v)).join(', ')) } },
  gamemode: {
    op: true, desc: 'ゲームモードを変える', usage: '<survival|creative|adventure|spectator> [名前]',
    run(p, [mode, who]) {
      const m = GAMEMODES[String(mode).toLowerCase()]
      if (!m) return p.tell('§c使い方: /gamemode <survival|creative|adventure|spectator> [名前]')
      const t = who ? findPlayer(p, who) : p
      if (!t || t.console) return p.tell('§c' + (who || '名前') + ' はいません(サーバーの画面からは名前を付けてください)')
      t.setGamemode(m)
      t.tell('§aゲームモードを ' + m + ' にしました')
      if (t !== p) p.tell('§a' + t.name + ' を ' + m + ' にしました')
    }
  },
  tp: {
    op: true, desc: '移動する', usage: '<x> <y> <z> | <名前> | <名前> <名前>',
    run(p, args) {
      const num = (v, base) => {
        const s = String(v)
        if (!s.startsWith('~')) return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
        const rest = s.slice(1)
        return rest === '' ? base : /^-?\d+(\.\d+)?$/.test(rest) ? base + Number(rest) : NaN
      }
      if (args.length > 4) return p.tell('§c使い方: /tp <x> <y> <z> か /tp <名前> <x> <y> <z>')
      if (args.length >= 3) {
        const t = args.length === 4 ? findPlayer(p, args[0]) : p
        if (!t) return p.tell('§cその人はいません')
        const [x, y, z] = args.slice(-3)
        const to = { x: num(x, t.pos.x), y: num(y, t.pos.y), z: num(z, t.pos.z) }
        if (![to.x, to.y, to.z].every(Number.isFinite) || Math.abs(to.x) > 3e7 || Math.abs(to.z) > 3e7 || to.y < -64 || to.y > 1000) return p.tell('§c座標が読めません')
        if (t.console) return p.tell('§cサーバーの画面からは、人の名前を付けてください: tp <名前> <x> <y> <z>')
        t.teleport(to)
        return p.tell('§a' + t.name + ' を ' + [to.x, to.y, to.z].map(v => v.toFixed(1)).join(', ') + ' に移しました')
      }
      if (args.length === 1 || args.length === 2) {
        const from = args.length === 2 ? findPlayer(p, args[0]) : p
        const to = findPlayer(p, args[args.length - 1])
        if (!from || !to || from.console) return p.tell('§cその人はいません')
        from.teleport(to.pos)
        return p.tell('§a' + from.name + ' を ' + to.name + ' の所に移しました')
      }
      p.tell('§c使い方: /tp <x> <y> <z> か /tp <名前>')
    }
  },
  teleport: { op: true, desc: '/tp と同じ', usage: '...', run(p, a) { COMMANDS.tp.run(p, a) } },
  time: {
    op: true, desc: '時刻を変える', usage: 'set <day|noon|night|midnight|数> | add <数>',
    run(p, [mode, value]) {
      const g = p.game
      const named = { day: 1000, noon: 6000, sunset: 12000, night: 13000, midnight: 18000, sunrise: 23000 }
      const v = named[value] ?? Number(value)
      if (mode === 'query') return p.tell('時刻: ' + Math.floor(g.world.time % 24000))
      if (!Number.isFinite(v)) return p.tell('§c使い方: /time set day')
      if (mode === 'add') g.world.time += v
      else g.world.time = Math.floor(g.world.time / 24000) * 24000 + v
      g.broadcast('set_time', { time: g.world.time | 0 })
      p.tell('§a時刻を ' + Math.floor(g.world.time % 24000) + ' にしました')
    }
  },
  give: {
    op: true, desc: 'アイテムを渡す', usage: '<名前> <アイテム> [数]',
    run(p, [who, itemName, count]) {
      const t = findPlayer(p, who)
      if (!t) return p.tell('§c' + (who || '名前') + ' はいません(使い方: /give <名前> <アイテム> [数])')
      const name = String(itemName || '').replace(/^minecraft:/, '')
      const n = Math.max(1, Math.min(64 * 36, Math.floor(Number(count)) || 1))
      const item = makeItem(p.r, name, n)
      if (!item) return p.tell('§cアイテム ' + name + ' はありません')
      const changed = []
      const left = t.inventory.add(item, changed)
      t.sendSlots(changed)
      if (left > 0) p.tell('§e入りきらなかった ' + left + ' 個は渡せませんでした')
      p.tell('§a' + t.name + ' に ' + name + ' を ' + (n - left) + ' 個渡しました')
    }
  },
  summon: {
    op: true, desc: 'モブを出す', usage: '<種類> [x y z]',
    run(p, [type, x, y, z]) {
      const g = p.game
      const kinds = Object.keys(g.mobs.types)
      if (!type) return p.tell('§c使い方: /summon <種類> [x y z]  種類: ' + kinds.join(' '))
      const num = (v, base) => (v == null ? base : String(v).startsWith('~') ? base + (Number(String(v).slice(1)) || 0) : Number(v))
      const pos = { x: num(x, p.pos.x), y: num(y, p.pos.y), z: num(z, p.pos.z) }
      if (![pos.x, pos.y, pos.z].every(Number.isFinite)) return p.tell('§c座標が読めません')
      try { const m = g.mobs.spawn(type, pos); p.tell(m ? '§a' + m.name + ' を出しました' : '§eプラグインに止められました') } catch (e) { p.tell('§c' + e.message + '(種類: ' + kinds.join(' ') + ')') }
    }
  },
  mobs: {
    op: true, desc: 'モブの数を見る・全部消す・出す/出さない', usage: '[clear|on|off]',
    run(p, [what]) {
      const g = p.game
      if (what === 'clear') { const n = g.mobs.mobs.size; for (const m of [...g.mobs.mobs.values()]) g.mobs.remove(m); return p.tell('§aモブを ' + n + ' 匹消しました') }
      if (what === 'on' || what === 'off') { g.config.mobs = what === 'on'; g.emit('config', { mobs: g.config.mobs }); return p.tell('§aモブを' + (what === 'on' ? '出す' : '出さない') + 'ようにしました') }
      const by = {}
      for (const m of g.mobs.mobs.values()) by[m.name] = (by[m.name] || 0) + 1
      p.tell('§aモブ ' + g.mobs.mobs.size + ' 匹' + (Object.keys(by).length ? ': ' + Object.entries(by).map(([k, v]) => k + ' ' + v).join('・') : ''))
    }
  },
  clear: { op: true, desc: '持ち物を空にする', usage: '[名前]', run(p, [who]) { const t = who ? findPlayer(p, who) : p; if (!t || t.console) return p.tell('§cいません'); t.inventory.inv.fill(null); t.inventory.armor.fill(null); t.inventory.offhand[0] = null; t.sendInventory(); p.tell('§a' + t.name + ' の持ち物を空にしました') } },
  kill: { op: true, desc: '倒す', usage: '[名前]', run(p, [who]) { const t = who ? findPlayer(p, who) : p; if (!t || t.console) return p.tell('§cいません'); const mode = t.gamemode; t.gamemode = 'survival'; t.damage(1000, 'は倒された'); t.gamemode = mode } },
  setworldspawn: { op: true, desc: '出現地点を今の場所にする', run(p) { const w = p.game.world; w.level.spawn = { x: Math.floor(p.pos.x), y: Math.floor(p.pos.y), z: Math.floor(p.pos.z) }; w.saveLevel(); p.tell('§a出現地点を ' + Object.values(w.level.spawn).join(', ') + ' にしました') } },
  say: { op: true, desc: '全員に知らせる', usage: '<文>', run(p, args) { p.game.message('§d[' + p.name + '] ' + args.join(' ')) } },  kick: { op: true, desc: '追い出す', usage: '<名前> [理由]', run(p, [who, ...why]) { const t = findPlayer(p, who); if (!t) return p.tell('§c' + (who || '名前') + ' はいません(使い方: /kick <名前> [理由])'); t.kick(why.join(' ') || '追い出されました'); p.tell('§a' + t.name + ' を追い出しました') } },
  op: { op: true, desc: 'OP にする', usage: '<名前>', run(p, [who]) { if (!who) return p.tell('§c使い方: /op <名前>'); const g = p.game; const online = [...g.players.values()].find(x => x.name.toLowerCase() === who.toLowerCase()); who = online?.name || who; if (!g.isOp(who)) g.config.ops.push(who); g.emit('config', { op: who }); const t = online; if (t) { t.op = g.opOf(t); t.sendAbilities(); t.send('available_commands', commandList(t)); t.tell(t.op ? '§aOP になりました' : '§eOP の一覧に入れました(アカウントなしで入っているので、Xbox で入り直すと OP になります)') } p.tell('§a' + who + ' を OP の一覧に入れました') } },
  deop: { op: true, desc: 'OP を外す', usage: '<名前>', run(p, [who]) { if (!who) return p.tell('§c使い方: /deop <名前>'); const g = p.game; g.config.ops = g.config.ops.filter(o => o.toLowerCase() !== who.toLowerCase()); g.emit('config', { deop: who }); const t = [...g.players.values()].find(x => x.name.toLowerCase() === who.toLowerCase()); if (t) { t.op = false; t.sendAbilities(); t.send('available_commands', commandList(t)) } p.tell('§a' + who + ' の OP を外しました') } },
  setblock: {
    op: true, desc: 'ブロックを置く', usage: '<x> <y> <z> <ブロック>',
    run(p, [x, y, z, name]) {
      const num = (v, base) => (String(v).startsWith('~') ? Math.floor(base) + (Number(String(v).slice(1)) || 0) : Math.floor(Number(v)))
      const pos = { x: num(x, p.pos.x), y: num(y, p.pos.y), z: num(z, p.pos.z) }
      const hash = p.r.block(String(name || ''))
      if (hash === undefined || ![pos.x, pos.y, pos.z].every(Number.isInteger) || Math.abs(pos.x) > 3e7 || Math.abs(pos.z) > 3e7 || pos.y < -64 || pos.y > 319) return p.tell('§c使い方: /setblock ~ ~ ~ stone(座標はワールドの中)')
      p.game.setBlock(pos.x, pos.y, pos.z, hash)
      p.tell('§aブロックを置きました')
    }
  },
  plugins: { desc: 'プラグインの一覧', run(p) { const list = p.game.plugins?.list() || []; if (!list.length) return p.tell('プラグインはありません(plugins フォルダに .js を置く)'); for (const x of list) p.tell((x.error ? '§c✗ ' : '§a✓ ') + x.name + (x.error ? '(' + x.error + ')' : x.commands.length ? '§7 /' + x.commands.join(' /') : '')) } },
  reload: { op: true, desc: 'プラグインを読み直す', run(p) { p.game.plugins.reload(); p.tell('§aプラグインを読み直しました(' + p.game.plugins.plugins.length + ' 個)') } },
  save: { op: true, desc: 'すぐ保存する', run(p) { p.tell(p.game.save() ? '§a保存しました' : '§c保存できなかった所があります(サーバーの画面を見てください)') } },
  stop: { op: true, desc: 'サーバーを止める', run(p) { p.game.stop('OP がサーバーを止めました') } }
}

function tokens(line) {
  const out = []
  const re = /"([^"]*)"|(\S+)/g
  let m
  while ((m = re.exec(String(line).trim()))) out.push(m[1] ?? m[2])
  return out
}

// 名前を探す(コマンド用): ちょうど同じ名前を先に。なければ前の方が合う人
function findPlayer(p, who) {
  if (!who) return null
  const lower = String(who).toLowerCase()
  const all = [...(p.game.players?.values?.() || [])]
  const exact = all.find(x => x.name.toLowerCase() === lower)
  if (exact) return exact
  // (前の方だけ合う人は、1人だけのときに選ぶ。2人以上なら選ばない)
  const prefix = all.filter(x => x.name.toLowerCase().startsWith(lower))
  if (prefix.length === 1) return prefix[0]
  if (!all.length) return p.game.playerByName(who) // (テスト用のにせのゲーム)
  return null
}

// サーバーの画面(コンソール・管理画面)から打つときの「人」。OP と同じに扱う
function consoleSender(game) {
  const s = game.world.spawn
  return {
    console: true, name: 'サーバー', game, r: game.registry, pos: { x: s.x, y: s.y, z: s.z },
    tell: text => game.log('  ' + String(text).replace(/§./g, '')),
    teleport() { game.log('  (サーバーの画面からは、人の名前を付けてください: tp <名前> <x> <y> <z>)') },
    setGamemode() {}, sendSlots() {}, sendInventory() {}, inventory: { inv: [], armor: [], offhand: [], add: () => 0 }
  }
}

function runCommand(p, line) {
  const [name, ...args] = tokens(line)
  const cmd = COMMANDS[String(name).toLowerCase()]
  p.game.log('⌨️ ' + p.name + ': /' + line)
  if (p.game.plugins && !p.console && !p.game.plugins.fire('command', p, String(line))) return
  if (!cmd) return p.tell('§c知らないコマンドです: /' + name + '(/help で一覧)')
  if (cmd.op && !p.game.opOf(p)) return p.tell('§cこのコマンドは OP だけが使えます' + (p.game.isOp(p.name) && !p.authed ? '(アカウントなしで入った人は OP になれません)' : ''))
  try { cmd.run(p, args) } catch (e) { p.tell('§cコマンドのエラー: ' + e.message) }
}

// コマンドの一覧(入力欄の候補に出る)。引数は、ゲームモードだけ選べる形にして、あとは自由に書ける文字にする
function commandList(p) {
  const enumValues = ['survival', 'creative', 'adventure', 'spectator', 's', 'c', 'a']
  const flags = { unused: 0, collapse_enum: 0, has_semantic_constraint: 0, as_chained_command: 0, unknown2: 0 }
  const MESSAGE = 68 // 自由な文(BDS の /say と同じ型)
  const command_data = []
  for (const [name, c] of Object.entries(COMMANDS)) {
    const params = []
    if (name === 'gamemode') {
      params.push({ parameter_name: 'gameMode', value_type: 0, enum_type: 'enum', optional: false, options: flags })
      params.push({ parameter_name: 'player', value_type: 'target', enum_type: 'valid', optional: true, options: flags })
    } else if (c.usage) {
      params.push({ parameter_name: c.usage.replace(/[<>[\]]/g, '').slice(0, 30) || 'args', value_type: MESSAGE, enum_type: 'valid', optional: /^\[/.test(c.usage), options: flags })
    }
    command_data.push({ name, description: c.desc, flags: 0, permission_level: c.op ? 'gamedirectors' : 'any', alias: -1, chained_subcommand_offsets: [], overloads: [{ chaining: false, parameters: params }] })
  }
  return {
    values_len: enumValues.length,
    enum_values: enumValues,
    chained_subcommand_values: [],
    suffixes: [],
    enums: [{ name: 'GameMode', values: enumValues.map((_, i) => i) }],
    chained_subcommands: [],
    command_data,
    dynamic_enums: [],
    enum_constraints: []
  }
}

module.exports = { runCommand, commandList, consoleSender, tokens, COMMANDS }
