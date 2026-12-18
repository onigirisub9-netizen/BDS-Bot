// ============================================================
// プラグイン(JavaScript)
//   置き場所: <データのフォルダ>/plugins/<名前>.js(または <名前>/index.js)
//   1つのプラグインが、Java 版の人にも統合版の人にも同じように効く。
//
//   module.exports = function (api) {
//     api.on('join', player => player.tell('ようこそ ' + player.name))
//     api.command('hello', { desc: 'あいさつ' }, (player, args) => player.tell('こんにちは'))
//     api.on('blockBreak', (player, block, ev) => { if (block.name === 'diamond_ore') ev.cancel() })
//   }
//
//   できごと: join(player) / leave(player) / chat(player, message, ev) / blockBreak(player, block, ev) /
//            blockPlace(player, block, ev) / death(player, reason) / tick(tickCount) / command(player, line, ev)
//            mobSpawn(mob, ev) / mobHurt(mob, amount, attacker, ev) / mobDeath(mob, killer) / mobExplode(mob, pos)
//   モブ: api.registerMob(名前, { id, name, health, speed, hostile, damage, ranged, explode, burns, drops, spawn, onTick })
//         api.spawnMob(名前, x, y, z) / api.mobs() / api.mobTypes()
//   ev.cancel() で止められる(chat・blockBreak・blockPlace・command)。
//   プラグインのエラーはサーバーを止めない(画面に出して、そのできごとだけ飛ばす)。
// ============================================================

const fs = require('fs')
// 投げられた値を文字にする(throw null でも落ちない)
const errText = e => { try { return e instanceof Error ? (e.message || String(e)) : String(e) } catch { return '(読めないエラー)' } }
// 関数を呼ぶ。async で書かれていても、失敗を拾ってサーバーを落とさない
function safeCall(fn, args, onError) {
  try {
    const ret = fn(...args)
    if (ret && typeof ret.then === 'function') ret.then(undefined, onError)
    return ret
  } catch (e) { onError(e) }
}
const path = require('path')
const Module = require('module')

class PluginManager {
  constructor(game, dir) {
    this.game = game
    this.dir = dir
    this.plugins = [] // { name, file, handlers: Map(event -> [fn]), commands: Set, timers: Set, onDisable }
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true })
    const example = path.join(this.dir, 'README.txt')
    if (!fs.existsSync(example)) fs.writeFileSync(example, EXAMPLE_README)
    for (const entry of fs.readdirSync(this.dir).sort()) {
      if (entry.startsWith('.') || entry.startsWith('_')) continue // (_ で始めると読まない = 止めておける)
      const full = path.join(this.dir, entry)
      let file = null
      try {
        const st = fs.statSync(full)
        if (/\.c?js$/.test(entry) && st.isFile()) file = full
        else if (st.isDirectory() && fs.existsSync(path.join(full, 'index.js'))) file = path.join(full, 'index.js')
      } catch (e) {
        // (リンク切れなど: その1つだけ飛ばす)
        this.game.log('⚠️ プラグイン ' + entry + ' を読めません: ' + errText(e))
        continue
      }
      if (file) this.loadOne(entry.replace(/\.c?js$/, ''), file)
    }
    if (this.plugins.length) this.game.log('🧩 プラグイン ' + this.plugins.length + ' 個: ' + this.plugins.map(p => p.name).join(', '))
  }

  loadOne(name, file) {
    const plugin = { name, file, handlers: new Map(), commands: new Set(), timers: new Set(), onDisable: null, error: null }
    try {
      // (読み直せるように、前に読んだものを忘れる)
      delete require.cache[require.resolve(file)]
      const exported = require(file)
      const api = this.api(plugin)
      const init = typeof exported === 'function' ? exported : exported?.onEnable
      if (typeof init !== 'function') throw new Error('module.exports = function (api) { ... } の形で書いてください')
      let failed = false, failure
      const ret = safeCall(init, [api], e => { failed = true; failure = e })
      if (failed) throw failure instanceof Error ? failure : new Error(errText(failure) || 'エラー')
      if (typeof exported?.onDisable === 'function') plugin.onDisable = exported.onDisable
      if (typeof ret === 'function') plugin.onDisable = ret
      this.plugins.push(plugin)
    } catch (e) {
      plugin.error = errText(e) || 'エラー'
      if (!this.plugins.includes(plugin)) this.plugins.push(plugin)
      this.game.log('⚠️ プラグイン ' + name + ' を読めませんでした: ' + String((e && e.stack) || errText(e)).split('\n').slice(0, 3).join(' / '))
      const err = plugin.error
      this.unload(plugin)
      plugin.error = err
    }
  }

  unload(plugin) {
    if (plugin.onDisable) safeCall(plugin.onDisable, [], e => this.game.log('⚠️ プラグイン ' + plugin.name + ' を止めるときのエラー: ' + errText(e)))
    for (const t of plugin.timers) { clearTimeout(t); clearInterval(t) }
    plugin.timers.clear()
    const { COMMANDS } = require('./commands')
    for (const c of plugin.commands) if (COMMANDS[c]?.plugin === plugin.name) delete COMMANDS[c]
    plugin.commands.clear()
    plugin.handlers.clear()
  }

  reload() {
    for (const p of this.plugins) this.unload(p)
    this.plugins = []
    this.load()
    // (コマンドの一覧が変わったので、入っている人に送り直す)
    for (const p of this.game.players.values()) p.refreshCommands?.()
  }

  // できごとを伝える。だれかが ev.cancel() したら false を返す
  fire(event, ...args) {
    let cancelled = false
    const ev = { cancel() { cancelled = true }, get cancelled() { return cancelled } }
    for (const plugin of this.plugins) {
      for (const fn of plugin.handlers.get(event) || []) {
        // (止める・止めないは、すぐに決めた分だけ使う。async の関数で後から cancel しても間に合わない)
        safeCall(fn, [...args, ev], e => this.game.log('⚠️ プラグイン ' + plugin.name + ' の ' + event + ' でエラー: ' + errText(e)))
      }
    }
    return !cancelled
  }

  has(event) { return this.plugins.some(p => p.handlers.get(event)?.length) }

  list() { return this.plugins.map(p => ({ name: p.name, error: p.error, commands: [...p.commands], events: [...p.handlers.keys()] })) }

  // プラグインに渡す道具
  api(plugin) {
    const game = this.game
    const r = () => game.registry
    const wrap = p => playerApi(game, p)
    const { COMMANDS } = require('./commands')
    return {
      name: plugin.name,
      log: (...a) => game.log('[' + plugin.name + '] ' + a.join(' ')),
      on(event, fn) {
        if (typeof fn !== 'function') throw new Error('on(できごと, 関数)')
        if (!plugin.handlers.has(event)) plugin.handlers.set(event, [])
        // (受け取るのは、包んだプレイヤー)
        plugin.handlers.get(event).push((...args) => fn(...args.map(a => (a && a.isPlayerObject ? wrap(a) : a && a.def && a.game === game && a.type ? require('./mobs').mobApi(game, a) : a))))
      },
      command(name, opts, fn) {
        if (typeof opts === 'function') { fn = opts; opts = {} }
        name = String(name).toLowerCase()
        if (!/^[a-z0-9_-]{1,32}$/.test(name)) throw new Error('コマンドの名前は英数字で: ' + name)
        if (COMMANDS[name] && COMMANDS[name].plugin !== plugin.name) throw new Error('/' + name + ' はもうあります')
        COMMANDS[name] = { desc: String(opts.desc || plugin.name + ' のコマンド'), usage: opts.usage, op: !!opts.op, plugin: plugin.name, run: (p, args) => safeCall(fn, [wrap(p), args], e => { game.log('⚠️ [' + plugin.name + '] /' + name + ': ' + errText(e)); p.tell('§cコマンドのエラー: ' + errText(e)) }) }
        plugin.commands.add(name)
      },
      players: () => [...game.players.values()].map(wrap),
      // モブ: 種類を足す・出す・今いるモブ
      registerMob: (type, def) => { game.mobs.register(type, def || {}); return true },
      spawnMob(type, x, y, z) { const m = game.mobs.spawn(type, { x: Number(x), y: Number(y), z: Number(z) }); return m ? require('./mobs').mobApi(game, m) : null },
      mobs: () => [...game.mobs.mobs.values()].filter(m => m.alive && !m.deadAt).map(m => require('./mobs').mobApi(game, m)),
      mobTypes: () => Object.keys(game.mobs.types),
      player: name => { const p = game.playerByName(name); return p ? wrap(p) : null },
      broadcast: text => game.message(String(text)),
      getBlock(x, y, z) { const h = game.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z)); return { name: r().blockName(h), states: r().blockStates(h) } },
      setBlock(x, y, z, name, states = {}) {
        const h = r().block(String(name), states)
        if (h === undefined) throw new Error('ブロック ' + name + ' はありません')
        return game.setBlock(Math.floor(x), Math.floor(y), Math.floor(z), h)
      },
      get time() { return Math.floor(game.world.time % 24000) },
      setTime(t) { game.world.time = Math.floor(game.world.time / 24000) * 24000 + (Number(t) || 0); game.broadcast('set_time', { time: game.world.time | 0 }) },
      get spawn() { return { ...game.world.spawn } },
      setTimeout(fn, ms) { const t = setTimeout(() => { plugin.timers.delete(t); safeCall(fn, [], e => game.log('⚠️ [' + plugin.name + '] ' + errText(e))) }, ms); plugin.timers.add(t); return t },
      setInterval(fn, ms) { const t = setInterval(() => safeCall(fn, [], e => game.log('⚠️ [' + plugin.name + '] ' + errText(e))), Math.max(50, ms)); plugin.timers.add(t); return t },
      clearTimer(t) { clearTimeout(t); clearInterval(t); plugin.timers.delete(t) },
      // データを残す(plugins/<名前>.data.json)
      load(def = {}) { try { return JSON.parse(fs.readFileSync(path.join(game.plugins.dir, plugin.name + '.data.json'), 'utf8')) } catch { return def } },
      save(data) { fs.writeFileSync(path.join(game.plugins.dir, plugin.name + '.data.json'), JSON.stringify(data, null, 2)) }
    }
  }
}

// プラグインに見せるプレイヤー(中身を直接さわらせない)
function playerApi(game, p) {
  return {
    get name() { return p.name },
    get edition() { return p.edition || 'bedrock' }, // 'java' か 'bedrock'
    get pos() { return { x: p.pos.x, y: p.pos.y, z: p.pos.z } },
    get gamemode() { return p.gamemode },
    get health() { return p.health },
    get op() { return game.opOf(p) },
    get xbox() { return !!p.authed },
    tell: text => p.tell(String(text)),
    kick: why => p.kick(String(why || 'プラグインに追い出されました')),
    teleport: (x, y, z) => p.teleport({ x: Number(x), y: Number(y), z: Number(z) }),
    setGamemode: m => { if (['survival', 'creative', 'adventure', 'spectator'].includes(m)) p.setGamemode(m) },
    give(name, count = 1) {
      const { makeItem } = require('./inventory')
      const n = Math.max(1, Math.min(64 * 36, Math.floor(Number(count)) || 1))
      const item = makeItem(game.registry, String(name).replace(/^minecraft:/, ''), n)
      if (!item) throw new Error('アイテム ' + name + ' はありません')
      const changed = []
      const left = p.inventory.add(item, changed)
      p.sendSlots(changed)
      return n - left // (本当に渡した数)
    },
    damage: n => p.damage(Number(n) || 0, 'は倒された'),
    heal: () => { p.health = 20; p.sendHealth() }
  }
}

const EXAMPLE_README = `このフォルダに .js を置くと、サーバーの起動のとき(と /reload)に読み込みます。
Java 版の人にも統合版の人にも同じように効きます。名前を _ で始めると読みません。

例: welcome.js
---------------------------------------------
module.exports = function (api) {
  api.on('join', player => {
    player.tell('ようこそ ' + player.name + '(' + player.edition + ')')
  })
  api.command('heal', { desc: '体力を戻す', op: true }, player => {
    player.heal()
    player.tell('体力を戻しました')
  })
  api.on('blockBreak', (player, block, ev) => {
    if (block.name === 'bedrock') ev.cancel()
  })
}
---------------------------------------------
できごと: join / leave / chat(player, message, ev) / blockBreak(player, block, ev) /
          blockPlace(player, block, ev) / death(player, reason) / tick(tickCount) / command(player, line, ev)
          mobSpawn(mob, ev) / mobHurt(mob, amount, attacker, ev) / mobDeath(mob, killer) / mobExplode(mob, pos)
モブ: api.registerMob('名前', { id: 'minecraft:wolf', name: 'オオカミ', health: 8, speed: 0.12, hostile: true, damage: 4, spawn: 'night', drops: [['bone', 0, 1]] })
      api.spawnMob('名前', x, y, z) / api.mobs() / api.mobTypes()
      モブ: id type name pos health alive teleport(x,y,z) damage(n) remove()
道具: api.players() api.player(名前) api.broadcast(文) api.getBlock(x,y,z) api.setBlock(x,y,z,名前,状態)
      api.time api.setTime(t) api.spawn api.setTimeout api.setInterval api.load() api.save(データ) api.log(...)
プレイヤー: name edition pos gamemode health op xbox tell(文) kick(理由) teleport(x,y,z) setGamemode(m) give(名前,数) damage(n) heal()
`

module.exports = { PluginManager }
