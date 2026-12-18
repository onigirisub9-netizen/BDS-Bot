'use strict'
// スクリプトの runCommand で使うコマンド(@a・@s などの選び方つき)
//   ここに無いコマンドは、ふつうのコマンド(/give・/tp・/summon など)に回す
const { tokens } = require('./tokens')

function run(host, who, line) {
  const g = host.game
  const mc = host.mc
  const [name0, ...args] = tokens(line)
  const name = String(name0 || '').toLowerCase().replace(/^minecraft:/, '')
  const self = who || null
  const sel = s => mc.select(self, s)
  const ok = (n = 1) => ({ successCount: n })
  const pos = (a, b, c) => { const base = self?.pos || g.world.spawn; const f = (v, o) => (String(v).startsWith('~') ? o + (Number(String(v).slice(1)) || 0) : String(v).startsWith('^') ? o : Number(v)); return { x: f(a, base.x), y: f(b, base.y), z: f(c, base.z) } }
  switch (name) {
    case 'tellraw': { const list = sel(args[0]); let msg; try { msg = mc.rawText(JSON.parse(args.slice(1).join(' '))) } catch (_) { msg = args.slice(1).join(' ') } for (const p of list) p.sendMessage?.(msg); return ok(list.length) }
    case 'title': case 'titleraw': {
      const list = sel(args[0]); const kind = String(args[1] || '').toLowerCase()
      let text = args.slice(2).join(' ')
      if (name === 'titleraw') { try { text = mc.rawText(JSON.parse(text)) } catch (_) {} }
      for (const p of list) { const d = p.onScreenDisplay; if (!d) continue; if (kind === 'actionbar') d.setActionBar(text); else if (kind === 'subtitle') d.updateSubtitle(text); else if (kind === 'clear' || kind === 'reset') d.clearTitle(); else if (kind === 'title') d.setTitle(text) }
      return ok(list.length)
    }
    case 'tag': { const list = sel(args[0]); const op = args[1]; for (const e of list) { if (op === 'add') e.addTag(args[2]); else if (op === 'remove') e.removeTag(args[2]) } return ok(list.length) }
    case 'scoreboard': {
      const sb = mc.world.scoreboard
      if (args[0] === 'objectives') { if (args[1] === 'add') { try { sb.addObjective(args[2], args.slice(4).join(' ') || args[2]) } catch (_) {} } else if (args[1] === 'remove') sb.removeObjective(args[2]); else if (args[1] === 'setdisplay') {} return ok() }
      if (args[0] === 'players') {
        const op = args[1], targets = String(args[2]).startsWith('@') ? sel(args[2]) : [args[2]], obj = sb.getObjective(args[3]), v = Number(args[4]) || 0
        if (!obj) return { successCount: 0 }
        for (const t of targets) { if (op === 'set') obj.setScore(t, v); else if (op === 'add') obj.addScore(t, v); else if (op === 'remove') obj.addScore(t, -v); else if (op === 'reset') obj.removeParticipant(t) }
        return ok(targets.length)
      }
      return ok(0)
    }
    case 'execute': return execute(host, who, args)
    case 'scriptevent': host.fire('after', 'scriptEventReceive', { id: args[0], message: args.slice(1).join(' '), sourceEntity: self ? mc.wrapEntity(self) : undefined, sourceType: self ? 'Entity' : 'Server' }); return ok()
    case 'effect': { const list = sel(args[0]); if (args[1] === 'clear') { for (const e of list) for (const ef of e.getEffects()) e.removeEffect(ef.typeId) } else for (const e of list) e.addEffect(args[1], (Number(args[2]) || 30) * 20, { amplifier: Number(args[3]) || 0, showParticles: args[4] !== 'true' }); return ok(list.length) }
    case 'playsound': { const list = args[1] ? sel(args[1]) : [...g.players.values()].map(mc.wrapEntity); for (const p of list) p.playSound?.(args[0], { volume: Number(args[5]) || 1, pitch: Number(args[6]) || 1 }); return ok(list.length) }
    case 'particle': case 'controlscheme': case 'aimassist': case 'clearspawnpoint': case 'spawnpoint': case 'mobevent': case 'camerashake': case 'camera': case 'inputpermission': case 'fog': case 'music': case 'stopsound': case 'gamerule': case 'structure': case 'function': case 'enchant': case 'xp': case 'weather': case 'tickingarea': case 'dialogue': case 'ride': case 'hud': case 'event': case 'damage': case 'replaceitem': case 'loot': case 'spreadplayers': case 'difficulty': case 'alwaysday': case 'daylock':
      if (name === 'damage') { const list = sel(args[0]); for (const e of list) e.applyDamage(Number(args[1]) || 0); return ok(list.length) }
      if (name === 'gamerule' && args[0]) { mc.world.gameRules[args[0]] = args[1] === 'true' ? true : args[1] === 'false' ? false : Number(args[1]); return ok() }
      host.warnOnce('cmd:' + name, '/' + name + ' は、スクリプトからはまだ何もしません')
      return ok(0)
    case 'kill': { const list = args[0] ? sel(args[0]) : self ? [mc.wrapEntity(self)] : []; for (const e of list) e.kill(); return ok(list.length) }
    case 'tp': case 'teleport': {
      if (args.length >= 4 && String(args[0]).startsWith('@') || (args.length === 4)) { const list = sel(args[0]); const p = pos(args[1], args[2], args[3]); for (const e of list) e.teleport(p); return ok(list.length) }
      if (args.length === 3) { if (self) mc.wrapEntity(self).teleport(pos(args[0], args[1], args[2])); return ok() }
      if (args.length === 2) { const a = sel(args[0]), b = sel(args[1])[0]; if (b) for (const e of a) e.teleport(b.location); return ok(a.length) }
      break
    }
    case 'give': { const list = sel(args[0]); for (const e of list) { try { e.getComponent?.('inventory')?.container.addItem(new mc.ItemStack(args[1], Number(args[2]) || 1)) } catch (_) {} } return ok(list.length) }
    case 'clear': { const list = args[0] ? sel(args[0]) : self ? [mc.wrapEntity(self)] : []; for (const e of list) { const c = e.getComponent?.('inventory')?.container; if (!c) continue; if (!args[1]) c.clearAll(); else for (let i = 0; i < c.size; i++) if (c.getItem(i)?.typeId === (args[1].includes(':') ? args[1] : 'minecraft:' + args[1])) c.setItem(i) } return ok(list.length) }
    case 'say': g.message('[' + (self?.name || 'Script') + '] ' + args.join(' ')); return ok()
    case 'setblock': { const p = pos(args[0], args[1], args[2]); try { mc.world.getDimension('overworld').setBlockType(p, args[3]); return ok() } catch (_) { return ok(0) } }
    case 'fill': { const a = pos(args[0], args[1], args[2]), b = pos(args[3], args[4], args[5]); try { mc.world.getDimension('overworld').fillBlocks({ from: a, to: b }, args[6]); return ok() } catch (_) { return ok(0) } }
    case 'summon': { const p = args[1] ? pos(args[1], args[2], args[3]) : self?.pos || g.world.spawn; try { mc.world.getDimension('overworld').spawnEntity(args[0], p); return ok() } catch (_) { return ok(0) } }
    case 'gamemode': { const list = args[1] ? sel(args[1]) : self ? [mc.wrapEntity(self)] : []; for (const e of list) e.setGameMode?.(args[0]); return ok(list.length) }
    case 'time': if (args[0] === 'set') { const v = { day: 1000, noon: 6000, night: 13000, midnight: 18000, sunrise: 23000, sunset: 12000 }[args[1]] ?? Number(args[1]); mc.world.setTimeOfDay(v); return ok() } if (args[0] === 'add') { g.world.time += Number(args[1]) || 0; return ok() } break
  }
  // (残りは、ふつうのコマンドとして動かす。サーバーの画面から打ったのと同じ扱い)
  const { runCommand, consoleSender, COMMANDS } = require('../commands')
  if (!COMMANDS[name]) { host.warnOnce('cmd:' + name, '/' + name + ' はありません(スクリプトから)'); return { successCount: 0 } }
  const sender = self && !self.console ? self : consoleSender(g)
  const quiet = { ...sender, __proto__: Object.getPrototypeOf(sender), tell: () => {}, op: true }
  try { COMMANDS[name].run(self && self.isPlayerObject ? self : quiet, args) } catch (e) { return { successCount: 0 } }
  return { successCount: 1 }
}

// execute as <sel> at <sel> positioned x y z if/unless entity <sel> run <cmd>(よく使う形だけ)
function execute(host, who, args) {
  const mc = host.mc
  let subjects = [who]
  let i = 0
  let total = 0
  while (i < args.length) {
    const k = args[i]
    if (k === 'as') { subjects = subjects.flatMap(s => mc.select(s, args[i + 1]).map(e => e._p)); i += 2 }
    else if (k === 'at') { const at = subjects.flatMap(s => mc.select(s, args[i + 1]).map(e => e._p)); subjects = at.length ? subjects.map(s => (s ? Object.create(s, { pos: { value: at[0].pos } }) : { pos: at[0].pos })) : []; i += 2 }
    else if (k === 'positioned') { if (args[i + 1] === 'as') { i += 3; continue } const base = subjects[0]?.pos || host.game.world.spawn; const f = (v, o) => (String(v).startsWith('~') ? o + (Number(String(v).slice(1)) || 0) : Number(v)); const p = { x: f(args[i + 1], base.x), y: f(args[i + 2], base.y), z: f(args[i + 3], base.z) }; subjects = subjects.map(s => (s ? Object.create(s, { pos: { value: p } }) : { pos: p })); i += 4 }
    else if (k === 'if' || k === 'unless') {
      const want = k === 'if'
      if (args[i + 1] === 'entity') { subjects = subjects.filter(s => (mc.select(s, args[i + 2]).length > 0) === want); i += 3 }
      else if (args[i + 1] === 'block') { const base = subjects[0]?.pos || host.game.world.spawn; const f = (v, o) => (String(v).startsWith('~') ? o + (Number(String(v).slice(1)) || 0) : Number(v)); const b = mc.wrapBlock(f(args[i + 2], base.x), f(args[i + 3], base.y), f(args[i + 4], base.z)); const id = args[i + 5].includes(':') ? args[i + 5] : 'minecraft:' + args[i + 5]; if ((b.typeId === id) !== want) subjects = []; i += 6 }
      else if (args[i + 1] === 'score') { i += 5; if (args[i - 1] === 'matches') i += 1 }
      else i += 2
    }
    else if (k === 'anchored' || k === 'rotated' || k === 'facing' || k === 'align' || k === 'in') { i += k === 'rotated' || k === 'facing' ? 3 : 2 }
    else if (k === 'run') { const rest = args.slice(i + 1).join(' '); for (const s of subjects) total += run(host, s && s.isPlayerObject ? s : s, rest).successCount || 0; return { successCount: total } }
    else i++
  }
  return { successCount: 0 }
}

module.exports = { run }
