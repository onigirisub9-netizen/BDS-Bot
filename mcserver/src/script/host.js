'use strict'
// ============================================================
// アドオンのスクリプト(Script API: @minecraft/server・@minecraft/server-ui)を動かす
//   - ビヘイビアパックの manifest の script モジュール(entry)から読み込む
//   - 制限はかけない: スクリプトの中から require(Node.js の部品)・process なども使える
//     (信用できるアドオンだけを入れること)
//   - まだ作っていない API は、呼ばれてもサーバーを止めず、ログに1回だけ知らせる
// ============================================================
const vm = require('vm')
const fs = require('fs')
const path = require('path')
const { transform } = require('./esm')

const V = (x, y, z) => ({ x, y, z })
const short = id => String(id || '').replace(/^minecraft:/, '')
const full = id => (String(id || '').includes(':') ? String(id) : 'minecraft:' + id)

class ScriptHost {
  constructor(game) {
    this.game = game
    this.packs = []
    this.warned = new Set()
    this.runs = new Map() // id -> { fn, at, every, job }
    this.nextRun = 1
    this.tickNo = 0
    this.forms = new Map() // player -> Map(formId -> resolve)
    this.nextForm = 1
    this.wrappers = new WeakMap()
    this.store = { world: {}, players: {}, tags: {}, scores: {}, objectives: {} }
    this.storeFile = path.join(game.dataDir, 'scripts-data.json')
    try { this.store = { ...this.store, ...JSON.parse(fs.readFileSync(this.storeFile, 'utf8')) } } catch (_) {}
    this.dirty = false
    this.customComponents = { item: new Map(), block: new Map() }
    this.events = makeEvents()
    this.mc = require('./server-api')(this)
    this.ui = require('./ui-api')(this)
  }

  log(msg) { this.game.log(msg) }
  warnOnce(key, msg) { if (this.warned.has(key)) return; this.warned.add(key); this.log('⚠️ [スクリプト] ' + msg) }
  error(e, where) {
    const s = String((e && e.stack) || e).split('\n').slice(0, 4).join(' / ')
    const key = where + s.slice(0, 120)
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.log('⚠️ [スクリプト] ' + where + ' でエラー: ' + s)
  }
  save() {
    if (!this.dirty) return
    this.dirty = false
    try { fs.writeFileSync(this.storeFile + '.tmp', JSON.stringify(this.store)); fs.renameSync(this.storeFile + '.tmp', this.storeFile) } catch (e) { this.log('⚠️ スクリプトのデータを保存できません: ' + e.message) }
  }

  // ---- 読み込む ----
  async load(addons) {
    const packs = (addons?.packs || []).filter(p => p.kind === 'data' && p.scriptEntry)
    if (!packs.length) return
    // startup(ほかのできごとより前。独自のコマンド・部品をここで登録する)
    for (const p of packs) {
      const t0 = Date.now()
      this.log('📜 スクリプトを読み込み中: ' + p.name)
      try { await this.loadPack(p) } catch (e) { this.error(e, p.name + ' の読み込み') }
      this.log('   (' + p.name + ': ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒・' + (this.modulesLoaded || 0) + ' ファイル)')
    }
    const startup = {
      blockComponentRegistry: { registerCustomComponent: (name, def) => this.customComponents.block.set(name, def) },
      itemComponentRegistry: { registerCustomComponent: (name, def) => this.customComponents.item.set(name, def) },
      customCommandRegistry: {
        registerCommand: (def, cb) => this.registerCommand(def, cb),
        registerEnum: (name, values) => { this.enums = this.enums || {}; this.enums[name] = values }
      }
    }
    this.fire('before', 'startup', startup)
    this.fire('before', 'worldInitialize', startup) // (古い書き方: world.beforeEvents.worldInitialize)
    this.fire('after', 'worldInitialize', { propertyRegistry: { registerEntityTypeDynamicProperties() {}, registerWorldDynamicProperties() {} } })
    this.log('📜 スクリプト ' + packs.length + ' 個: ' + packs.map(p => p.name).join(', '))
    // worldLoad は次の tick に(本物と同じく、ワールドができてから)
    this.loadedAt = this.tickNo
    this.pendingWorldLoad = true
  }

  // 本物の ES モジュール(vm.SourceTextModule。node を --experimental-vm-modules で起動したとき)。循環 import も正しく動く
  async loadPackModules(pack, context) {
    const host = this
    const files = pack.files
    const cache = new Map()
    const root = path.posix.dirname(pack.scriptEntry.replace(/^\.?\//, ''))
    const findFile = (spec, from) => {
      if (spec.startsWith('.') || spec.startsWith('/')) {
        const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)).replace(/^\//, '')
        for (const cand of [p, p + '.js', p + '/index.js']) if (files[cand]) return cand
        return null
      }
      for (const cand of [root + '/' + spec, root + '/' + spec + '.js', root + '/' + spec + '/index.js', spec, spec + '.js']) if (files[cand]) return cand
      return null
    }
    // API の部品(@minecraft/server など)は、使う側が import している名前を全部持つ合成モジュールにする
    const synth = (obj, names, id) => {
      const keys = [...new Set([...Object.keys(obj).filter(k => k !== 'default'), ...names])]
      return new vm.SyntheticModule([...keys, 'default'], function () {
        for (const k of keys) { let v; try { v = obj[k] } catch (_) {} this.setExport(k, v) }
        this.setExport('default', obj)
      }, { context, identifier: id })
    }
    const importedNames = (src, spec) => {
      const out = []
      const esc = spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      for (const m of src.matchAll(new RegExp('import\\s*\\{([^}]*)\\}\\s*from\\s*["\']' + esc + '["\']', 'g'))) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim(); if (/^[\w$]+$/.test(n)) out.push(n) }
      for (const m of src.matchAll(new RegExp('export\\s*\\{([^}]*)\\}\\s*from\\s*["\']' + esc + '["\']', 'g'))) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/)[0].trim(); if (/^[\w$]+$/.test(n)) out.push(n) }
      return out
    }
    const sources = new Map()
    const getModule = (file) => {
      if (cache.has(file)) return cache.get(file)
      const src = files[file].toString('utf8').replace(/^#!.*/, '')
      sources.set(file, src)
      host.modulesLoaded = (host.modulesLoaded || 0) + 1
      const m = new vm.SourceTextModule(src, {
        context, identifier: pack.name + '/' + file,
        initializeImportMeta(meta) { meta.url = 'file:///' + file },
        importModuleDynamically: async spec => { const d = linker(spec, { identifier: pack.name + '/' + file }); if (d.status === 'unlinked') await d.link(linker); if (d.status === 'linked') await d.evaluate(); return d }
      })
      cache.set(file, m)
      return m
    }
    const linker = (spec, ref) => {
      const from = String(ref.identifier).slice(pack.name.length + 1)
      const src = sources.get(from) || ''
      const apis = { '@minecraft/server': host.mc, '@minecraft/server-ui': host.ui }
      if (apis[spec]) return synth(apis[spec], importedNames(src, spec), spec)
      if (spec.startsWith('@minecraft/')) {
        // (まだない部品: 使われる名前ごとに代わりの物を入れる。instanceof でも落ちないように)
        const names = importedNames(src, spec)
        const obj = {}
        for (const n of names) obj[n] = host.mc.__unknown ? host.mc.__unknown(n) : class {}
        host.warnOnce(spec, spec + ' は、まだ動きません(' + names.join(', ') + ')')
        return synth(obj, names, spec)
      }
      const f = findFile(spec, from)
      if (f) return getModule(f)
      // (制限なし: Node.js の部品)
      const req = require(spec.replace(/^node:/, 'node:'))
      return synth(req && typeof req === 'object' ? req : { default: req }, importedNames(src, spec), spec)
    }
    const entry = getModule(pack.scriptEntry.replace(/^\.?\//, ''))
    await entry.link(linker)
    await entry.evaluate()
  }

  async loadPack(pack) {
    const host = this
    const files = pack.files
    const cache = new Map()
    const context = vm.createContext({
      console: {
        log: (...a) => host.log('[' + pack.name + '] ' + a.map(fmt).join(' ')),
        info: (...a) => host.log('[' + pack.name + '] ' + a.map(fmt).join(' ')),
        warn: (...a) => host.log('[' + pack.name + '] ⚠️ ' + a.map(fmt).join(' ')),
        error: (...a) => host.log('[' + pack.name + '] ❌ ' + a.map(fmt).join(' ')),
        debug: () => {}
      },
      // (制限なし: Node.js の部品も使える)
      require, process, Buffer, setTimeout, setInterval, clearTimeout, clearInterval, setImmediate, queueMicrotask,
      TextEncoder, TextDecoder, URL, URLSearchParams, structuredClone, fetch: globalThis.fetch, AbortController, performance
    })
    context.globalThis = context
    if (vm.SourceTextModule) return this.loadPackModules(pack, context)
    if (!this.warnedNoModules) { this.warnedNoModules = true; this.log('   (本物の ES モジュールが使えないので、簡単な変換で動かします。循環 import があると動かないことがあります。node に --experimental-vm-modules を付けると直ります)') }
    const resolve = (spec, from) => {
      if (spec.startsWith('.') || spec.startsWith('/')) {
        let p = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)).replace(/^\//, '')
        for (const cand of [p, p + '.js', p + '/index.js', p.replace(/\.ts$/, '.js')]) if (files[cand]) return cand
        return p
      }
      return spec
    }
    const load = async (file) => {
      if (cache.has(file)) return cache.get(file).exports
      const mod = { exports: Object.create(null) }
      cache.set(file, mod)
      host.modulesLoaded = (host.modulesLoaded || 0) + 1
      if (process.env.MCSERVER_SCRIPT_TRACE) process.stderr.write('[load] ' + file + '\n')
      const src = files[file]
      if (!src) throw new Error('スクリプト ' + file + ' がありません')
      const code = transform(src.toString('utf8').replace(/^#!.*/, ''))
      const fn = new vm.Script('(async function (__import, __export, __exportAll, __exports) {\n' + code + '\n})', { filename: pack.name + '/' + file }).runInContext(context)
      const __export = (name, get) => Object.defineProperty(mod.exports, name, { get, enumerable: true, configurable: true })
      const __exportAll = other => { for (const k of Object.keys(other)) if (k !== 'default' && !(k in mod.exports)) __export(k, () => other[k]) }
      const __import = async spec => {
        const mods = { '@minecraft/server': host.mc, '@minecraft/server-ui': host.ui }
        if (mods[spec]) return mods[spec]
        if (spec.startsWith('@minecraft/')) return host.stubModule(spec)
        if (spec.startsWith('.') || spec.startsWith('/')) return load(resolve(spec, file))
        // (名前だけの import: 統合版と同じく、scripts フォルダから探す。なければ Node の部品)
        const root = path.posix.dirname(pack.scriptEntry.replace(/^\.?\//, ''))
        for (const cand of [root + '/' + spec, root + '/' + spec + '.js', root + '/' + spec + '/index.js', spec, spec + '.js']) if (files[cand]) return load(cand)
        const m = require(spec.replace(/^node:/, '').startsWith('@minecraft') ? spec : spec)
        return m && m.__esModule ? m : Object.assign(Object.create(null), m, { default: m })
      }
      await fn(__import, __export, __exportAll, mod.exports)
      return mod.exports
    }
    await load(pack.scriptEntry.replace(/^\.?\//, ''))
  }

  stubModule(spec) {
    const host = this
    return new Proxy({}, {
      get(_, k) {
        if (typeof k === 'symbol' || k === 'then') return undefined
        if (k === 'default') return undefined
        host.warnOnce(spec + '.' + k, spec + ' の ' + String(k) + ' は、まだ動きません')
        return stubFn(host, spec + '.' + k)
      }
    })
  }

  // ---- できごと ----
  fire(kind, name, data) {
    const sig = this.events[kind][name]
    if (!sig || !sig.listeners.size) return data
    for (const cb of [...sig.listeners]) {
      try { cb(data) } catch (e) { this.error(e, kind + 'Events.' + name) }
    }
    return data
  }
  has(kind, name) { return !!this.events[kind][name]?.listeners.size }

  // ---- 毎 tick(system.run など) ----
  tick() {
    this.tickNo++
    if (this.pendingWorldLoad) { this.pendingWorldLoad = false; this.fire('after', 'worldLoad', {}) }
    for (const [id, r] of [...this.runs]) {
      if (!this.runs.has(id) || r.at > this.tickNo) continue
      if (r.job) {
        // runJob: 少しずつ進める
        const t0 = Date.now()
        try {
          while (Date.now() - t0 < 5) { const s = r.job.next(); if (s.done) { this.runs.delete(id); break } }
        } catch (e) { this.runs.delete(id); this.error(e, 'system.runJob') }
        continue
      }
      if (r.every) r.at = this.tickNo + r.every
      else this.runs.delete(id)
      try { r.fn() } catch (e) { this.error(e, 'system.run') }
    }
    if (this.tickNo % 200 === 0) this.save()
  }

  schedule(fn, delay, every) {
    const id = this.nextRun++
    this.runs.set(id, { fn, at: this.tickNo + Math.max(0, delay | 0), every: every ? Math.max(1, every | 0) : 0 })
    return id
  }

  // ---- 独自のコマンド(customCommandRegistry) ----
  registerCommand(def, cb) {
    const { COMMANDS } = require('../commands')
    const name = String(def.name || '').toLowerCase()
    if (!name) return
    const params = [...(def.mandatoryParameters || []), ...(def.optionalParameters || [])]
    const host = this
    COMMANDS[name] = {
      desc: String(def.description || 'アドオンのコマンド'),
      op: (def.permissionLevel ?? 0) >= 1 && String(def.permissionLevel).toLowerCase() !== 'any',
      usage: params.map((p, i) => (i < (def.mandatoryParameters || []).length ? '<' + p.name + '>' : '[' + p.name + ']')).join(' '),
      script: true,
      run(p, args) {
        const vals = params.map((prm, i) => convertParam(host, p, prm, args[i], i === params.length - 1 ? args.slice(i).join(' ') : null))
        const origin = { sourceEntity: p.console ? undefined : host.mc.wrapEntity(p), initiator: p.console ? undefined : host.mc.wrapEntity(p), sourceType: p.console ? 'Server' : 'Entity', sourceBlock: undefined }
        try {
          const res = cb(origin, ...vals)
          if (res && res.message) p.tell((res.status === 1 ? '§c' : '') + res.message)
        } catch (e) { host.error(e, '/' + name); p.tell('§cコマンドのエラー: ' + e.message) }
      }
    }
    for (const pl of this.game.players.values()) pl.refreshCommands?.()
  }

  // ---- フォーム(server-ui) ----
  showForm(player, json) {
    return new Promise(resolve => {
      const p = player._p
      if (!p || !p.spawned || p.edition === 'java') return resolve({ canceled: true, cancelationReason: 'UserClosed' })
      const id = this.nextForm++
      if (!this.forms.has(p)) this.forms.set(p, new Map())
      this.forms.get(p).set(id, resolve)
      p.send('modal_form_request', { form_id: id, data: JSON.stringify(json) })
    })
  }
  onFormResponse(p, packet) {
    const waiting = this.forms.get(p)
    const resolve = waiting?.get(packet.form_id)
    if (!resolve) return
    waiting.delete(packet.form_id)
    let data = null
    try { data = packet.has_response_data && packet.data != null ? JSON.parse(packet.data) : null } catch (_) {}
    resolve({ data, cancel: packet.has_cancel_reason ? packet.cancel_reason : (data === null ? 'closed' : null) })
  }
  dropForms(p) {
    const waiting = this.forms.get(p)
    if (!waiting) return
    for (const r of waiting.values()) r({ data: null, cancel: 'closed' })
    this.forms.delete(p)
  }
}

function convertParam(host, p, prm, raw, rest) {
  const type = String(prm.type || '').replace(/^.*\./, '')
  if (raw === undefined) return undefined
  switch (type) {
    case 'Integer': return parseInt(raw, 10)
    case 'Float': return parseFloat(raw)
    case 'Boolean': return raw === 'true' || raw === '1'
    case 'PlayerSelector': case 'EntitySelector': return host.mc.select(p, raw)
    case 'Location': return undefined
    case 'String': return prm.name && rest && /text|message|msg/i.test(prm.name) ? rest : raw
    default: return raw
  }
}

function fmt(x) {
  if (typeof x === 'string') return x
  try { return JSON.stringify(x) } catch (_) { return String(x) }
}

function stubFn(host, label) {
  const f = function () { return undefined }
  return f
}

class EventSignal {
  constructor() { this.listeners = new Set() }
  subscribe(cb) { if (typeof cb === 'function') this.listeners.add(cb); return cb }
  unsubscribe(cb) { this.listeners.delete(cb) }
}

const AFTER = ['worldLoad', 'playerSpawn', 'playerJoin', 'playerLeave', 'chatSend', 'playerBreakBlock', 'playerPlaceBlock', 'playerInteractWithBlock', 'playerInteractWithEntity', 'itemUse', 'itemUseOn', 'itemStartUse', 'itemStopUse', 'itemCompleteUse', 'itemStartUseOn', 'itemStopUseOn', 'itemReleaseUse', 'entityDie', 'entityHurt', 'entityHitEntity', 'entityHitBlock', 'entitySpawn', 'entityLoad', 'entityRemove', 'entityHealthChanged', 'entityItemDrop', 'entityItemPickup', 'scriptEventReceive', 'playerGameModeChange', 'playerHotbarSelectedSlotChange', 'playerInventoryItemChange', 'playerDimensionChange', 'playerSwingStart', 'playerEmote', 'playerSleep', 'projectileHitEntity', 'projectileHitBlock', 'dataDrivenEntityTrigger', 'buttonPush', 'leverAction', 'pressurePlatePush', 'pressurePlatePop', 'targetBlockHit', 'tripWireTrip', 'pistonActivate', 'explosion', 'blockExplode', 'effectAdd', 'weatherChange', 'gameRuleChange', 'messageReceive', 'playerButtonInput', 'playerInputModeChange', 'playerInputPermissionCategoryChange', 'playerUseNameTag', 'entityRemoved']
const BEFORE = ['startup', 'shutdown', 'chatSend', 'playerBreakBlock', 'playerPlaceBlock', 'playerInteractWithBlock', 'playerInteractWithEntity', 'playerLeave', 'itemUse', 'itemUseOn', 'entityHurt', 'entityHeal', 'entityRemove', 'explosion', 'effectAdd', 'playerGameModeChange', 'playerSleep', 'weatherChange', 'watchdogTerminate', 'entityItemPickup']
function makeEvents() {
  const mk = names => new Proxy(Object.fromEntries(names.map(n => [n, new EventSignal()])), {
    get(t, k) { if (typeof k === 'symbol') return t[k]; if (!(k in t)) t[k] = new EventSignal(); return t[k] }
  })
  return { after: mk(AFTER), before: mk(BEFORE), system: mk(['scriptEventReceive']), systemBefore: mk(['startup', 'shutdown', 'watchdogTerminate']) }
}

module.exports = { ScriptHost, V, short, full }
