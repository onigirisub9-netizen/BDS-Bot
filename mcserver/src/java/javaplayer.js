// ============================================================
// Java 版の人(自作の「訳す部分」= Geyser の逆向きにあたる所)
//   ゲームの中身は統合版の形で動いている。ほかの人の動き・ブロックの変化などは、
//   統合版のパケット(game.broadcast)として届くので、send() で Java 版のパケットに直して送る。
//   この人の操作(Java 版のパケット)は、統合版の人と同じ処理(Player の処理)に渡す。
// ============================================================

const { Player } = require('../player')
const { Inventory, makeItem } = require('../inventory')
const { runCommand, COMMANDS } = require('../commands')
const { encodeJavaChunk } = require('./chunk-java')

const EYE = 1.62
const angle = deg => { let a = Math.round((((deg % 360) + 360) % 360) * 256 / 360) & 255; return a > 127 ? a - 256 : a }
const GAMEMODE = { survival: 0, creative: 1, adventure: 2, spectator: 3 }

class JavaPlayer {
  constructor(game, client, mappings) {
    this.game = game
    this.client = client
    this.m = mappings
    this.r = game.registry
    this.isPlayerObject = true
    this.edition = 'java'
    this.via = 'Java'
    this.id = game.entityId()
    this.name = String(client.username || 'Player').slice(0, 16)
    this.uuid = client.uuid
    this.authed = !!game.config.javaOnlineMode // (Java の正規のログインを確かめたときだけ本人とみなす)
    this.xuid = ''
    this.spawned = false
    this.started = false
    this.joined = false
    this.alive = true
    this.health = 20
    this.pos = { x: 0, y: 0, z: 0 }
    this.yaw = 0
    this.pitch = 0
    this.headYaw = 0
    this.inventory = new Inventory(this.r)
    this.loaded = new Set()
    this.queue = []
    this.center = null
    this.teleportId = 0
    this.stateId = 0
    this.cursor = null // 持ち物の画面でつまんでいる物
    this.createdAt = Date.now()
    this.fallStart = null
    this.clientData = {} // (統合版の人に見せる見た目: ふつうのスキン)

    client.on('end', () => this.leave(null))
    client.on('error', e => game.log('⚠️ ' + this.name + '(Java)の通信のエラー: ' + (e?.message || e)))
    client.on('packet', (data, meta) => {
      if (meta.state !== 'play' || this.closed) return
      try { this.onPacket(meta.name, data) } catch (e) { game.log('⚠️ ' + this.name + '(Java)の ' + meta.name + ' でエラー: ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' / ')) }
    })
    this.join()
  }

  // ---- 統合版の人と同じ処理を借りる ----
  get conn() { return null }
  eyePos() { return { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z } }
  canReach(pos) { return Player.prototype.canReach.call(this, pos) }
  abilities() { return Player.prototype.abilities.call(this) }
  defaultSkin() { return Player.prototype.defaultSkin.call(this) }
  skin() { return this._skin || (this._skin = this.defaultSkin()) }
  get client_() { return this.clientData }
  listRecord() {
    // (Player.listRecord は this.client(ログインの見た目)を読むので、ここで同じ形を作る)
    return { type: 'add', legacy_type: 0, uuid: this.uuid, entity_unique_id: this.id, username: this.name, xbox_user_id: '', play_fab_id: '', platform_chat_id: '', build_platform: 1 /* (Java の人。7(UWP)は 1.26.70 で「使わない値」になり、統合版の Minecraft が切る) */, skin_data: this.skin(), is_teacher: false, is_host: false, is_subclient: false, player_color: -1 }
  }
  addPacket() { return Player.prototype.addPacket.call(this) }
  orient(hash, d, at) { return Player.prototype.orient.call(this, hash, d, at) }
  breakBlock(pos) { return Player.prototype.breakBlock.call(this, pos) }
  chestItem(x) { return Player.prototype.chestItem.call(this, x) }
  closeChest() { this.inventory.chest = null; this.inventory.chestKey = null; this.win = null }
  snapshot() { return Player.prototype.snapshot.call(this) }
  save() { return Player.prototype.save.call(this) }
  onUseEntity(d) { return Player.prototype.onUseEntity.call(this, d) }

  kick(reason) { try { this.client.end(String(reason || '')) } catch (_) {} }
  tell(text) { this.write('system_chat', { content: text_(text), isActionBar: false }) }
  write(name, params) {
    if (this.closed) return
    try { this.client.write(name, params) } catch (e) { this.game.log('⚠️ Java の ' + name + ' を送れない: ' + e.message) }
  }

  // ---- 入る ----
  join() {
    const g = this.game
    const reject = why => { this.rejected = true; this.kick(why) }
    if (g.stopping) return reject('サーバーを止めています')
    if (!/^[A-Za-z0-9_]{1,16}$/.test(this.name)) return reject('その名前は使えません')
    if (g.config.whitelist.length && !g.config.whitelist.some(n => n.toLowerCase() === this.name.toLowerCase())) return reject('このサーバーの許可リストに入っていません')
    const others = [...g.players.values(), ...g.connecting].filter(p => p !== this && p.joined && !p.closed)
    if (others.some(p => p.name.toLowerCase() === this.name.toLowerCase())) return reject('その名前の人はもう入っています')
    if (g.players.size + others.filter(p => !p.spawned).length >= g.config.maxPlayers) return reject('満員です')
    this.joined = true
    g.connecting.add(this)
    this.startGame()
  }

  startGame() {
    const g = this.game
    const md = this.m.mcData
    this.started = true
    this.saveKey = this.authed ? 'java-' + this.uuid : 'java-offline-' + this.name.toLowerCase()
    const saved = g.world.loadPlayer(this.saveKey)
    const spawn = g.world.spawn
    this.pos = saved?.pos || { x: spawn.x + 0.5, y: spawn.y, z: spawn.z + 0.5 }
    this.yaw = saved?.yaw || 0
    this.gamemode = saved?.gamemode || g.config.gamemode
    this.health = saved?.health ?? 20
    if (this.health <= 0) { this.health = 20; this.pos = { x: spawn.x + 0.5, y: spawn.y, z: spawn.z + 0.5 } }
    require('../food').init(this, saved) // (空腹)
    for (const item of this.inventory.load(saved?.inventory) || []) g.dropItem(item, this.pos)
    this.op = g.opOf(this)

    this.write('login', {
      ...md.loginPacket,
      entityId: Number(this.id),
      isHardcore: false,
      maxPlayers: g.config.maxPlayers,
      viewDistance: g.config.viewDistance,
      simulationDistance: g.config.viewDistance,
      reducedDebugInfo: false,
      enableRespawnScreen: true,
      doLimitedCrafting: false,
      worldState: { dimension: 0, name: 'minecraft:overworld', hashedSeed: [0, g.world.seed >>> 0], gamemode: this.gamemode === 'spectator' ? 'spectator' : this.gamemode, previousGamemode: GAMEMODE[this.gamemode] ?? 0 /* (26.3 から「なし」(255)は使えない。本物と同じく今のモードの番号) */, isDebug: false, isFlat: g.world.level.type === 'flat', portalCooldown: 0, seaLevel: 62 },
      enforcesSecureChat: false
    })
    this.write('spawn_position', { globalPos: { dimensionName: 'minecraft:overworld', location: { x: spawn.x, y: spawn.y, z: spawn.z } }, yaw: 0, pitch: 0 })
    this.sendAbilities()
    this.sendTime()
    this.refreshCommands()
    // 一覧: 今いる人と自分
    this.write('player_info', infoAdd([...g.players.values(), this]))
    this.write('game_state_change', { reason: 'level_chunks_load_start', gameMode: 0 })
    this.radius = g.config.viewDistance
    this.sendInventory()
    this.sendHealth()
    g.log('➡️ ' + this.name + ' が入ってきています(Java' + (this.authed ? '・正規のアカウント' : '・アカウントの確認なし') + ')')
  }

  // ---- 毎 tick ----
  tick() {
    if (!this.spawned && !this.closed && Date.now() - this.createdAt > 90000) { this.rejected = true; return this.leave('入るのに時間がかかりすぎました') }
    if (!this.started || this.closed) return
    if (this.spawned) {
      const food = require('../food')
      food.tick(this, this.game)
      // (食べ終わり)
      const e = this.eating
      if (e && this.game.tickCount - e.at >= e.ticks) {
        this.eating = null
        const held = this.inventory.held()
        if (held && held.name === e.name && this.inventory.selected === e.slot && food.eatHeld(this)) this.write('entity_status', { entityId: Number(this.id), entityStatus: 9 })
      }
    }
    const cx = Math.floor(this.pos.x) >> 4, cz = Math.floor(this.pos.z) >> 4
    if (!this.center || this.center.x !== cx || this.center.z !== cz) {
      this.center = { x: cx, z: cz }
      this.write('update_view_position', { chunkX: cx, chunkZ: cz })
      const r = this.radius
      const want = []
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) want.push([cx + dx, cz + dz, dx * dx + dz * dz])
      const keep = new Set(want.map(([x, z]) => x + ',' + z))
      for (const k of this.loaded) {
        if (keep.has(k)) continue
        const [x, z] = k.split(',').map(Number)
        this.write('unload_chunk', { chunkZ: z, chunkX: x })
        this.loaded.delete(k)
      }
      this.queue = want.filter(([x, z]) => !this.loaded.has(x + ',' + z)).sort((a, b) => a[2] - b[2])
    }
    if (this.queue.length) {
      // (Java の形に直すのは重いので、1 tick に使う時間を区切る。直したものはチャンクに覚えておく)
      const t0 = Date.now()
      let n = 0
      this.write('chunk_batch_start', {})
      while (this.queue.length && (n === 0 || Date.now() - t0 < (this.spawned ? 15 : 40))) {
        const [x, z] = this.queue.shift()
        this.write('map_chunk', encodeJavaChunk(this.game.world.chunk(x, z), this.m))
        this.loaded.add(x + ',' + z)
        n++
      }
      this.write('chunk_batch_finished', { batchSize: n })
    }
    // 足もとのまわり(半径2)を送り終えたら、本当の位置に置いて入り終わる(残りは入ったあとも送り続ける)
    if (!this.spawnSent && !this.queue.some(([, , d]) => d <= 4)) {
      this.spawnSent = true
      this.teleport(this.pos)
      this.onSpawned()
    }
  }

  onSpawned() {
    if (this.spawned) return
    const g = this.game
    this.spawned = true
    g.connecting.delete(this)
    g.players.set(this.id, this)
    // 統合版の人に自分を見せる(統合版の形で配ると、ほかの Java の人には send() が直して届く)
    g.broadcast('player_list', { records: [this.listRecord()] }, this)
    for (const p of g.players.values()) {
      if (p === this) continue
      p.send('add_player', this.addPacket())
      this.send('add_player', p.addPacket())
    }
    for (const e of g.items.values()) this.send('add_item_entity', g.itemEntityPacket(e))
    g.mobs?.showAll(this) // (前からいるモブも見せる。前は、入ったあとに出たモブしか見えなかった)
    g.message('§e' + this.name + ' がゲームに参加しました(Java)')
    this.tell('§aようこそ ' + g.config.name + ' へ! §7/help でコマンドの一覧')
    g.plugins?.fire('join', this)
    g.emit('join', this)
  }

  // ---- 統合版の形 -> Java 版の形 ----
  send(name, p) {
    if (this.closed) return
    const self = id => BigInt(id) === this.id
    switch (name) {
      case 'text': {
        const msg = p.type === 'chat' ? '<' + p.source_name + '> ' + p.message : p.message
        return this.write('system_chat', { content: text_(msg), isActionBar: p.type === 'tip' || p.type === 'popup' })
      }
      case 'player_list': {
        const adds = p.records.filter(r => r.type === 'add' && r.uuid !== this.uuid)
        const removes = p.records.filter(r => r.type === 'remove').map(r => r.uuid)
        const byUuid = new Map([...this.game.players.values(), ...this.game.connecting].map(x => [x.uuid, x]))
        if (adds.length) this.write('player_info', infoAdd(adds.map(r => ({ uuid: r.uuid, name: r.username, gamemode: byUuid.get(r.uuid)?.gamemode || 'survival' }))))
        if (removes.length) this.write('player_remove', { players: removes })
        return
      }
      case 'add_player': {
        if (self(p.runtime_id)) return
        const feetY = p.position.y - EYE
        this.write('spawn_entity', { entityId: Number(p.runtime_id), objectUUID: p.uuid, type: this.m.mcData.entitiesByName.player.id, x: p.position.x, y: feetY, z: p.position.z, velocity: { x: 0, y: 0, z: 0 }, pitch: angle(p.pitch), yaw: angle(p.yaw), headPitch: angle(p.head_yaw), objectData: 0 })
        this.write('entity_head_rotation', { entityId: Number(p.runtime_id), headYaw: angle(p.head_yaw) })
        if (p.held_item?.network_id) this.send('mob_equipment', { runtime_entity_id: p.runtime_id, item: p.held_item })
        return
      }
      case 'move_player': {
        const id = Number(p.runtime_id)
        if (self(p.runtime_id)) return // (自分を動かすときは teleport() が position を送る)
        this.write('entity_teleport', { entityId: id, x: p.position.x, y: p.position.y - EYE, z: p.position.z, dx: 0, dy: 0, dz: 0, yaw: p.yaw, pitch: p.pitch, flags: 0, onGround: !!p.on_ground })
        this.write('entity_head_rotation', { entityId: id, headYaw: angle(p.head_yaw) })
        return
      }
      case 'remove_entity': return this.write('entity_destroy', { entityIds: [Number(p.entity_id_self)] })
      // モブ: 統合版のエンティティの名前を Java のエンティティに直して見せる(アドオンのモブは、近いバニラのモブで見せる)
      case 'add_entity': {
        const id = Number(p.runtime_id)
        const type = this.m.javaEntityType(p.entity_type)
        if (type === undefined) return
        this.write('spawn_entity', { entityId: id, objectUUID: uuidFor(id), type, x: p.position.x, y: p.position.y, z: p.position.z, velocity: { x: 0, y: 0, z: 0 }, pitch: angle(p.pitch), yaw: angle(p.yaw), headPitch: angle(p.head_yaw), objectData: 0 })
        return
      }
      // (モブ・アイテムの動きの差分: サーバーが持っている今の位置と速さで、Java の形にして送る。速さも送るので Java 版も先を予測する)
      case 'move_entity_delta': {
        const id = Number(p.runtime_entity_id)
        const o = this.game.mobs?.get(id) || this.game.items.get(BigInt(id))
        if (!o) return
        const v = o.vel || { x: 0, y: 0, z: 0 }
        this.write('entity_teleport', { entityId: id, x: o.pos.x, y: o.pos.y, z: o.pos.z, dx: v.x, dy: v.y, dz: v.z, yaw: o.yaw || 0, pitch: o.pitch || 0, flags: 0, onGround: !!p.on_ground })
        if (o.headYaw !== undefined) this.write('entity_head_rotation', { entityId: id, headYaw: angle(o.headYaw) })
        return
      }
      case 'move_entity': {
        const id = Number(p.runtime_entity_id)
        this.write('entity_teleport', { entityId: id, x: p.position.x, y: p.position.y, z: p.position.z, dx: 0, dy: 0, dz: 0, yaw: p.rotation.yaw, pitch: p.rotation.pitch, flags: 0, onGround: !!(p.flags & 1) })
        this.write('entity_head_rotation', { entityId: id, headYaw: angle(p.rotation.head_yaw) })
        return
      }
      case 'update_block': {
        const { x, y, z } = p.position
        return this.write('block_change', { location: { x, y, z }, type: this.m.javaBlock(p.block_runtime_id) })
      }
      case 'level_event':
        if (p.event === 'particle_destroy') {
          const pos = { x: Math.floor(p.position.x), y: Math.floor(p.position.y), z: Math.floor(p.position.z) }
          this.write('world_event', { effectId: 2001, location: pos, data: this.m.javaBlock(p.data), global: false })
        }
        return
      case 'animate':
        // (26.3 から、animation の 0 は「起きる」。腕をふるのは別のパケット(swing_animation)になったので、26.3 では送らない)
        if (p.action_id === 'swing_arm' && !self(p.runtime_entity_id) && !this.m.newAnimate) this.write('animation', { entityId: Number(p.runtime_entity_id), animation: 0 })
        return
      case 'entity_event':
        if (p.event_id === 'hurt_animation') this.write('hurt_animation', { entityId: Number(p.runtime_entity_id), yaw: 0 })
        else if (p.event_id === 'death_animation' && !self(p.runtime_entity_id)) this.write('entity_status', { entityId: Number(p.runtime_entity_id), entityStatus: 3 })
        return
      case 'mob_equipment': {
        if (self(p.runtime_entity_id)) return
        const item = p.item?.network_id ? { name: this.r.itemName(p.item.network_id), count: p.item.count || 1 } : null
        return this.write('entity_equipment', { entityId: Number(p.runtime_entity_id), equipments: [{ slot: 0, item: this.m.javaSlot(item) }] })
      }
      case 'add_item_entity': {
        const id = Number(p.runtime_entity_id)
        const item = { name: this.r.itemName(p.item.network_id), count: p.item.count }
        const slot = this.m.javaSlot(item)
        if (!slot.itemCount) return
        this.write('spawn_entity', { entityId: id, objectUUID: uuidFor(id), type: this.m.mcData.entitiesByName.item.id, x: p.position.x, y: p.position.y, z: p.position.z, velocity: { x: p.velocity.x, y: p.velocity.y, z: p.velocity.z }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 })
        this.write('entity_metadata', { entityId: id, metadata: [{ key: 8, type: 'item_stack', value: slot }] })
        return
      }
      case 'take_item_entity':
        return this.write('collect', { collectedEntityId: Number(p.runtime_entity_id), collectorEntityId: Number(p.target), pickupItemCount: 1 })
      case 'set_time': return this.sendTime()
      case 'set_entity_motion':
        return this.write('entity_velocity', { entityId: Number(p.runtime_entity_id), velocity: p.velocity })
      case 'update_player_game_type':
        return this.write('player_info', { action: { update_game_mode: true }, data: [{ uuid: this.game.players.get(BigInt(p.player_unique_id))?.uuid, gamemode: GAMEMODE[p.gamemode] ?? 0 }] })
      case 'respawn': return // (Java の人は client_command で起き上がる)
      case 'update_block_synced': return
      default: return // (音・統合版だけの知らせは送らない)
    }
  }

  sendTime() {
    const t = Math.floor(this.game.world.time)
    this.write('update_time', { age: [0, this.game.tickCount], clockUpdates: [{ id: 0, totalTicks: t, partialTick: 0, rate: this.game.config.daylightCycle === false ? 0 : 1 }] })
  }

  sendAbilities() {
    const creative = this.gamemode === 'creative', spectator = this.gamemode === 'spectator'
    const flags = (creative || spectator ? 1 : 0) | (spectator ? 2 : 0) | (creative || spectator ? 4 : 0) | (creative ? 8 : 0)
    this.write('abilities', { flags, flyingSpeed: 0.05, walkingSpeed: 0.1 })
  }

  sendHealth() { this.write('update_health', { health: Math.max(0, this.health), food: this.food ?? 20, foodSaturation: this.saturation ?? 5 }) }
  sendFood() { this.sendHealth() }
  sendHealthOnly() { this.sendHealth() }

  refreshCommands() {
    // 「/名前 [自由な文]」の形で全部のコマンドを知らせる(入力欄の候補に出る)
    const names = Object.entries(COMMANDS).filter(([, c]) => !c.op || this.game.opOf(this)).map(([n]) => n)
    const nodes = [{ flags: { unused: 0, allows_restricted: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: 0, command_node_type: 0 }, children: names.map((_, i) => 1 + i * 2) }]
    for (const n of names) {
      const lit = nodes.length
      nodes.push({ flags: { unused: 0, allows_restricted: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: 1, command_node_type: 1 }, children: [lit + 1], extraNodeData: { name: n } })
      nodes.push({ flags: { unused: 0, allows_restricted: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: 1, command_node_type: 2 }, children: [], extraNodeData: { name: 'args', parser: 'brigadier:string', properties: 2 } })
    }
    this.write('declare_commands', { nodes, rootIndex: 0 })
  }

  // ---- 持ち物(Java の画面の枠: 5〜8 防具・9〜35 中・36〜44 ホットバー・45 左手) ----
  javaSlotOf(index) { return index < 9 ? 36 + index : index }
  boxOf(slot) {
    const inv = this.inventory
    if (slot >= 36 && slot <= 44) return [inv.inv, slot - 36]
    if (slot >= 9 && slot <= 35) return [inv.inv, slot]
    if (slot >= 5 && slot <= 8) return [inv.armor, slot - 5]
    if (slot === 45) return [inv.offhand, 0]
    return null
  }
  sendInventory() {
    const items = new Array(46).fill(null).map((_, s) => { const b = this.boxOf(s); return this.m.javaSlot(b ? b[0][b[1]] : null) })
    this.write('window_items', { windowId: 0, stateId: ++this.stateId, items, carriedItem: this.m.javaSlot(this.cursor) })
    this.write('held_item_slot', { slotId: this.inventory.selected })
  }
  sendSlots(slots) {
    for (const i of new Set(slots)) this.write('set_slot', { windowId: 0, stateId: ++this.stateId, slot: this.javaSlotOf(i), item: this.m.javaSlot(this.inventory.inv[i]) })
  }
  // ---- チェスト・樽の画面(Java の人。中身はワールドのブロックと同じ配列。統合版の人と同期する) ----
  boxOfWin(slot) {
    if (!this.win || !this.inventory.chest) return null
    const n = this.win.chestLen
    if (slot >= 0 && slot < n) return [this.inventory.chest, slot]
    const rel = slot - n
    if (rel >= 0 && rel < 27) return [this.inventory.inv, rel + 9]
    if (rel >= 27 && rel < 36) return [this.inventory.inv, rel - 27]
    return null
  }
  sendWindowItems() {
    if (!this.win || !this.inventory.chest) return
    const items = new Array(this.win.chestLen + 36).fill(null).map((_, s) => { const b = this.boxOfWin(s); return this.m.javaSlot(b ? b[0][b[1]] : null) })
    this.write('window_items', { windowId: this.win.id, stateId: ++this.stateId, items, carriedItem: this.m.javaSlot(this.cursor) })
  }
  openChestWindow(pos) {
    const g = this.game
    let be = g.world.blockEntity(pos.x, pos.y, pos.z)
    if (!be) { be = { type: 'chest', items: new Array(27).fill(null) }; g.world.setBlockEntity(pos.x, pos.y, pos.z, be) }
    for (let i = 0; i < be.items.length; i++) be.items[i] = this.chestItem(be.items[i])
    this.closeChest()
    this.inventory.chest = be.items
    this.inventory.chestKey = pos.x + ',' + pos.y + ',' + pos.z
    g.world.chunk(pos.x >> 4, pos.z >> 4).dirty = true
    const id = this.winId = ((this.winId || 0) % 99) + 1
    this.win = { id, key: this.inventory.chestKey, chestLen: be.items.length }
    this.write('open_window', { windowId: id, inventoryType: 2, windowTitle: { type: 'string', value: 'チェスト' } })
    this.sendWindowItems()
  }
  chestAdd(item) {
    const arr = this.inventory.chest
    if (!arr) return item.count
    const max = this.r.maxStack(item.name)
    const same = (a, b) => a && b && a.name === b.name && (a.metadata || 0) === (b.metadata || 0)
    let left = item.count
    for (let i = 0; i < arr.length && left > 0; i++) { const c = arr[i]; if (c && same(c, item) && c.count < max) { const n = Math.min(max - c.count, left); c.count += n; left -= n } }
    for (let i = 0; i < arr.length && left > 0; i++) { if (!arr[i]) { const n = Math.min(max, left); arr[i] = { ...item, count: n }; left -= n } }
    return left
  }
  syncOpenChest() { if (this.win && this.inventory.chest) this.sendWindowItems() }
  itemFrom(slot) {
    const name = this.m.bedrockItemName(slot)
    if (!name) return null
    return makeItem(this.r, name, Math.max(1, Math.min(this.r.maxStack(name), slot.itemCount)))
  }

  // ---- Java の人の操作 ----
  onPacket(name, p) {
    if (this.rejected) return
    // (入り終わるまでは、位置の確認だけ受け付ける。持ち物・ブロックを触らせない)
    if (!this.spawned && name !== 'teleport_confirm') return
    switch (name) {
      case 'teleport_confirm': if (p.teleportId === this.teleportId) this.awaitTeleport = false; return
      case 'position': case 'position_look': case 'look': case 'flying': return this.onMove(p)
      case 'chat_message': return this.onChat(p.message)
      case 'chat_command': case 'chat_command_signed': return runCommand(this, String(p.command || '').slice(0, 256))
      case 'arm_animation': return this.game.broadcast('animate', { action_id: 'swing_arm', runtime_entity_id: this.id, data: 0, has_swing_source: false, hand: 'main_hand' }, this)
      case 'held_item_slot':
        if (Number.isInteger(p.slotId) && p.slotId >= 0 && p.slotId <= 8) { this.eating = null; this.inventory.selected = p.slotId; Player.prototype.broadcastHeld.call(this) }
        return
      case 'block_dig': if (p.status === 5 || p.status === 'release_use_item') this.eating = null; return this.onDig(p)
      // 食べる: 手に食べ物を持って使い始めたら、32 tick 後に食べ終わる(Java 版はサーバーが時間を数える)
      case 'use_item': {
        const held = this.inventory.held()
        const food = require('../food')
        if (p.hand !== 'off_hand' && held && food.isFood(held.name) && food.canEat(this, held.name)) this.eating = { name: held.name, slot: this.inventory.selected, at: this.game.tickCount, ticks: food.EAT_TICKS[held.name] || 32 }
        return
      }
      case 'block_place': return this.onPlace(p)
      case 'attack': return this.onUseEntity({ action_type: 'attack', entity_runtime_id: p.entityId })
      // (右クリックでモブに使う: 食べ物をあげる・牛乳をしぼる など)
      case 'use_entity': { if (p.hand === 'off_hand') return; const mob = this.game.mobs?.get(p.target); if (mob && this.game.mobs.interact(mob, this)) this.sendInventory(); return }
      case 'set_creative_slot': return this.onCreativeSlot(p)
      case 'window_click': return this.onWindowClick(p)
      case 'close_window': return this.onCloseWindow()
      case 'client_command': if (p.actionId === 'perform_respawn') this.respawn(); return
    }
  }

  onMove(p) {
    if (!this.spawned || !this.alive || this.awaitTeleport) return
    const next = { ...this.pos }
    if ('x' in p) {
      if (![p.x, p.y, p.z].every(Number.isFinite) || Math.abs(p.x) > 3e7 || Math.abs(p.z) > 3e7 || p.y < -1000 || p.y > 2000) return
      next.x = p.x; next.y = p.y; next.z = p.z
    }
    if ('yaw' in p && Number.isFinite(p.yaw) && Number.isFinite(p.pitch)) { this.yaw = p.yaw; this.pitch = p.pitch; this.headYaw = p.yaw }
    const dy = next.y - this.pos.y
    // 1回で大きく動きすぎたら、元の位置に戻す(瞬間移動のずるを止める)
    const moved = Math.hypot(next.x - this.pos.x, next.y - this.pos.y, next.z - this.pos.z)
    if (moved > 10 && this.gamemode !== 'spectator') return this.teleport(this.pos)
    this.pos = next
    const onGround = !!(p.flags?.onGround ?? p.flags?.on_ground ?? (typeof p.flags === 'number' ? p.flags & 1 : false))
    this.onGround = onGround
    // 落ちた高さで傷を受ける
    if (this.gamemode === 'survival' || this.gamemode === 'adventure') {
      const block = this.r.blockName(this.game.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y), Math.floor(this.pos.z)))
      if (/water|ladder|vine|cobweb/.test(block)) this.fallStart = null
      else if (!onGround) { if (dy < 0 && this.fallStart === null) this.fallStart = this.pos.y - dy; if (dy > 0) this.fallStart = null } else if (this.fallStart !== null) {
        const dist = this.fallStart - this.pos.y
        this.fallStart = null
        if (dist > 3.5) this.damage(Math.floor(dist - 3), 'は高い所から落ちた')
      }
    }
    this.game.broadcast('move_player', { runtime_id: Number(this.id), position: this.eyePos(), pitch: this.pitch, yaw: this.yaw, head_yaw: this.headYaw, mode: 'normal', on_ground: onGround, ridden_runtime_id: 0, tick: BigInt(this.game.tickCount) }, this)
    if (this.pos.y < -128 && this.alive) this.damage(1000, 'の下に落ちた')
  }

  onChat(message) {
    const msg = String(message || '').slice(0, 256)
    if (!msg.trim() || !this.spawned) return
    const g = this.game
    if (g.plugins && !g.plugins.fire('chat', this, msg)) return
    g.log('💬 <' + this.name + '> ' + msg)
    for (const pl of g.players.values()) pl.send('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: this.name, message: msg, xuid: '', platform_chat_id: '', has_filtered_message: false })
    g.emit('chat', this, msg)
  }

  ack(sequence) { if (Number.isInteger(sequence)) this.write('acknowledge_player_digging', { sequenceId: sequence }) }

  onDig(p) {
    const pos = p.location
    // 0 始め・1 やめ・2 壊し終わり・3 持っている束を捨てる・4 1つ捨てる
    if (p.status === 3 || p.status === 4) {
      const i = this.inventory.selected
      const held = this.inventory.inv[i]
      if (held) {
        const n = p.status === 3 ? held.count : 1
        held.count -= n
        const yaw = (this.yaw * Math.PI) / 180
        this.game.dropItem({ ...held, count: n }, { x: this.pos.x, y: this.pos.y + 1.3, z: this.pos.z }, { x: -Math.sin(yaw) * 0.3, y: 0.1, z: Math.cos(yaw) * 0.3 }, 2000)
        if (held.count <= 0) this.inventory.inv[i] = null
        this.sendSlots([i])
      }
      return
    }
    if (!this.alive) return this.ack(p.sequence)
    if (p.status === 0) {
      this.breaking = { ...pos }
      if (this.gamemode === 'creative') this.breakBlock(pos)
    } else if (p.status === 2) {
      if (this.breaking && this.breaking.x === pos.x && this.breaking.y === pos.y && this.breaking.z === pos.z) this.breakBlock(pos)
      else this.write('block_change', { location: pos, type: this.m.javaBlock(this.game.world.getBlock(pos.x, pos.y, pos.z)) })
      this.breaking = null
    } else if (p.status === 1) this.breaking = null
    this.ack(p.sequence)
  }

  onPlace(p) {
    const g = this.game
    const pos = p.location
    const done = () => this.ack(p.sequence)
    if (!this.alive || !this.canReach(pos)) return done()
    const clicked = g.world.getBlock(pos.x, pos.y, pos.z)
    const clickedName = this.r.blockName(clicked)
    // ドアなど、触れるブロック(しゃがんでいないとき)
    const states = this.r.blockStates(clicked)
    if (!p.sneaking && this.gamemode !== 'spectator' && /(door|trapdoor|fence_gate)$/.test(clickedName) && !/iron/.test(clickedName) && 'open_bit' in states) {
      Player.prototype.useBlock.call(this, pos, clicked, clickedName)
      return done()
    }
    // チェスト・樽を右クリックで開ける(しゃがんでいないとき)
    if (!p.sneaking && this.gamemode !== 'spectator' && this.gamemode !== 'adventure' && /^(chest|trapped_chest|barrel)$/.test(clickedName)) {
      this.openChestWindow(pos)
      return done()
    }
    const slot = p.hand === 'off_hand' ? null : this.inventory.selected
    const held = slot === null ? this.inventory.offhand[0] : this.inventory.inv[slot]
    if (!held || this.gamemode === 'adventure' || this.gamemode === 'spectator') return done()
    const blockHash = held.block_runtime_id || this.r.block(held.name)
    if (!blockHash || blockHash === this.r.AIR) return done()
    const FACE = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
    const replaceable = /^(short_grass|tall_grass|snow_layer|fern|large_fern|dead_bush|seagrass|water|lava|vine|air)$/.test(clickedName)
    const f = FACE[p.direction] || [0, 1, 0]
    const at = replaceable ? { ...pos } : { x: pos.x + f[0], y: pos.y + f[1], z: pos.z + f[2] }
    const resync = () => { this.write('block_change', { location: at, type: this.m.javaBlock(g.world.getBlock(at.x, at.y, at.z)) }); if (slot === null) this.sendInventory(); else this.sendSlots([slot]); done() }
    const here = this.r.blockName(g.world.getBlock(at.x, at.y, at.z))
    if (!/^(air|water|lava|short_grass|tall_grass|snow_layer|fern|seagrass|vine)$/.test(here)) return resync()
    const placed = this.orient(blockHash, { face: p.direction, click_pos: { x: p.cursorX, y: p.cursorY, z: p.cursorZ } }, at)
    const placedName = this.r.blockName(placed)
    for (const pl of g.players.values()) {
      if (pl.gamemode === 'spectator' || !pl.alive || /(torch|flower|grass|sapling|carpet|button|rail|pressure_plate|sign|banner|fern|mushroom|bush|vine|ladder)/.test(placedName)) continue
      const top = /door$/.test(placedName) && !/trap/.test(placedName) ? at.y + 2 : at.y + 1 // (ドアは上の段も)
      if (Math.abs(pl.pos.x - (at.x + 0.5)) < 0.8 && Math.abs(pl.pos.z - (at.z + 0.5)) < 0.8 && top > pl.pos.y && at.y < pl.pos.y + 1.8) return resync()
    }
    if (g.plugins && !g.plugins.fire('blockPlace', this, { x: at.x, y: at.y, z: at.z, name: placedName, states: this.r.blockStates(placed) })) return resync()
    if (/door$/.test(placedName) && !/trap/.test(placedName)) {
      if (this.r.blockName(g.world.getBlock(at.x, at.y + 1, at.z)) !== 'air') return resync()
      g.setBlock(at.x, at.y + 1, at.z, this.r.withStates(placed, { upper_block_bit: 1 }))
    }
    g.setBlock(at.x, at.y, at.z, placed)
    if (/^(chest|trapped_chest|barrel)$/.test(placedName)) g.world.setBlockEntity(at.x, at.y, at.z, { type: 'chest', items: new Array(27).fill(null) })
    if (this.gamemode !== 'creative') {
      held.count--
      if (held.count <= 0) { if (slot === null) this.inventory.offhand[0] = null; else this.inventory.inv[slot] = null }
      if (slot !== null) this.sendSlots([slot])
      else this.sendInventory()
    }
    done()
  }

  onCreativeSlot(p) {
    if (this.gamemode !== 'creative') return this.sendInventory()
    const item = p.item?.itemCount ? this.itemFrom(p.item) : null
    if (p.slot === -1) { if (item) this.game.dropItem(item, { x: this.pos.x, y: this.pos.y + 1.3, z: this.pos.z }, undefined, 2000); return }
    const b = this.boxOf(p.slot)
    if (!b) return
    b[0][b[1]] = item
  }

  // サバイバルの持ち物の画面: サーバーで同じ動きをして、結果をそのまま送り返す
  onWindowClick(p) {
    const inChest = !!(this.win && p.windowId === this.win.id)
    if (!this.alive || (p.windowId !== 0 && !inChest)) return inChest ? this.sendWindowItems() : this.sendInventory()
    const max = it => this.r.maxStack(it.name)
    const same = (a, b) => a && b && a.name === b.name && (a.metadata || 0) === (b.metadata || 0)
    const fits = (s, it) => inChest ? true : this.fitsSlot(s, it)
    const slot = p.slot
    const b = inChest ? this.boxOfWin(slot) : this.boxOf(slot)
    if (p.mode === 0) {
      if (slot === -999) { // 画面の外に捨てる
        if (this.cursor) {
          const n = p.mouseButton === 1 ? 1 : this.cursor.count
          this.game.dropItem({ ...this.cursor, count: n }, { x: this.pos.x, y: this.pos.y + 1.3, z: this.pos.z }, undefined, 2000)
          this.cursor.count -= n
          if (this.cursor.count <= 0) this.cursor = null
        }
      } else if (b) {
        const cur = b[0][b[1]]
        if (p.mouseButton === 0) {
          if (this.cursor && same(this.cursor, cur)) {
            const n = Math.min(max(cur) - cur.count, this.cursor.count)
            cur.count += n; this.cursor.count -= n
            if (this.cursor.count <= 0) this.cursor = null
          } else if (fits(slot, this.cursor)) {
            b[0][b[1]] = this.cursor; this.cursor = cur
          }
        } else if (p.mouseButton === 1) {
          if (!this.cursor && cur) { const half = Math.ceil(cur.count / 2); this.cursor = { ...cur, count: half }; cur.count -= half; if (cur.count <= 0) b[0][b[1]] = null } else if (this.cursor && (!cur || (same(this.cursor, cur) && cur.count < max(cur))) && fits(slot, this.cursor)) {
            if (cur) cur.count++; else b[0][b[1]] = { ...this.cursor, count: 1 }
            this.cursor.count--
            if (this.cursor.count <= 0) this.cursor = null
          }
        }
      }
    } else if (p.mode === 1 && b && inChest) { // シフト: チェスト <-> 持ち物
      const cur = b[0][b[1]]
      if (cur) {
        cur.count = slot < this.win.chestLen ? this.inventory.add(cur) : this.chestAdd(cur)
        if (cur.count <= 0) b[0][b[1]] = null
      }
    } else if (p.mode === 1 && b && b[0] === this.inventory.inv) { // シフト: ホットバー <-> 中
      const cur = b[0][b[1]]
      if (cur) {
        const hotbar = slot >= 36
        const range = hotbar ? [...Array(27).keys()].map(i => i + 9) : [...Array(9).keys()]
        for (const i of range) {
          const t = this.inventory.inv[i]
          if (t && same(t, cur) && t.count < max(t)) { const n = Math.min(max(t) - t.count, cur.count); t.count += n; cur.count -= n }
          if (cur.count <= 0) break
        }
        for (const i of range) { if (cur.count <= 0) break; if (!this.inventory.inv[i]) { this.inventory.inv[i] = { ...cur }; cur.count = 0 } }
        if (cur.count <= 0) b[0][b[1]] = null
      }
    } else if (p.mode === 2 && b && p.mouseButton >= 0 && p.mouseButton <= 8) { // 数字キーでホットバーと入れかえ
      const hb = p.mouseButton
      const t = this.inventory.inv[hb]
      if (fits(slot, t)) {
        this.inventory.inv[hb] = b[0][b[1]]
        b[0][b[1]] = t
      }
    } else if (p.mode === 4 && b) { // Q で捨てる
      const cur = b[0][b[1]]
      if (cur) {
        const n = p.mouseButton === 1 ? cur.count : 1
        this.game.dropItem({ ...cur, count: n }, { x: this.pos.x, y: this.pos.y + 1.3, z: this.pos.z }, undefined, 2000)
        cur.count -= n
        if (cur.count <= 0) b[0][b[1]] = null
      }
    }
    // (つまむ・ドラッグなどほかの操作は、まだ扱わない: 送り直して元に戻す)
    if (inChest) { this.sendWindowItems(); this.game.syncChestViewers(this.win.key, this) }
    else this.sendInventory()
    Player.prototype.broadcastHeld.call(this)
  }

  // 防具の枠(5〜8)には防具だけ
  fitsSlot(slot, item) {
    if (!item || slot < 5 || slot > 8) return true
    return this.inventory.fits({ container_id: 'armor' }, slot - 5, item)
  }

  onCloseWindow() {
    if (this.cursor) {
      const left = this.inventory.add(this.cursor)
      if (left > 0) this.game.dropItem({ ...this.cursor, count: left }, this.pos)
      this.cursor = null
      this.sendInventory()
    }
    this.closeChest()
  }

  // ---- 動かす・傷・死ぬ ----
  teleport(pos) {
    this.pos = { ...pos }
    this.fallStart = null
    this.center = null
    this.awaitTeleport = true
    this.write('position', { teleportId: ++this.teleportId, x: pos.x, y: pos.y, z: pos.z, dx: 0, dy: 0, dz: 0, yaw: this.yaw, pitch: this.pitch, flags: 0 })
    this.game.broadcast('move_player', { runtime_id: Number(this.id), position: this.eyePos(), pitch: this.pitch, yaw: this.yaw, head_yaw: this.headYaw, mode: 'teleport', on_ground: false, ridden_runtime_id: 0, teleport: { cause: 'command', source_entity_type: 0 }, tick: BigInt(this.game.tickCount) }, this)
  }

  setGamemode(mode) {
    this.gamemode = mode
    this.write('game_state_change', { reason: 'change_game_mode', gameMode: GAMEMODE[mode] ?? 0 })
    this.sendAbilities()
    this.game.broadcast('update_player_game_type', { gamemode: mode, player_unique_id: this.id, tick: BigInt(this.game.tickCount) }, this)
  }

  sendAttributes() { this.sendHealth() }

  damage(amount, why = 'は死んだ', attacker = null) {
    if (!this.alive || this.gamemode === 'creative' || this.gamemode === 'spectator') return
    this.health = Math.max(0, this.health - amount)
    this.sendHealth()
    this.game.broadcast('entity_event', { runtime_entity_id: this.id, event_id: 'hurt_animation', data: 0 })
    if (this.health <= 0) this.die(attacker ? 'は ' + attacker.name + ' に倒された' : why)
  }

  die(why) {
    this.alive = false
    const g = this.game
    g.plugins?.fire('death', this, why)
    g.message('§c' + this.name + ' ' + why)
    g.broadcast('entity_event', { runtime_entity_id: this.id, event_id: 'death_animation', data: 0 })
    if (this.cursor) { g.dropItem(this.cursor, this.pos); this.cursor = null }
    if (!g.config.keepInventory) {
      const inv = this.inventory
      for (const box of [inv.inv, inv.armor, inv.offhand]) {
        for (let i = 0; i < box.length; i++) {
          if (box[i]) g.dropItem(box[i], this.pos, { x: (Math.random() - 0.5) * 0.4, y: 0.3, z: (Math.random() - 0.5) * 0.4 }, 1500)
          box[i] = null
        }
      }
      this.sendInventory()
    }
    this.write('death_combat_event', { playerId: Number(this.id), message: text_(this.name + ' ' + why) })
  }

  respawn() {
    if (this.alive) return
    const g = this.game
    const s = g.world.spawn
    this.health = 20
    this.alive = true
    require('../food').init(this)
    this.eating = null
    this.write('respawn', { worldState: { dimension: 0, name: 'minecraft:overworld', hashedSeed: [0, g.world.seed >>> 0], gamemode: this.gamemode, previousGamemode: GAMEMODE[this.gamemode] ?? 0, isDebug: false, isFlat: g.world.level.type === 'flat', portalCooldown: 0, seaLevel: 62 }, copyMetadata: 0 })
    this.loaded.clear()
    this.center = null // (地形を送り直す)
    // (26.x の Java 版は、起き上がったあと「地形を読み込み始めた」の合図を待つ。無いと起き上がれない)
    this.write('game_state_change', { reason: 'level_chunks_load_start', gameMode: 0 })
    this.teleport({ x: s.x + 0.5, y: s.y, z: s.z + 0.5 })
    this.sendHealth()
    this.sendInventory()
    this.sendAbilities()
    // (起き上がると、Java 版はまわりのエンティティを全部忘れる。出し直す)
    for (const p of g.players.values()) if (p !== this) this.send('add_player', p.addPacket())
    for (const e of g.items.values()) this.send('add_item_entity', g.itemEntityPacket(e))
    g.mobs?.showAll(this)
    // (ほかの人には、消えて出直したように見せる)
    g.broadcast('remove_entity', { entity_id_self: this.id }, this)
    for (const p of g.players.values()) if (p !== this) p.send('add_player', this.addPacket())
  }

  // ---- 出ていく ----
  leave(kickReason) {
    const g = this.game
    g.connecting.delete(this)
    if (this.closed) return
    if (kickReason) this.kick(kickReason)
    this.closed = true
    if (!this.started || this.rejected) return
    if (this.cursor) {
      const left = this.inventory.add(this.cursor)
      if (left > 0) g.dropItem({ ...this.cursor, count: left }, this.pos)
      this.cursor = null
    }
    try { this.save() } catch (e) { this.saveFailed = true; g.log('⚠️ ' + this.name + ' を保存できませんでした: ' + e.message) }
    if (!this.spawned) return
    g.players.delete(this.id)
    g.plugins?.fire('leave', this)
    g.broadcast('remove_entity', { entity_id_self: this.id })
    g.broadcast('player_list', { records: [{ type: 'remove', legacy_type: 1, uuid: this.uuid }] })
    g.message('§e' + this.name + ' がゲームを抜けました')
    g.emit('leave', this)
  }
}

// 文 -> Java の文の形(NBT)。§ の色はそのまま(Java の画面も § を色として読む)
function text_(s) {
  return { type: 'compound', name: '', value: { text: { type: 'string', value: String(s) } } }
}

// プレイヤーの一覧に足す(Java の形)
function infoAdd(list) {
  return {
    action: { add_player: true, update_game_mode: true, update_listed: true, update_latency: true },
    data: list.map(p => ({ uuid: p.uuid, player: { name: p.name, properties: [] }, gamemode: GAMEMODE[p.gamemode] ?? 0, listed: 1, latency: 0 }))
  }
}

// 落ちているアイテムに付ける UUID(番号から決まった形で作る)
function uuidFor(id) {
  const hex = id.toString(16).padStart(12, '0').slice(-12)
  return '00000000-0000-4000-8000-' + hex
}

module.exports = { JavaPlayer }
