// ============================================================
// 1人のプレイヤー(つながってから出ていくまで)
//   入る流れ: ログイン → リソースパック(なし) → start_game と表 → チャンク → player_spawn → 入り終わり
// ============================================================

const { Inventory, wire, makeItem, EMPTY } = require('./inventory')
const { runCommand, commandList } = require('./commands')

const EYE = 1.62
const DEVICE_OS = { 1: 'Android', 2: 'IOS', 3: 'OSX', 4: 'FireOS', 5: 'GearVR', 6: 'Hololens', 7: 'Win10', 8: 'Win32', 9: 'Dedicated', 10: 'TVOS', 11: 'Orbis', 12: 'NintendoSwitch', 13: 'Xbox', 14: 'WindowsPhone', 15: 'Linux' }
const FACE = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]] // 下・上・北・南・西・東
const REACH = 12 // (クリエイティブは遠くまで届くので広めに)

// 素手・武器の攻撃力
const DAMAGE = { wooden_sword: 4, golden_sword: 4, stone_sword: 5, iron_sword: 6, diamond_sword: 7, netherite_sword: 8, wooden_axe: 3, golden_axe: 3, stone_axe: 4, iron_axe: 5, diamond_axe: 6, netherite_axe: 7, trident: 8, mace: 6 }

class Player {
  constructor(game, conn, via) {
    this.game = game
    this.conn = conn
    this.via = via
    this.r = game.registry
    this.id = game.entityId()
    this.isPlayerObject = true
    this.edition = 'bedrock'
    this.name = '?'
    this.spawned = false
    this.alive = true
    this.health = 20
    this.pos = { x: 0, y: 0, z: 0 } // 足元
    this.yaw = 0
    this.pitch = 0
    this.headYaw = 0
    this.inventory = new Inventory(this.r)
    this.loaded = new Set() // 送ったチャンク "x,z"
    this.queue = []
    this.radius = 0
    this.center = null
    this.fallStart = null
    this.lastBroadcast = null
    this.createdAt = Date.now()

    conn.on('error', e => {
      this.game.log('⚠️ ' + this.name + ' の通信のエラー: ' + (e?.message || e))
      try { conn.close('error') } catch (_) {}
    })
    conn.on('join', () => this.onJoin())
    conn.on('close', () => this.onClose())
    // (入る途中で止まったときに分かるように: ログインの版と、入り終わる前に切れたこと)
    conn.on('loggingIn', d => {
      const v = d?.params?.protocol_version ?? d?.protocol_version
      if (v != null) this.loginProtocol = Number(v)
    })
    conn.once('close', () => {
      if (!this.started && !this.rejected) this.game.log('⚠️ ' + (this.name !== '?' ? this.name : '(名前の前)') + 'が入る途中で切れました(' + via + (this.loginProtocol ? '・プロトコル ' + this.loginProtocol : '') + (this.joined ? '・ログイン後' : '・ログイン前') + ')')
    })
    let early = 0
    conn.on('packet', des => {
      // (Minecraft が「受け取ったパケットがおかしい」と知らせてきたら、中身をそのまま記録する)
      if (des.data.name === 'packet_violation_warning') this.game.log('⚠️ ' + this.name + ' から「パケットがおかしい」: ' + JSON.stringify(des.data.params, (k, v) => typeof v === 'bigint' ? v.toString() : v))
      if (!this.joined && early++ < 8) this.game.log('   ← (入る前) ' + des.data.name)
      if (process.env.MCSERVER_TRACE && !/^(player_auth_input|tick_sync)$/.test(des.data.name)) this.game.log('   ← ' + des.data.name)
      try { this.onPacket(des.data.name, des.data.params) } catch (e) { this.game.log('⚠️ ' + this.name + ' の ' + des.data.name + ' でエラー: ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' / ')) }
    })
  }

  // 自分の体の状態(空気の量・当たり判定・重力など)。BDS が送る形をそのまま使い、名前だけ入れかえる。
  // (これを送らないと空気が 0 のままで、本物の Minecraft はずっと水の中にいるように泡を出していた)
  sendSelfData() {
    const pm = (this.vreg || this.r).load('player_metadata')
    const md = (Array.isArray(pm) ? pm : pm.metadata).map(e => {
      if (e.key === 'nametag') return { ...e, value: this.name }
      // (呼吸している印。OFF だと空気が減っていく扱いになり、地上でもずっと泡が出ていた)
      if (e.key === 'flags') return { ...e, value: { ...e.value, _value: BigInt(e.value._value) | (1n << 35n), breathing: true } }
      if (e.type === 'long') return { ...e, value: e.value && typeof e.value === 'object' ? { ...e.value, _value: BigInt(e.value._value) } : BigInt(e.value) }
      return e
    })
    this.send('set_entity_data', { runtime_entity_id: this.id, metadata: md, properties: { ints: [], floats: [] }, tick: BigInt(this.game.tickCount || 0) })
  }

  send(name, params) {
    if (process.env.MCSERVER_TRACE && !/^(level_chunk|network_chunk_publisher_update|move_player|set_time)$/.test(name)) this.game.log('   → ' + name)
    // (自分あての瞬間移動・リスポーン・ノックバックは、動きの見張りにも伝える)
    if (this.moveCheck) {
      if (name === 'set_entity_motion' && BigInt(params.runtime_entity_id) === BigInt(this.id)) this.moveCheck.onMotion(params.velocity)
      else if ((name === 'move_player' && Number(params.runtime_id) === Number(this.id) && params.mode !== 'normal') || name === 'respawn') this.moveCheck.onTeleport({ x: params.position.x, y: params.position.y - EYE, z: params.position.z })
      else if (name === 'set_player_game_type') this.moveCheck.grace = Math.max(this.moveCheck.grace, 10)
    }
    // (入り終わるまでは1つずつすぐ送る。BDS と同じく小分けにする。まとめると 200KB をこえる1つのかたまりになり、
    //  iOS の Minecraft が受け取れなかった)
    if (this.bridge) params = this.bridge.out(name, params) // (版がちがう人: アイテムの番号をその人の版に読みかえる)
    try { if (!this.spawned && this.conn.write) this.conn.write(name, params); else this.conn.queue(name, params) } catch (e) { this.game.log('⚠️ ' + name + ' を送れない: ' + e.message) }
  }

  tell(text) {
    this.send('text', { needs_translation: false, category: 'message_only', type: 'raw', message: text, xuid: '', platform_chat_id: '', has_filtered_message: false })
  }

  kick(reason) {
    try { this.conn.disconnect(reason) } catch (_) {}
  }

  get gamemodeName() { return this.gamemode }
  eyePos() { return { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z } }

  // ---- 入る ----
  onJoin() {
    const g = this.game
    const u = this.conn.getUserData?.() || this.conn.userData || {}
    this.name = String(this.conn.profile?.name || u.displayName || 'Player').slice(0, 32)
    this.uuid = this.conn.profile?.uuid || u.identity
    this.authed = !!this.conn.authentication?.authenticated
    this.xuid = this.authed ? String(this.conn.profile?.xuid || u.XUID || '') : ''
    this.client = this.conn.skinData || {}
    // その人の Minecraft の版(protocol-ext.js が決めた)。本体とちがう版なら、その版の表と読みかえを使う
    if (this.conn.mcVersion && this.conn.mcVersion !== g.registry.version) {
      this.vreg = g.registryFor(this.conn.mcVersion)
      this.bridge = this.vreg.bridge
      g.log('   ' + this.name + ' は ' + this.conn.mcVersion + ' の Minecraft(サーバーは ' + g.registry.version + ')。その版の形で話します')
    }
    const reject = why => { this.rejected = true; this.game.log('🚫 ' + this.name + ' を断りました: ' + why); this.kick(why) }
    if (!this.name.trim() || /["\x00-\x1f]/.test(this.name)) return reject('その名前は使えません')
    if (g.stopping) return reject('サーバーを止めています')
    if (g.config.whitelist.length && !g.config.whitelist.some(n => n.toLowerCase() === this.name.toLowerCase())) return reject('このサーバーの許可リストに入っていません')
    if (g.config.onlineMode && !this.authed) return reject('このサーバーは Xbox のログインが必要です')
    // 同じ名前の人がもういる: Xbox で同じ本人なら古いほうを外す(入り直し)。そうでなければ、あとから来たほうを断る
    // (アカウントなしなら名前はだれでも名乗れるので、入っている人を追い出せないようにする)
    const others = [...g.players.values(), ...g.connecting].filter(p => p !== this && p.joined && !p.closed)
    const sameAccount = this.authed ? others.find(p => p.authed && p.xuid === this.xuid) : null
    const sameName = others.find(p => p !== sameAccount && p.name.toLowerCase() === this.name.toLowerCase())
    if (sameName) {
      if (this.authed && !sameName.authed) sameName.leave('Xbox で入った本人が来ました')
      else return reject('その名前の人はもう入っています')
    }
    if (sameAccount) {
      // 同じ本人の入り直し: 古いほうの今の状態をそのまま引き継いでから外す
      // (保存が終わる前に新しいほうが古い保存を読む・保存に失敗して持ち物が巻き戻る、を防ぐ)
      if (!sameAccount.started && sameAccount.inherited) this.inherited = sameAccount.inherited // (入り直しが重なったとき)
      if (sameAccount.started) {
        // (作業台の上・カーソルの物を持ち物に戻してから引き継ぐ。入りきらない分は足もとに落とす)
        sameAccount.closeChest(false)
        for (const item of sameAccount.inventory.returnUi()) g.dropItem(item, sameAccount.pos)
        this.inherited = sameAccount.snapshot()
      }
      sameAccount.leave('同じアカウントで別の場所から入りました')
    }
    // 人数(入りかけの人も数える。同時に入って、最大人数をこえないように)
    const count = g.players.size + [...g.connecting].filter(p => p !== this && p.joined && !p.closed && !p.spawned).length
    if (count >= g.config.maxPlayers) return reject('満員です')
    this.joined = true
    this.joinedAt = Date.now()
    this.send('play_status', { status: 'login_success' })
    // (アドオンのリソースパックを知らせる。Minecraft が持っていなければ、このあと送る)
    const { protoUuid } = require('./addons')
    const packs = g.addons?.resourcePacks || []
    this.send('resource_packs_info', {
      must_accept: !!g.config.forceResourcePacks, has_addons: false, has_scripts: false, disable_vibrant_visuals: false,
      world_template: { uuid: '00000000-0000-0000-0000-000000000000', version: '0.0.0' },
      texture_packs: packs.map(pk => ({ uuid: protoUuid(pk.uuid), version: pk.version, size: BigInt(pk.size), content_key: '', sub_pack_name: '', content_identity: pk.uuid, has_scripts: false, addon_pack: false, rtx_enabled: false, cdn_url: '' }))
    })
  }

  // リソースパックを送る(Minecraft が「ほしい」と言った物)
  sendPackInfo(ids) {
    const packs = this.game.addons?.resourcePacks || []
    for (const id of ids || []) {
      const [uuid] = String(id).split('_')
      const pk = packs.find(p => p.uuid === uuid)
      if (!pk) continue
      const chunk = 256 * 1024
      this.send('resource_pack_data_info', { pack_id: pk.uuid + '_' + pk.version, max_chunk_size: chunk, chunk_count: Math.ceil(pk.size / chunk), size: BigInt(pk.size), hash: pk.hash, is_premium: false, pack_type: 'resources' })
    }
  }

  sendPackChunk(p) {
    const packs = this.game.addons?.resourcePacks || []
    const [uuid] = String(p.pack_id).split('_')
    const pk = packs.find(x => x.uuid === uuid)
    if (!pk) return
    const chunk = 256 * 1024
    const i = p.chunk_index >>> 0
    const start = i * chunk
    if (start >= pk.size) return
    this.send('resource_pack_chunk_data', { pack_id: p.pack_id, chunk_index: i, progress: BigInt(start), payload: pk.zip.slice(start, start + chunk) })
  }

  onPacket(name, p) {
    if (this.rejected || this.closed) return
    if (this.bridge) p = this.bridge.in(name, p) // (版がちがう人: その人の版の番号を、サーバーの版に読みかえる)
    // 入り終わるまでは、入る流れのパケットだけ受け付ける
    if (!this.joined) return
    if (!this.started && name !== 'resource_pack_client_response' && name !== 'resource_pack_chunk_request') return
    if (!this.spawned && !['request_chunk_radius', 'set_local_player_as_initialized', 'player_auth_input', 'resource_pack_client_response', 'resource_pack_chunk_request', 'disconnect'].includes(name)) return
    switch (name) {
      case 'resource_pack_chunk_request': return this.sendPackChunk(p)
      case 'modal_form_response': return this.game.scripts?.onFormResponse(this, p)
      case 'resource_pack_client_response':
        if (p.response_status === 'send_packs' && (p.resourcepackids || []).length) return this.sendPackInfo(p.resourcepackids)
        if (p.response_status === 'have_all_packs' || p.response_status === 'send_packs') {
          const rps = (this.game.addons?.resourcePacks || []).map(pk => ({ uuid: pk.uuid, version: pk.version, name: pk.name }))
          this.send('resource_pack_stack', { must_accept: false, resource_packs: rps, game_version: '*', experiments: [], experiments_previously_used: false, has_editor_packs: false })
        } else if (p.response_status === 'completed' && !this.started) {
          this.startGame()
        }
        return
      case 'request_chunk_radius': return this.setRadius(p.chunk_radius)
      case 'set_local_player_as_initialized': return this.spawnSent ? this.onSpawned() : undefined
      case 'player_auth_input': return this.onInput(p)
      case 'inventory_transaction': return this.onTransaction(p.transaction)
      case 'item_stack_request': return this.onStackRequests(p.requests)
      case 'mob_equipment': return this.onEquip(p)
      case 'text': return this.onText(p)
      case 'command_request': return this.onCommand(p)
      case 'animate': if (p.action_id === 'swing_arm') this.game.broadcast('animate', { ...p, runtime_entity_id: this.id }, this); return
      case 'interact': return this.onInteract(p)
      case 'container_close': return this.onContainerClose(p)
      case 'respawn': return this.onRespawn(p)
      case 'player_action': return this.onAction(p)
      case 'set_player_game_type': return
      case 'emote': this.game.broadcast('emote', { ...p, entity_id: this.id }, this); return
      case 'disconnect': try { this.conn.close('disconnect') } catch (_) {} return
    }
  }

  startGame() {
    const g = this.game
    const r = this.r
    this.started = true
    // 保存の名前: Xbox の人は XUID、アカウントなしの人は名前(別々にして、名前を名乗っても人の持ち物を取れないようにする)
    this.saveKey = this.authed && this.xuid ? 'xuid-' + this.xuid : 'offline-' + this.name.toLowerCase()
    const saved = this.inherited || g.world.loadPlayer(this.saveKey)
    const spawn = g.world.spawn
    this.pos = saved?.pos || { x: spawn.x + 0.5, y: spawn.y, z: spawn.z + 0.5 }
    this.yaw = saved?.yaw || 0
    this.gamemode = saved?.gamemode || g.config.gamemode
    this.health = saved?.health ?? 20
    if (this.health <= 0) { this.health = 20; this.pos = { x: spawn.x + 0.5, y: spawn.y, z: spawn.z + 0.5 } }
    require('./food').init(this, saved) // (空腹)
    for (const item of this.inventory.load(saved?.inventory) || []) g.dropItem(item, this.pos)
    this.op = g.opOf(this)

    const sg = (this.vreg || r).load('start_game')
    Object.assign(sg, {
      entity_id: this.id,
      runtime_entity_id: this.id,
      player_gamemode: this.gamemode,
      player_position: this.eyePos(),
      rotation: { x: this.pitch, z: this.yaw },
      seed: [0, g.world.seed >>> 0],
      biome_type: 0,
      biome_name: 'minecraft:plains',
      dimension: 'overworld',
      generator: g.world.level.type === 'flat' ? 2 : 1,
      world_gamemode: g.config.gamemode,
      difficulty: difficulty(g.config.difficulty),
      spawn_position: { x: spawn.x, y: spawn.y, z: spawn.z },
      achievements_disabled: true,
      day_cycle_stop_time: g.world.time | 0,
      is_multiplayer: true,
      broadcast_to_lan: true,
      enable_commands: true,
      permission_level: this.op ? 'operator' : 'member',
      level_id: g.config.world,
      world_name: g.config.motd || g.config.name,
      current_tick: [0, g.tickCount],
      multiplayer_correlation_id: 'bdsbot-' + Math.random().toString(16).slice(2),
      server_authoritative_inventory: true,
      server_authoritative_block_breaking: true,
      block_network_ids_are_hashes: true,
      // (ブロック一覧の照合用の数字。0 にすると Minecraft は照合しない。BDS 1.26.66 の値のままだと、
      //  版が少し違う Minecraft(iOS の 1.26.62 など)が「Block」のエラーで入れなかった)
      block_pallette_checksum: [0, 0],
      ...(/block_properties/.test(process.env.MCSERVER_SKIP || '') ? { block_properties: [] } : {}),
      engine: (this.vreg || r).version === '1.26.60' ? '1.26.66' : (this.vreg || r).version,
      server_identifier: '',
      world_identifier: '',
      owner_identifier: ''
    })
    for (const rule of sg.gamerules) {
      if (rule.name === 'keepInventory') rule.value = !!g.config.keepInventory
      if (rule.name === 'pvp') rule.value = g.config.pvp !== false
      if (rule.name === 'doMobSpawning') rule.value = false
      if (rule.name === 'showCoordinates') rule.value = true
      if (rule.name === 'doDayLightCycle') rule.value = g.config.daylightCycle !== false
    }
    this.send('player_list', { records: [this.listRecord()] })
    // (ジグソー構造のデータ。本物の Minecraft はこれが届かないと「サーバーからの構造データがない(Boat)」で入れない)
    this.send('jigsaw_structure_data', (this.vreg || r).load('jigsaw_structure_data'))
    if (!/voxel/.test(process.env.MCSERVER_SKIP || '')) this.send('voxel_shapes', (this.vreg || r).load('voxel_shapes')) // (BDS と同じく start_game の前に。新しい形のブロックの当たり判定)
    this.send('start_game', sg)
    { const sp = (this.vreg || r).load('sync_entity_property'); for (const p of Array.isArray(sp) ? sp : [sp]) this.send('sync_entity_property', p) }
    this.send('item_registry', (this.vreg || r).load('item_registry'))
    this.send('set_spawn_position', { spawn_type: 'world', player_position: { x: spawn.x, y: spawn.y, z: spawn.z }, dimension: 0, world_position: { x: spawn.x, y: spawn.y, z: spawn.z } })
    this.send('set_time', { time: g.world.time | 0 })
    this.send('set_difficulty', { difficulty: difficulty(g.config.difficulty) })
    this.send('set_commands_enabled', { enabled: true })
    this.send('update_adventure_settings', { no_pvm: false, no_mvp: false, immutable_world: false, show_name_tags: true, auto_jump: true })
    this.sendAbilities()
    this.send('biome_definition_list', (this.vreg || r).load('biome_definition_list'))
    this.send('available_entity_identifiers', (this.vreg || r).load('available_entity_identifiers'))
    this.send('camera_presets', (this.vreg || r).load('camera_presets'))
    this.send('camera_aim_assist_presets', (this.vreg || r).load('camera_aim_assist_presets'))
    this.sendAttributes()
    this.send('creative_content', (this.vreg || r).load('creative_content'))
    this.send('trim_data', (this.vreg || r).load('trim_data'))
    this.sendInventory()
    this.send('crafting_data', (this.vreg || r).load('crafting_data'))
    this.send('available_commands', commandList(this))
    this.sendSelfData()
    this.send('player_list', { records: [...g.players.values()].map(p => p.listRecord()) })
    this.listed = new Set([...g.players.values()].map(p => p.uuid))
    g.log('➡️ ' + this.name + ' が入ってきています(' + this.via + (this.authed ? '・Xbox' : '・アカウントなし') + ')')
  }

  listRecord() {
    return {
      type: 'add', legacy_type: 0, uuid: this.uuid, entity_unique_id: this.id, username: this.name, xbox_user_id: this.xuid,
      play_fab_id: this.client.PlayFabId || '', platform_chat_id: '', build_platform: this.client.DeviceOS ?? 0,
      skin_data: this.skin(), is_teacher: false, is_host: false, is_subclient: false, player_color: -1
    }
  }

  // ログインのときの見た目を、通信の形に直す(直せなければ、ふつうのスキン画像だけにする)
  skin() {
    if (this._skin) return this._skin
    try { return this.makeSkin() } catch (_) {
      // (おかしな見た目のデータ: ふつうの見た目にする)
      return (this._skin = this.defaultSkin())
    }
  }

  defaultSkin() {
    return {
      skin_id: 'Standard_Custom', skin_resource_pack: '{"geometry":{"default":"geometry.humanoid.custom"}}', skin_data: { width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 0xaa) },
      animations: [], cape_data: { width: 0, height: 0, data: Buffer.alloc(0) }, geometry_data: 'null\n', geometry_data_version: '0.0.0', animation_data: '', cape_id: '',
      full_skin_id: 'skin-' + this.id, arm_size: 'wide', skin_color: 0, personal_pieces: [], piece_tint_colors: [], premium: false, persona: false, cape_on_classic: false,
      primary_user: true, overriding_player_appearance: false, trusted: 'false', profile_hash: ''
    }
  }

  makeSkin() {
    const c = this.client && typeof this.client === 'object' ? this.client : {}
    const b64 = s => (s ? Buffer.from(s, 'base64') : Buffer.alloc(0))
    const text = s => (s ? Buffer.from(s, 'base64').toString() : '')
    const image = (w, h, d) => ({ width: w || 0, height: h || 0, data: b64(d) })
    const base = {
      skin_id: c.SkinId || 'Standard_Custom',
      skin_resource_pack: text(c.SkinResourcePatch) || '{"geometry":{"default":"geometry.humanoid.custom"}}',
      skin_data: c.SkinData ? image(c.SkinImageWidth, c.SkinImageHeight, c.SkinData) : { width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 0xaa) },
      animations: [],
      cape_data: image(0, 0, ''),
      geometry_data: text(c.SkinGeometryData) || 'null\n',
      geometry_data_version: text(c.SkinGeometryDataEngineVersion) || '0.0.0',
      animation_data: text(c.SkinAnimationData),
      cape_id: '',
      full_skin_id: (c.SkinId || 'skin') + '-' + this.id,
      arm_size: c.ArmSize === 'slim' ? 'slim' : 'wide',
      skin_color: 0,
      personal_pieces: [],
      piece_tint_colors: [],
      premium: !!c.PremiumSkin,
      persona: false,
      cape_on_classic: !!c.CapeOnClassicSkin,
      primary_user: true,
      overriding_player_appearance: !!c.OverrideSkin,
      trusted: 'false',
      profile_hash: ''
    }
    const full = {
      ...base,
      animations: (c.AnimatedImageData || []).map(a => ({ skin_image: image(a.ImageWidth, a.ImageHeight, a.Image), animation_type: a.Type | 0, animation_frames: +a.Frames || 0, expression_type: a.AnimationExpression | 0 })),
      cape_data: image(c.CapeImageWidth, c.CapeImageHeight, c.CapeData),
      cape_id: c.CapeId || '',
      personal_pieces: (c.PersonaPieces || []).map(pp => ({ piece_id: pp.PieceId, piece_type: String(pp.PieceType).replace(/^persona_/, ''), pack_id: pp.PackId, is_default_piece: !!pp.IsDefault, product_id: pp.ProductId || '' })),
      piece_tint_colors: (c.PieceTintColors || []).map(tc => ({ piece_type: String(tc.PieceType).replace(/^persona_/, ''), colors: (tc.Colors || []).slice(0, 4).map(col => parseInt(String(col).replace('#', ''), 16) | 0) })),
      persona: !!c.PersonaSkin
    }
    // 送れる形か、先に試す(送るときに失敗すると、ほかの人にも届かなくなる)
    for (const skin of [full, base]) {
      try {
        this.conn.serializer.createPacketBuffer({ name: 'player_skin', params: { uuid: this.uuid || '00000000-0000-0000-0000-000000000000', skin, skin_name: '', old_skin_name: '', is_verified: true } })
        return (this._skin = skin)
      } catch (_) {}
    }
    return (this._skin = this.defaultSkin())
  }

  abilities() {
    const creative = this.gamemode === 'creative'
    const spectator = this.gamemode === 'spectator'
    const flags = {
      build: !spectator && this.gamemode !== 'adventure', mine: !spectator && this.gamemode !== 'adventure', doors_and_switches: !spectator, open_containers: !spectator,
      attack_players: !spectator, attack_mobs: !spectator, operator_commands: this.op, teleport: this.op,
      invulnerable: creative || spectator, flying: spectator, may_fly: creative || spectator, instant_build: creative,
      lightning: false, fly_speed: false, walk_speed: false, muted: false, world_builder: false, no_clip: spectator, privileged_builder: false, vertical_fly_speed: false
    }
    const all = Object.fromEntries(Object.keys(flags).map(k => [k, true]))
    return { allowed: all, enabled: flags }
  }

  sendAbilities() {
    const { allowed, enabled } = this.abilities()
    this.send('update_abilities', {
      entity_unique_id: this.id,
      permission_level: this.op ? 'operator' : 'member',
      command_permission: this.op ? 'operator' : 'normal',
      abilities: [{ type: 'base', allowed, enabled, fly_speed: 0.05, vertical_fly_speed: 1, walk_speed: 0.1 }]
    })
  }

  // 空腹の値だけ送る
  sendFood() {
    const attrs = [['minecraft:player.hunger', this.food, 0, 20, 20], ['minecraft:player.saturation', this.saturation, 0, 20, 5], ['minecraft:player.exhaustion', Math.min(5, this.exhaustion || 0), 0, 5, 0]]
      .map(([name, current, min, max, def]) => ({ min, max, current, default_min: min, default_max: max, default: def, name, modifiers: [] }))
    this.send('update_attributes', { runtime_entity_id: this.id, attributes: attrs, tick: BigInt(this.game.tickCount) })
  }

  sendHealthOnly() {
    this.send('update_attributes', { runtime_entity_id: this.id, attributes: [{ min: 0, max: 20, current: Math.max(0, this.health), default_min: 0, default_max: 20, default: 20, name: 'minecraft:health', modifiers: [] }], tick: BigInt(this.game.tickCount) })
  }

  sendAttributes() {
    const attrs = [
      ['minecraft:health', this.health, 0, 20, 20],
      ['minecraft:player.hunger', this.food ?? 20, 0, 20, 20],
      ['minecraft:player.saturation', this.saturation ?? 5, 0, 20, 5],
      ['minecraft:player.exhaustion', Math.min(5, this.exhaustion || 0), 0, 5, 0],
      ['minecraft:player.level', 0, 0, 24791, 0],
      ['minecraft:player.experience', 0, 0, 1, 0],
      ['minecraft:movement', this.sprinting ? 0.13 : 0.1, 0, 3.4028234663852886e38, 0.1],
      ['minecraft:underwater_movement', 0.02, 0, 3.4028234663852886e38, 0.02],
      ['minecraft:lava_movement', 0.02, 0, 3.4028234663852886e38, 0.02],
      ['minecraft:absorption', 0, 0, 16, 0]
    ].map(([name, current, min, max, def]) => ({ min, max, current, default_min: min, default_max: max, default: def, name, modifiers: [] }))
    this.send('update_attributes', { runtime_entity_id: this.id, attributes: attrs, tick: BigInt(this.game.tickCount) })
  }

  sendHealth() {
    this.send('update_attributes', { runtime_entity_id: this.id, attributes: [{ min: 0, max: 20, current: Math.max(0, this.health), default_min: 0, default_max: 20, default: 20, name: 'minecraft:health', modifiers: [] }], tick: BigInt(this.game.tickCount) })
  }

  sendInventory() {
    const inv = this.inventory
    const content = (window_id, items) => this.send('inventory_content', { window_id, input: items.map(wire), container: { container_id: 'anvil_input' }, storage_item: { ...EMPTY } })
    content('inventory', inv.inv)
    content('armor', inv.armor)
    content('offhand', inv.offhand)
    this.send('player_hotbar', { selected_slot: inv.selected, window_id: 'inventory', select_slot: true })
  }

  sendSlots(slots) {
    for (const slot of new Set(slots)) {
      this.send('inventory_slot', { window_id: 'inventory', slot, container: { container_id: 'anvil_input' }, storage_item: { ...EMPTY }, item: wire(this.inventory.inv[slot]) })
    }
  }

  setRadius(want) {
    const max = this.game.config.viewDistance
    this.radius = Math.max(2, Math.min(want || max, max))
    this.send('chunk_radius_update', { chunk_radius: this.radius })
    this.center = null // 送るチャンクを選び直す
  }

  // ---- 毎 tick ----
  tick() {
    if (!this.spawned && !this.closed && Date.now() - this.createdAt > 90000) {
      this.rejected = true
      return this.leave('入るのに時間がかかりすぎました')
    }
    if (!this.radius || !this.started) return
    if (this.spawned && this.game.tickCount % 10 === 0) this.checkWorkbench()
    if (this.spawned) require('./food').tick(this, this.game)
    const cx = Math.floor(this.pos.x) >> 4, cz = Math.floor(this.pos.z) >> 4
    if (!this.center || this.center.x !== cx || this.center.z !== cz) {
      this.center = { x: cx, z: cz }
      this.send('network_chunk_publisher_update', { coordinates: { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y), z: Math.floor(this.pos.z) }, radius: this.radius * 16, saved_chunks: [] })
      const want = []
      const r = this.radius
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (dx * dx + dz * dz <= r * r) want.push([cx + dx, cz + dz, dx * dx + dz * dz])
      const keep = new Set(want.map(([x, z]) => x + ',' + z))
      for (const k of this.loaded) if (!keep.has(k)) this.loaded.delete(k)
      this.queue = want.filter(([x, z]) => !this.loaded.has(x + ',' + z)).sort((a, b) => a[2] - b[2])
    }
    // 1 tick に送るのは近い順に数個まで(一度に送りすぎると、スマホの通信があふれる)
    let budget = this.spawned ? 4 : 12
    while (budget-- > 0 && this.queue.length) {
      const [x, z] = this.queue.shift()
      this.sendChunk(x, z)
    }
    // まわりのチャンクを送り終えたら、出てきてよいと知らせる
    if (!this.spawnSent && !this.queue.length) {
      this.spawnSent = true
      this.send('respawn', { position: this.eyePos(), state: 1, runtime_entity_id: 0n })
      this.send('play_status', { status: 'player_spawn' })
    }
  }

  sendChunk(x, z) {
    const c = this.game.world.chunk(x, z)
    const { count, payload } = c.encode()
    this.send('level_chunk', { x, z, dimension: 0, sub_chunk_count: count, cache_enabled: false, blobs: [], payload, client_biome_update: false })
    this.loaded.add(x + ',' + z)
  }

  onSpawned() {
    if (this.spawned) return
    const g = this.game
    this.spawned = true
    g.connecting.delete(this)
    g.players.set(this.id, this)
    // 入っている間に出入りした人の分、一覧を合わせ直す(start_game のときに送った一覧は古い)
    const now = new Set([...g.players.values()].map(p => p.uuid))
    const gone = [...(this.listed || [])].filter(u => !now.has(u))
    if (gone.length) this.send('player_list', { records: gone.map(uuid => ({ type: 'remove', legacy_type: 1, uuid })) })
    this.send('player_list', { records: [...g.players.values()].filter(p => p !== this).map(p => p.listRecord()) })
    // ほかの人に自分を見せる・ほかの人を自分に見せる
    g.broadcast('player_list', { records: [this.listRecord()] }, this)
    for (const p of g.players.values()) {
      if (p === this) continue
      p.send('add_player', this.addPacket())
      this.send('add_player', p.addPacket())
    }
    for (const e of g.items.values()) this.send('add_item_entity', g.itemEntityPacket(e))
    g.mobs?.showAll(this)
    // (本当の位置をもう一度知らせる。BDS と同じ。bot はこれを待ってから動き始める)
    this.teleport(this.pos)
    g.message('§e' + this.name + ' がゲームに参加しました')
    g.plugins?.fire('join', this)
    if (g.scripts) { const pl = g.scripts.mc.wrapEntity(this); g.scripts.fire('after', 'playerJoin', { playerId: pl.id, playerName: this.name }); g.scripts.fire('after', 'playerSpawn', { player: pl, initialSpawn: true }) }
    this.tell('§aようこそ ' + g.config.name + ' へ! §7/help でコマンドの一覧')
    g.emit('join', this)
  }

  addPacket() {
    const { allowed, enabled } = this.abilities()
    return {
      uuid: this.uuid, username: this.name, runtime_id: this.id, platform_chat_id: '', position: this.eyePos(), velocity: { x: 0, y: 0, z: 0 },
      pitch: this.pitch, yaw: this.yaw, head_yaw: this.headYaw, held_item: wire(this.inventory.held()), gamemode: this.gamemode,
      // (当たり判定の大きさと名前。無いと大きさ 0 になり、ほかの人を殴れない)
      metadata: [{ key: 'flags', type: 'long', legacy_type: 7, value: { breathing: true, has_collision: true, affected_by_gravity: true, can_show_nametag: true, always_show_nametag: true, sneaking: !!this.sneaking } },
        { key: 'nametag', type: 'string', legacy_type: 4, value: this.name },
        { key: 'boundingbox_width', type: 'float', legacy_type: 3, value: 0.6 },
        { key: 'boundingbox_height', type: 'float', legacy_type: 3, value: 1.8 },
        { key: 'scale', type: 'float', legacy_type: 3, value: 1 }],
      properties: { ints: [], floats: [] }, unique_id: this.id, permission_level: 'member', command_permission: 'normal',
      abilities: [{ type: 'base', allowed, enabled, fly_speed: 0.05, vertical_fly_speed: 1, walk_speed: 0.1 }], links: [], passenger_of_block: null, device_id: '',
      // (端末の種類: 本人のログインの値を使う。'Undefined'(0) は本物の Minecraft が「enum の値がおかしい」と切る)
      device_os: DEVICE_OS[this.client.DeviceOS] || 'Android'
    }
  }

  // ---- 動き ----
  onInput(p) {
    if (!this.spawned) return
    const feet = { x: p.position.x, y: p.position.y - EYE, z: p.position.z }
    p.input_data = flagsOf(p.input_data)
    this.sneaking = !!p.input_data.sneaking
    // 走り始め・走りやめ: 歩く速さ(minecraft:movement)を 0.13 / 0.1 にして送る(BDS と同じ。Minecraft はこの値で加速する)
    const sprint = p.input_data.start_sprinting ? true : p.input_data.stop_sprinting ? false : this.sprinting
    if (!!sprint !== !!this.sprinting) {
      this.sprinting = !!sprint
      this.send('update_attributes', { runtime_entity_id: this.id, attributes: [{ min: 0, max: 3.4028234663852886e38, current: this.sprinting ? 0.13 : 0.1, default_min: 0, default_max: 3.4028234663852886e38, default: 0.1, name: 'minecraft:movement', modifiers: [] }], tick: BigInt(this.game.tickCount) })
    }
    const sane = Number.isFinite(feet.x + feet.y + feet.z + p.yaw + p.pitch + p.head_yaw) && Math.abs(feet.x) < 3e7 && Math.abs(feet.z) < 3e7 && feet.y > -1000 && feet.y < 2000
    if (!sane) return
    if (this.alive) {
      // 動きの見張り(BDS と同じ「サーバーが計算し直して比べる」。ずれが続けば正しい位置へ戻す)
      const mv = (this.moveCheck ||= new (require('./movement').MoveCheck)(this))
      const fixed = mv.check(p, p.input_data, feet)
      if (fixed) { feet.x = fixed.x; feet.y = fixed.y; feet.z = fixed.z }
      const dy = feet.y - this.pos.y
      // (疲れ: 走ると 1 マスで 0.1、ジャンプで 0.05(走りながらは 0.2)。Java 版と同じ)
      const food = require('./food')
      const moved = Math.hypot(feet.x - this.pos.x, feet.z - this.pos.z)
      if (p.input_data.sprinting && moved < 2) food.exhaust(this, moved * 0.1)
      if (p.input_data.start_jumping) food.exhaust(this, p.input_data.sprinting ? 0.2 : 0.05)
      this.pos = feet
      this.yaw = p.yaw
      this.pitch = p.pitch
      this.headYaw = p.head_yaw
      this.trackFall(dy, p)
    }
    if (p.block_action) for (const a of p.block_action) this.onBlockAction(a)
    if (p.transaction?.data) this.onUseItem(p.transaction.data)
    if (p.item_stack_request) this.onStackRequests([p.item_stack_request])
    // 動いたら、ほかの人に知らせる
    const last = this.lastBroadcast
    if (!last || last.x !== feet.x || last.y !== feet.y || last.z !== feet.z || last.yaw !== p.yaw || last.pitch !== p.pitch || last.headYaw !== p.head_yaw) {
      this.lastBroadcast = { ...feet, yaw: p.yaw, pitch: p.pitch, headYaw: p.head_yaw }
      this.game.broadcast('move_player', { runtime_id: Number(this.id), position: this.eyePos(), pitch: this.pitch, yaw: this.yaw, head_yaw: this.headYaw, mode: 'normal', on_ground: this.onGround, ridden_runtime_id: 0, tick: BigInt(this.game.tickCount) }, this)
    }
    if (this.pos.y < -128 && this.alive) this.damage(1000, 'の下に落ちた')
  }

  // 落ちた高さで傷を受ける(サバイバル・アドベンチャー)
  trackFall(dy, p) {
    const flags = p.input_data || {}
    const ground = !!(flags.vertical_collision && dy <= 0)
    this.onGround = ground
    const block = this.r.blockName(this.game.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y), Math.floor(this.pos.z)))
    if (/water|ladder|vine|scaffolding|cobweb/.test(block) || flags.start_flying || this.gamemode === 'creative' || this.gamemode === 'spectator') { this.fallStart = null; return }
    if (!ground) {
      if (dy < 0 && this.fallStart === null) this.fallStart = this.pos.y - dy
      if (dy > 0) this.fallStart = null
      return
    }
    if (this.fallStart !== null) {
      const dist = this.fallStart - this.pos.y
      this.fallStart = null
      if (dist > 3.5) this.damage(Math.floor(dist - 3), 'は高い所から落ちた')
    }
  }

  damage(amount, why = 'は死んだ', attacker = null) {
    if (!this.alive || this.gamemode === 'creative' || this.gamemode === 'spectator') return
    const S = this.game.scripts
    const src = { cause: attacker ? 'entityAttack' : /落ち/.test(why) ? 'fall' : 'none', damagingEntity: attacker && attacker.pos ? S?.mc.wrapEntity(attacker) : undefined }
    if (S?.has('before', 'entityHurt')) { const ev = S.fire('before', 'entityHurt', { hurtEntity: S.mc.wrapEntity(this), damage: amount, damageSource: src, cancel: false }); if (ev.cancel) return; amount = ev.damage }
    this.health = Math.max(0, this.health - amount)
    if (S) { S.fire('after', 'entityHurt', { hurtEntity: S.mc.wrapEntity(this), damage: amount, damageSource: src }); S.fire('after', 'entityHealthChanged', { entity: S.mc.wrapEntity(this), oldValue: this.health + amount, newValue: this.health }) }
    if (this.health <= 0 && S) S.fire('after', 'entityDie', { deadEntity: S.mc.wrapEntity(this), damageSource: src })
    this.sendHealth()
    this.game.broadcast('entity_event', { runtime_entity_id: this.id, event_id: 'hurt_animation', data: 0 })
    if (this.health <= 0) this.die(attacker ? 'は ' + attacker.name + ' に倒された' : why)
  }

  die(why) {
    this.alive = false
    const g = this.game
    g.plugins?.fire('death', this, why)
    this.closeChest(true)
    if (this.window) { this.send('container_close', { window_id: this.window.id, window_type: this.window.type, server: true }); this.window = null }
    // (作業台の上・カーソルの物: 持ち物に戻す。入りきらない分は足もとに落とす。持ち物を落とすときは、戻した物も一緒に落ちる)
    for (const item of this.inventory.returnUi()) g.dropItem(item, this.pos)
    if (g.config.keepInventory) this.sendInventory()
    g.message('§c' + this.name + ' ' + why)
    g.broadcast('entity_event', { runtime_entity_id: this.id, event_id: 'death_animation', data: 0 })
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
    const s = g.world.spawn
    this.send('respawn', { position: { x: s.x + 0.5, y: s.y + EYE, z: s.z + 0.5 }, state: 1, runtime_entity_id: this.id })
  }

  onRespawn(p) {
    if (this.alive) return
    // (クライアントが「リスポーン」を押した: state 2)
    if (p.state !== 2) return
    const s = this.game.world.spawn
    this.pos = { x: s.x + 0.5, y: s.y, z: s.z + 0.5 }
    this.health = 20
    this.alive = true
    this.fallStart = null
    this.safeUntil = Date.now() + 5000 // (起き上がってすぐはモブに狙われない)
    require('./food').init(this) // (満腹で起き上がる)
    this.send('respawn', { position: this.eyePos(), state: 1, runtime_entity_id: this.id })
    this.sendAttributes()
    // ほかの人の画面では、倒れたまま(当たり判定なし)になっている。いったん消して、出し直す(BDS と同じ)
    for (const p of this.game.players.values()) {
      if (p === this) continue
      p.send('remove_entity', { entity_id_self: this.id })
      p.send('add_player', this.addPacket())
    }
    this.teleport(this.pos)
    this.game.scripts?.fire('after', 'playerSpawn', { player: this.game.scripts.mc.wrapEntity(this), initialSpawn: false })
  }

  onAction(p) {
    if (p.action === 'respawn' && !this.alive) this.onRespawn({ state: 2 })
  }

  teleport(pos) {
    this.pos = { ...pos }
    this.fallStart = null
    this.center = null
    const params = { runtime_id: Number(this.id), position: this.eyePos(), pitch: this.pitch, yaw: this.yaw, head_yaw: this.headYaw, mode: 'teleport', on_ground: false, ridden_runtime_id: 0, teleport: { cause: 'command', source_entity_type: 0 }, tick: BigInt(this.game.tickCount) }
    this.send('move_player', params)
    this.game.broadcast('move_player', params, this)
  }

  setGamemode(mode) {
    const before = this.gamemode
    this.gamemode = mode
    if (before !== mode && this.game.scripts) { const S = this.game.scripts; S.fire('after', 'playerGameModeChange', { player: S.mc.wrapEntity(this), fromGameMode: cap0(before), toGameMode: cap0(mode) }) }
    this.send('set_player_game_type', { gamemode: mode })
    this.sendAbilities()
    this.game.broadcast('update_player_game_type', { gamemode: mode, player_unique_id: this.id, tick: BigInt(this.game.tickCount) }, this)
  }

  // ---- ブロック ----
  canReach(pos) {
    const e = this.eyePos()
    const dx = pos.x + 0.5 - e.x, dy = pos.y + 0.5 - e.y, dz = pos.z + 0.5 - e.z
    return dx * dx + dy * dy + dz * dz <= REACH * REACH
  }

  onBlockAction(a) {
    if (!this.alive) return
    const creative = this.gamemode === 'creative'
    const same = this.breaking && this.breaking.x === a.position.x && this.breaking.y === a.position.y && this.breaking.z === a.position.z
    if (creative && (a.action === 'start_break' || a.action === 'creative_player_destroy_block' || a.action === 'predict_break')) this.breakBlock(a.position)
    else if (!creative && a.action === 'predict_break') {
      // (サバイバル: 壊し始めた所だけ壊せる。いきなり遠くのブロックを壊す、を止める)
      if (same) this.breakBlock(a.position)
      else this.send('update_block', { position: a.position, block_runtime_id: this.game.world.getBlock(a.position.x, a.position.y, a.position.z), flags: { neighbors: true, network: true }, layer: 0 })
      this.breaking = null
    } else if (a.action === 'start_break' || a.action === 'continue_break' || a.action === 'crack_break') {
      if (a.action === 'start_break' || !this.breaking) this.breaking = { ...a.position }
      // (壊しているひびを、本人とほかの人に見せる。data は 1 tick に進む量(全体で 65535))
      if (a.action === 'start_break') this.game.broadcast('level_event', { event: 'block_start_break', position: a.position, data: Math.max(1, Math.round(65535 / this.breakTicks(a.position))) })
    } else if (a.action === 'abort_break' || a.action === 'stop_break') {
      this.game.broadcast('level_event', { event: 'block_stop_break', position: a.position, data: 0 })
    }
  }

  // ブロックを壊すのにかかる tick(だいたい。かたさ × 道具が合えば 1.5、合わなければ 5 秒 × 20、道具の速さで割る)
  breakTicks(pos) {
    const name = this.r.blockName(this.game.world.getBlock(pos.x, pos.y, pos.z))
    let md = null
    try { md = require('minecraft-data')('bedrock_' + this.r.version) } catch (_) {}
    const custom = this.r.customBlocks?.get(name)
    if (custom) return custom.seconds < 0 ? 1e9 : Math.max(1, Math.round(custom.seconds * 20)) // (アドオンのブロック: 決められた秒数)
    const b = md?.blocksByName?.[name]
    const hardness = b?.hardness ?? 1
    if (hardness <= 0) return 1
    const held = this.inventory.held()?.name || ''
    const tier = /netherite/.test(held) ? 9 : /diamond/.test(held) ? 8 : /iron/.test(held) ? 6 : /stone/.test(held) ? 4 : /gold/.test(held) ? 12 : /wood/.test(held) ? 2 : 1
    const tool = /pickaxe/.test(held) ? 'pickaxe' : /_axe$/.test(held) ? 'axe' : /shovel/.test(held) ? 'shovel' : /hoe/.test(held) ? 'hoe' : ''
    const wants = b?.material || ''
    const right = tool && wants.includes(tool)
    const byHand = !b?.harvestTools || Object.keys(b.harvestTools).length === 0
    const secs = hardness * (byHand || right ? 1.5 : 5) / (right ? tier : 1)
    return Math.max(1, Math.round(secs * 20))
  }

  breakBlock(pos) {
    require('./food').exhaust(this, 0.005)
    const g = this.game
    const world = g.world
    const old = world.getBlock(pos.x, pos.y, pos.z)
    const name = this.r.blockName(old)
    const resync = () => this.send('update_block', { position: pos, block_runtime_id: old, flags: { neighbors: true, network: true }, layer: 0 })
    const states = this.r.blockStates(old)
    if (old === this.r.AIR) return
    if (!this.canReach(pos) || this.gamemode === 'adventure' || this.gamemode === 'spectator' || (name === 'bedrock' && this.gamemode !== 'creative')) return resync()
    if (g.plugins && !g.plugins.fire('blockBreak', this, { x: pos.x, y: pos.y, z: pos.z, name, states })) return resync()
    const S = g.scripts
    const heldSt = S ? S.mc.toStack(this.inventory.held()) : undefined
    const permBefore = S ? S.mc.wrapBlock(pos.x, pos.y, pos.z).permutation : undefined
    if (S?.has('before', 'playerBreakBlock')) { const ev = S.fire('before', 'playerBreakBlock', { player: S.mc.wrapEntity(this), block: S.mc.wrapBlock(pos.x, pos.y, pos.z), itemStack: heldSt, dimension: S.mc.world.getDimension('overworld'), cancel: false }); if (ev.cancel) return resync() }
    // ドアは上下2マスとも消す
    if (/door$/.test(name) && !/trap/.test(name)) {
      const other = { x: pos.x, y: pos.y + (states.upper_block_bit ? -1 : 1), z: pos.z }
      if (this.r.blockName(world.getBlock(other.x, other.y, other.z)) === name) g.setBlock(other.x, other.y, other.z, this.r.AIR)
    }
    const be = world.blockEntity(pos.x, pos.y, pos.z)
    if (be) {
      for (const it of be.items || []) {
        const item = this.chestItem(it)
        if (item) g.dropItem(item, { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 })
      }
    }
    g.setBlock(pos.x, pos.y, pos.z, this.r.AIR)
    if (S) S.fire('after', 'playerBreakBlock', { player: S.mc.wrapEntity(this), block: S.mc.wrapBlock(pos.x, pos.y, pos.z), brokenBlockPermutation: permBefore, itemStackBeforeBreak: heldSt, itemStackAfterBreak: heldSt, dimension: S.mc.world.getDimension('overworld') })
    // (破片と音。data はブロックの番号(ハッシュ)を 32 bit の符号つきにしたもの。そのままだと範囲をこえて送れなかった)
    g.broadcast('level_event', { event: 'particle_destroy', position: { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, data: old | 0 })
    if (this.gamemode === 'survival') {
      for (const d of drops(name, this.inventory.held()?.name || '', this.r)) {
        const item = makeItem(this.r, d.name, d.count)
        if (item) g.dropItem(item, { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, { x: (Math.random() - 0.5) * 0.2, y: 0.2, z: (Math.random() - 0.5) * 0.2 })
      }
    }
  }

  onTransaction(t) {
    if (!t) return
    if (t.transaction_type === 'item_use') return this.onUseItem(t.transaction_data)
    if (t.transaction_type === 'item_use_on_entity') return this.onUseEntity(t.transaction_data)
    // 食べ終わった(統合版は「消費」の合図を送ってくる)
    if (t.transaction_type === 'item_release' && t.transaction_data?.action_type === 'consume') return require('./food').eatHeld(this)
  }

  onUseItem(d) {
    if (!d || !this.alive) return
    if (d.action_type === 'break_block') return this.gamemode === 'creative' ? this.breakBlock(d.block_position) : undefined
    if (d.action_type === 'click_air') return this.useBucket(d) || this.scriptItemUse()
    if (d.action_type !== 'click_block') return
    const pos = d.block_position
    const g = this.game
    const world = g.world
    const clicked = world.getBlock(pos.x, pos.y, pos.z)
    const clickedName = this.r.blockName(clicked)
    if (!this.canReach(pos)) return
    // リスポーンアンカー: グロウストーンで充填(0→4)・充填済みを使うと爆発(オーバーワールド)
    if (clickedName === 'respawn_anchor') {
      const held0 = Number.isInteger(d.hotbar_slot) ? this.inventory.inv[d.hotbar_slot] : null
      g.anchorCharge = g.anchorCharge || new Map()
      const akey = pos.x + ',' + pos.y + ',' + pos.z
      let charge = g.anchorCharge.get(akey) || 0
      if (held0 && held0.name === 'glowstone' && charge < 4) {
        charge++; g.anchorCharge.set(akey, charge)
        try { g.setBlock(pos.x, pos.y, pos.z, this.r.withStates(clicked, { respawn_anchor_charge: charge })) } catch (_) {}
        if (this.gamemode !== 'creative') { held0.count--; if (held0.count <= 0) this.inventory.inv[d.hotbar_slot] = null; this.sendSlots([d.hotbar_slot]) }
        g.broadcast('level_sound_event', { sound_id: 'RespawnAnchorCharge', position: { x: pos.x, y: pos.y, z: pos.z }, extra_data: -1, entity_type: '', is_baby_mob: false, is_global: false, entity_unique_id: -1n })
        return
      }
      if (charge > 0) {
        g.anchorCharge.delete(akey)
        g.setBlock(pos.x, pos.y, pos.z, this.r.AIR)
        g.mobs.explodeAt({ x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, 5, this)
        return
      }
    }
    // スクリプト: ブロックを触った(playerInteractWithBlock・itemUseOn・ブロックの独自部品 onPlayerInteract)
    const S = g.scripts
    if (S) {
      const pl = S.mc.wrapEntity(this), blk = S.mc.wrapBlock(pos.x, pos.y, pos.z), st = S.mc.toStack(this.inventory.inv[d.hotbar_slot])
      const face = ['Down', 'Up', 'North', 'South', 'West', 'East'][d.face] || 'Up'
      if (S.has('before', 'playerInteractWithBlock')) { const ev = S.fire('before', 'playerInteractWithBlock', { player: pl, block: blk, itemStack: st, blockFace: face, faceLocation: d.click_pos, isFirstEvent: true, cancel: false }); if (ev.cancel) return }
      S.fire('after', 'playerInteractWithBlock', { player: pl, block: blk, itemStack: st, beforeItemStack: st, blockFace: face, faceLocation: d.click_pos, isFirstEvent: true })
      if (st) { S.fire('after', 'itemUseOn', { source: pl, block: blk, itemStack: st, blockFace: face, faceLocation: d.click_pos }); S.fire('after', 'itemStartUseOn', { source: pl, block: blk, itemStack: st, blockFace: face }) }
      const comp = this.r.customBlocks?.get(clickedName)?.scriptComponents
      for (const c of comp || []) { try { S.customComponents.block.get(c)?.onPlayerInteract?.({ block: blk, player: pl, dimension: S.mc.world.getDimension('overworld'), face, faceLocation: d.click_pos }) } catch (e) { S.error(e, c + '.onPlayerInteract') } }
      const icomp = this.r.customItems?.find(x => x.name === this.inventory.inv[d.hotbar_slot]?.name)?.scriptComponents
      for (const c of icomp || []) { try { S.customComponents.item.get(c)?.onUseOn?.({ source: pl, block: blk, itemStack: st, blockFace: face, faceLocation: d.click_pos }) } catch (e) { S.error(e, c + '.onUseOn') } }
    }
    // しゃがんでいなければ、触れるブロック(ドア・チェスト・作業台など)を使う
    if (!this.sneaking && this.useBlock(pos, clicked, clickedName)) return
    if (!Number.isInteger(d.hotbar_slot) || d.hotbar_slot < 0 || d.hotbar_slot > 8) return
    const held = this.inventory.inv[d.hotbar_slot]
    if (!held || this.gamemode === 'adventure' || this.gamemode === 'spectator') return
    // スポーンエッグ: そのモブを出す(バニラのもアドオンのも)
    if (/_spawn_egg$/.test(held.name || '')) {
      const type = held.name.replace(/_spawn_egg$/, '')
      if (!g.mobs?.types[type.replace(/^minecraft:/, '')] && !g.mobs?.types[type]) return
      const f0 = FACE[d.face] || [0, 1, 0]
      try { g.mobs.spawn(type, { x: pos.x + f0[0] + 0.5, y: pos.y + f0[1], z: pos.z + f0[2] + 0.5 }) } catch (_) { return }
      if (this.gamemode !== 'creative') {
        held.count--
        const slot = this.inventory.inv.indexOf(held)
        if (held.count <= 0 && slot >= 0) this.inventory.inv[slot] = null
        if (slot >= 0) this.sendSlots([slot])
      }
      return
    }
    if (/^(water_|lava_)?bucket$/.test(held.name || '')) return this.useBucket(d)
    // エンドクリスタル: 黒曜石/岩盤の上に置く。殴ると爆発する
    if (held.name === 'end_crystal') {
      if (!/^(obsidian|bedrock)$/.test(clickedName)) return
      const ax = pos.x, ay = pos.y + 1, az = pos.z
      if (this.r.blockName(world.getBlock(ax, ay, az)) !== 'air') return
      if (g.mobs.crystals) for (const c of g.mobs.crystals.values()) if (Math.floor(c.pos.x) === ax && Math.floor(c.pos.z) === az && Math.abs(c.pos.y - ay) < 1.2) return
      g.mobs.spawnCrystal({ x: ax + 0.5, y: ay, z: az + 0.5 })
      if (this.gamemode !== 'creative') { held.count--; if (held.count <= 0) this.inventory.inv[d.hotbar_slot] = null; this.sendSlots([d.hotbar_slot]) }
      return
    }
    const blockHash = held.block_runtime_id || this.r.block(held.name)
    if (!blockHash || blockHash === this.r.AIR) return
    // 置く場所(草・雪など、置き換えられるブロックをクリックしたら、その場所)
    const replaceable = /^(short_grass|tall_grass|snow_layer|fern|large_fern|dead_bush|seagrass|water|lava|vine|deadbush|air)$/.test(clickedName)
    const f = FACE[d.face] || [0, 1, 0]
    const at = replaceable ? { ...pos } : { x: pos.x + f[0], y: pos.y + f[1], z: pos.z + f[2] }
    const resync = () => this.send('update_block', { position: at, block_runtime_id: world.getBlock(at.x, at.y, at.z), flags: { neighbors: true, network: true }, layer: 0 })
    const here = this.r.blockName(world.getBlock(at.x, at.y, at.z))
    if (!/^(air|water|lava|short_grass|tall_grass|snow_layer|fern|seagrass|vine)$/.test(here)) return resync()
    const placed = this.orient(blockHash, d, at)
    const placedName = this.r.blockName(placed)
    if (g.plugins && !g.plugins.fire('blockPlace', this, { x: at.x, y: at.y, z: at.z, name: placedName, states: this.r.blockStates(placed) })) return resync()
    if (!/(torch|flower|grass|sapling|carpet|button|rail|pressure_plate|sign|banner|flower|tulip|poppy|dandelion|lily|fern|mushroom|bush|vine|ladder|wire|repeater|comparator|lever|tripwire|seeds|wheat|carrots|potatoes)/.test(placedName)) {
      // 人の体の中には置けない
      for (const p of g.players.values()) {
        if (p.gamemode === 'spectator' || !p.alive) continue
        if (Math.abs(p.pos.x - (at.x + 0.5)) < 0.8 && Math.abs(p.pos.z - (at.z + 0.5)) < 0.8 && at.y + 1 > p.pos.y && at.y < p.pos.y + 1.8) return resync()
      }
    }
    // ドア: 上の段も置く
    if (/door$/.test(placedName) && !/trap/.test(placedName)) {
      if (this.r.blockName(world.getBlock(at.x, at.y + 1, at.z)) !== 'air') return resync()
      g.setBlock(at.x, at.y + 1, at.z, this.r.withStates(placed, { upper_block_bit: 1 }))
    }
    if (g.scripts?.has('before', 'playerPlaceBlock')) { const S = g.scripts; const ev = S.fire('before', 'playerPlaceBlock', { player: S.mc.wrapEntity(this), block: S.mc.wrapBlock(at.x, at.y, at.z), permutationToPlace: null, permutationBeingPlaced: null, face: 'Up', faceLocation: d.click_pos, dimension: S.mc.world.getDimension('overworld'), cancel: false }); if (ev.cancel) return resync() }
    g.setBlock(at.x, at.y, at.z, placed)
    if (g.scripts) g.scripts.fire('after', 'playerPlaceBlock', { player: g.scripts.mc.wrapEntity(this), block: g.scripts.mc.wrapBlock(at.x, at.y, at.z), dimension: g.scripts.mc.world.getDimension('overworld') })
    if (/chest|barrel/.test(placedName)) world.setBlockEntity(at.x, at.y, at.z, { type: 'chest', items: new Array(27).fill(null) })
    g.broadcast('level_sound_event', { sound_id: 'Place', position: { x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5 }, extra_data: placed, entity_type: '', is_baby_mob: false, is_global: false, entity_unique_id: -1n })
    if (this.gamemode !== 'creative') {
      held.count--
      const slot = this.inventory.inv.indexOf(held)
      if (held.count <= 0 && slot >= 0) this.inventory.inv[slot] = null
      if (slot >= 0) this.sendSlots([slot])
    }
  }

  // バケツ: 空なら見ている先の水・溶岩をくむ。入っていれば、クリックした面の隣に流す。使ったら true
  // (流れは作らない。置いた1マスだけ)
  useBucket(d) {
    if (this.gamemode === 'adventure' || this.gamemode === 'spectator') return false
    const slot = d.hotbar_slot
    const held = Number.isInteger(slot) && slot >= 0 && slot <= 8 ? this.inventory.inv[slot] : null
    if (!held || !/^(water_|lava_)?bucket$/.test(held.name || '')) return false
    const g = this.game
    const world = g.world
    const nameAt = p => this.r.blockName(world.getBlock(p.x, p.y, p.z))
    const { makeItem } = require('./inventory')
    const swap = name => {
      if (this.gamemode === 'creative') return
      const item = makeItem(this.r, name, 1)
      if (held.count > 1) {
        held.count--
        if (!this.inventory.add(item)) g.dropItem(item, this.pos)
      } else this.inventory.inv[slot] = item
      this.sendInventory()
    }
    if (held.name === 'bucket') {
      const eye = this.eyePos()
      const yaw = this.yaw * Math.PI / 180
      const pitch = this.pitch * Math.PI / 180
      const dir = { x: -Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) }
      for (let t = 0; t < 5; t += 0.05) {
        const p = { x: Math.floor(eye.x + dir.x * t), y: Math.floor(eye.y + dir.y * t), z: Math.floor(eye.z + dir.z * t) }
        const name = nameAt(p)
        if (/^(water|lava)$/.test(name)) {
          g.setBlock(p.x, p.y, p.z, this.r.AIR)
          swap(name + '_bucket')
          return true
        }
        if (!/^(air|flowing_water|flowing_lava|short_grass|tall_grass|snow_layer|fern|vine)$/.test(name)) return false
      }
      return false
    }
    if (d.action_type !== 'click_block') return false
    const soft = /^(air|water|flowing_water|lava|flowing_lava|short_grass|tall_grass|snow_layer|fern|large_fern|dead_bush|deadbush|vine)$/
    const f = FACE[d.face] || [0, 1, 0]
    const at = soft.test(nameAt(d.block_position)) ? { ...d.block_position } : { x: d.block_position.x + f[0], y: d.block_position.y + f[1], z: d.block_position.z + f[2] }
    if (!soft.test(nameAt(at))) return true
    g.setBlock(at.x, at.y, at.z, this.r.block(held.name.replace('_bucket', '')))
    swap('bucket')
    return true
  }

  // 空に向かってアイテムを使った(itemUse・アイテムの独自部品 onUse)
  scriptItemUse() {
    const S = this.game.scripts
    if (!S) return
    const item = this.inventory.held()
    const st = S.mc.toStack(item)
    if (!st) return
    const pl = S.mc.wrapEntity(this)
    if (S.has('before', 'itemUse')) { const ev = S.fire('before', 'itemUse', { source: pl, itemStack: st, cancel: false }); if (ev.cancel) return }
    S.fire('after', 'itemUse', { source: pl, itemStack: st })
    S.fire('after', 'itemStartUse', { source: pl, itemStack: st, useDuration: 0 })
    S.fire('after', 'itemCompleteUse', { source: pl, itemStack: st, useDuration: 0 })
    const comps = this.r.customItems?.find(x => x.name === item.name)?.scriptComponents
    for (const c of comps || []) { try { S.customComponents.item.get(c)?.onUse?.({ source: pl, itemStack: st }) } catch (e) { S.error(e, c + '.onUse') } }
  }

  // 置くブロックの向き(丸太の軸・階段・ハーフブロック・かまどなどの向き・たいまつ)
  orient(hash, d, at) {
    const states = this.r.blockStates(hash)
    const set = {}
    const yaw = ((this.yaw % 360) + 360) % 360
    const facing = yaw >= 315 || yaw < 45 ? 'south' : yaw < 135 ? 'west' : yaw < 225 ? 'north' : 'east' // プレイヤーが向いている方角
    const opposite = { south: 'north', north: 'south', east: 'west', west: 'east' }
    const upper = d.face === 0 || (d.face > 1 && d.click_pos && d.click_pos.y > 0.5)
    if ('pillar_axis' in states) set.pillar_axis = d.face <= 1 ? 'y' : d.face <= 3 ? 'z' : 'x'
    if ('minecraft:cardinal_direction' in states) set['minecraft:cardinal_direction'] = opposite[facing]
    if ('weirdo_direction' in states) set.weirdo_direction = { east: 0, west: 1, south: 2, north: 3 }[facing]
    if ('upside_down_bit' in states) set.upside_down_bit = upper ? 1 : 0
    if ('minecraft:vertical_half' in states) set['minecraft:vertical_half'] = upper ? 'top' : 'bottom'
    if ('torch_facing_direction' in states) set.torch_facing_direction = ['unknown', 'top', 'south', 'north', 'east', 'west'][d.face] || 'top'
    if ('direction' in states && typeof states.direction === 'number') set.direction = { south: 0, west: 1, north: 2, east: 3 }[facing]
    if ('facing_direction' in states) set.facing_direction = d.face <= 1 ? (d.face === 1 ? 1 : 0) : d.face
    return Object.keys(set).length ? this.r.withStates(hash, set) : hash
  }

  // 触れるブロック。使ったら true
  useBlock(pos, hash, name) {
    const g = this.game
    const states = this.r.blockStates(hash)
    if (/(door|trapdoor|fence_gate)$/.test(name) && !/iron/.test(name) && 'open_bit' in states) {
      const open = states.open_bit ? 0 : 1
      g.setBlock(pos.x, pos.y, pos.z, this.r.withStates(hash, { open_bit: open }))
      if (/door$/.test(name) && !/trap/.test(name)) {
        const oy = pos.y + (states.upper_block_bit ? -1 : 1)
        const other = g.world.getBlock(pos.x, oy, pos.z)
        if (this.r.blockName(other) === name) g.setBlock(pos.x, oy, pos.z, this.r.withStates(other, { open_bit: open }))
      }
      g.broadcast('level_sound_event', { sound_id: open ? 'DoorOpen' : 'DoorClose', position: { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, extra_data: -1, entity_type: '', is_baby_mob: false, is_global: false, entity_unique_id: -1n })
      return true
    }
    if (name === 'crafting_table') { this.openWindow('workbench', pos); return true }
    if (/^(chest|trapped_chest|barrel)$/.test(name)) {
      let be = g.world.blockEntity(pos.x, pos.y, pos.z)
      if (!be) { be = { type: 'chest', items: new Array(27).fill(null) }; g.world.setBlockEntity(pos.x, pos.y, pos.z, be) }
      // (保存の形からアイテムに戻す。配列はワールドの物をそのまま使い、写しを作らない: 2人で開いても中身が分かれない)
      for (let i = 0; i < be.items.length; i++) be.items[i] = this.chestItem(be.items[i])
      this.closeChest(false)
      this.inventory.chest = be.items
      this.inventory.chestKey = pos.x + ',' + pos.y + ',' + pos.z
      g.world.chunk(pos.x >> 4, pos.z >> 4).dirty = true
      this.openWindow('container', pos)
      this.send('inventory_content', { window_id: 'first', input: this.inventory.chest.map(wire), container: { container_id: 'anvil_input' }, storage_item: { ...EMPTY } })
      return true
    }
    return false
  }

  // 保存の形のアイテム(番号なし)を、使える形に戻す。もう使える形なら、そのまま
  chestItem(x) {
    if (!x || !x.count) return null
    if (x.network_id) return x
    const it = makeItem(this.r, x.name, x.count)
    if (it && x.metadata) it.metadata = x.metadata
    if (it && x.block) it.block_runtime_id = x.block
    return it
  }

  // 作業台から離れた・作業台が壊された: サーバーから画面を閉じて、上の物を持ち物に戻す
  checkWorkbench() {
    if (this.window?.type !== 'workbench') return
    const wp = this.window.pos
    if (this.canReach(wp) && this.r.blockName(this.game.world.getBlock(wp.x, wp.y, wp.z)) === 'crafting_table') return
    this.send('container_close', { window_id: this.window.id, window_type: 'workbench', server: true })
    this.window = null
    const changed = []
    for (const item of this.inventory.returnUi(changed)) this.game.dropItem(item, this.pos)
    if (changed.length) this.sendSlots(changed)
  }

  // 開いているチェストの画面を閉じる(server: サーバーから閉じる = 相手の画面も閉じさせる)
  syncOpenChest() {
    if (!this.inventory.chest) return
    this.send('inventory_content', { window_id: 'first', input: this.inventory.chest.map(wire), container: { container_id: 'anvil_input' }, storage_item: { ...EMPTY } })
  }

  closeChest(server) {
    const inv = this.inventory
    if (!inv.chest) return
    const key = inv.chestKey
    inv.chest = null
    inv.chestKey = null
    if (key) {
      const [x, , z] = key.split(',').map(Number)
      this.game.world.chunk(x >> 4, z >> 4).dirty = true
    }
    if (server) {
      this.send('container_close', { window_id: 'first', window_type: 'container', server: true })
      this.window = null
    }
  }

  openWindow(type, pos) {
    if (type !== 'container') this.closeChest(false)
    this.window = { id: 'first', type, pos }
    this.send('container_open', { window_id: 'first', window_type: type, coordinates: pos, runtime_entity_id: -1n })
  }

  onInteract(p) {
    if (p.action_id === 'open_inventory' && this.alive) {
      this.closeChest(true)
      this.window = { id: 'inventory', type: 'inventory' }
      this.send('container_open', { window_id: 'inventory', window_type: 'inventory', coordinates: { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y), z: Math.floor(this.pos.z) }, runtime_entity_id: this.id })
    }
  }

  onContainerClose(p) {
    // (前の画面の「閉じた」が遅れて届いたときは、今開いている画面を閉じない)
    if (this.window && p.window_id !== this.window.id) {
      this.send('container_close', { window_id: p.window_id, window_type: p.window_type, server: false })
      return
    }
    // 作業台の材料・カーソルの物を持ち物に戻す(戻せない分は足元に落とす)
    const inv = this.inventory
    const changed = []
    for (const item of inv.returnUi(changed)) this.game.dropItem(item, this.pos)
    if (changed.length) this.sendSlots(changed)
    this.closeChest(false)
    this.send('container_close', { window_id: p.window_id, window_type: p.window_type, server: false })
    this.window = null
  }

  onStackRequests(requests) {
    if (!Array.isArray(requests) || requests.length > 64) return
    if (!this.alive) {
      // (死んでいる間は断って、持ち物を送り直す)
      this.send('item_stack_response', { responses: requests.map(r => ({ status: 'error', request_id: r.request_id })) })
      return this.sendInventory()
    }
    // 離れすぎたチェスト・作業台は閉じる(遠くから使わせない)
    if (this.inventory.chestKey) {
      const [x, y, z] = this.inventory.chestKey.split(',').map(Number)
      if (!this.canReach({ x, y, z }) || !this.game.world.blockEntity(x, y, z)) this.closeChest(true)
    }
    this.checkWorkbench()
    const responses = []
    for (const req of requests || []) {
      const { response, why } = this.inventory.handle(req, {
        creative: this.gamemode === 'creative',
        workbench: this.window?.type === 'workbench',
        drop: item => {
          const yaw = (this.yaw * Math.PI) / 180
          this.game.dropItem(item, { x: this.pos.x, y: this.pos.y + 1.3, z: this.pos.z }, { x: -Math.sin(yaw) * 0.3, y: 0.1, z: Math.cos(yaw) * 0.3 }, 2000)
        }
      })
      if (why && process.env.MCSERVER_DEBUG) this.game.log('🎒 ' + this.name + ' の持ち物の操作を断った: ' + why)
      responses.push(response)
    }
    this.send('item_stack_response', { responses })
    if (responses.some(r => r.status !== 'ok')) this.sendInventory()
    const key = this.inventory.chestKey
    if (key && responses.some(r => r.containers?.some(c => /^(container|barrel|shulker)$/.test(c.slot_type?.container_id)))) {
      const [cx, , cz] = key.split(',').map(Number)
      this.game.world.chunk(cx >> 4, cz >> 4).dirty = true
      this.game.syncChestViewers(key, this)
    }
    this.broadcastHeld()
  }

  onEquip(p) {
    if (!this.alive) return
    if (p.window_id !== 'inventory' || !Number.isInteger(p.selected_slot) || p.selected_slot < 0 || p.selected_slot > 8) return
    const before = this.inventory.selected
    this.inventory.selected = p.selected_slot
    this.broadcastHeld()
    if (before !== p.selected_slot && this.game.scripts) { const S = this.game.scripts; S.fire('after', 'playerHotbarSelectedSlotChange', { player: S.mc.wrapEntity(this), previousSlotSelected: before, newSlotSelected: p.selected_slot, itemStack: S.mc.toStack(this.inventory.held()) }) }
  }

  broadcastHeld() {
    const held = wire(this.inventory.held())
    const key = held.network_id + ':' + held.count
    if (key === this.lastHeld) return
    this.lastHeld = key
    this.game.broadcast('mob_equipment', { runtime_entity_id: this.id, item: held, slot: this.inventory.selected, selected_slot: this.inventory.selected, window_id: 'inventory' }, this)
  }

  // ---- 攻撃 ----
  onUseEntity(d) {
    // (右クリックでモブに使う: 食べ物をあげる・牛乳をしぼる・毛を刈る)
    if (d.action_type === 'interact' && this.alive && this.gamemode !== 'spectator') { const mob = this.game.mobs?.get(d.entity_runtime_id); if (mob && this.game.mobs.interact(mob, this)) this.sendInventory(); return }
    if (d.action_type !== 'attack' || !this.alive || this.gamemode === 'spectator') return
    // エンドクリスタルを殴った → 爆発
    { let has = false; try { has = !!this.game.mobs?.crystals?.has(BigInt(d.entity_runtime_id)) } catch (_) {} if (has) { this.game.mobs.detonateCrystal(d.entity_runtime_id, this); return } }
    // モブを殴った
    const mob = this.game.mobs?.get(d.entity_runtime_id)
    if (mob) {
      const mx = mob.pos.x - this.pos.x, my = mob.pos.y - this.pos.y, mz = mob.pos.z - this.pos.z
      if (mx * mx + my * my + mz * mz > 49) return
      const now = Date.now()
      if (now - (mob.hurtAt || 0) < 450) return // 無敵時間
      mob.hurtAt = now
      this.game.scripts?.fire('after', 'entityHitEntity', { damagingEntity: this.game.scripts.mc.wrapEntity(this), hitEntity: this.game.scripts.mc.wrapEntity(mob) })
      return this.game.mobs.hurt(mob, this.gamemode === 'creative' ? 1000 : (DAMAGE[this.inventory.held()?.name] || 1), this)
    }
    const target = this.game.players.get(BigInt(d.entity_runtime_id))
    if (!target || target === this || !target.alive) return
    if (this.game.config.pvp === false) return
    const dx = target.pos.x - this.pos.x, dy = target.pos.y - this.pos.y, dz = target.pos.z - this.pos.z
    if (dx * dx + dy * dy + dz * dz > 49) return
    const now = Date.now()
    if (now - (target.hurtAt || 0) < 450) return // 無敵時間
    target.hurtAt = now
    this.game.scripts?.fire('after', 'entityHitEntity', { damagingEntity: this.game.scripts.mc.wrapEntity(this), hitEntity: this.game.scripts.mc.wrapEntity(target) })
    const dmg = DAMAGE[this.inventory.held()?.name] || 1
    target.damage(dmg, 'は倒された', this)
    const len = Math.hypot(dx, dz) || 1
    const sp = this.sprinting ? 1 : 0
    const kbH = 0.5 + sp * 0.25, kbV = 0.4 + sp * 0.05
    target.send('set_entity_motion', { runtime_entity_id: target.id, velocity: { x: (dx / len) * kbH, y: kbV, z: (dz / len) * kbH }, tick: 0n })
  }

  // ---- チャット・コマンド ----
  onText(p) {
    if (p.type !== 'chat' || !this.spawned) return
    const msg = String(p.message || '').slice(0, 256)
    if (!msg.trim()) return
    if (msg.startsWith('/')) return runCommand(this, msg.slice(1))
    const g = this.game
    if (g.plugins && !g.plugins.fire('chat', this, msg)) return
    if (g.scripts?.has('before', 'chatSend')) { const ev = g.scripts.fire('before', 'chatSend', { sender: g.scripts.mc.wrapEntity(this), message: msg, cancel: false, targets: undefined }); if (ev.cancel) return }
    g.scripts?.fire('after', 'chatSend', { sender: g.scripts.mc.wrapEntity(this), message: msg, targets: undefined })
    g.log('💬 <' + this.name + '> ' + msg)
    for (const pl of g.players.values()) pl.send('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: this.name, message: msg, xuid: this.xuid, platform_chat_id: '', has_filtered_message: false })
    g.emit('chat', this, msg)
  }

  refreshCommands() { this.send('available_commands', commandList(this)) }

  onCommand(p) {
    runCommand(this, String(p.command || '').replace(/^\//, ''))
  }

  // ---- 出ていく ----
  snapshot() {
    return { name: this.name, pos: { ...this.pos }, yaw: this.yaw, gamemode: this.gamemode, health: this.health, food: this.food, saturation: this.saturation, inventory: this.inventory.toJSON() }
  }

  save() {
    if (!this.started || !this.saveKey || this.rejected) return
    this.game.world.savePlayer(this.saveKey, this.snapshot())
  }

  onClose() {
    this.leave(null)
  }

  // 外す(切れた・入り直しで追い出した)。画面の物を戻して保存し、一覧から消して、みんなに知らせる
  leave(kickReason) {
    const g = this.game
    g.connecting.delete(this)
    if (this.closed) return
    this.closed = true
    if (kickReason) this.kick(kickReason)
    if (!this.started || this.rejected) return
    this.closeChest(false)
    for (const item of this.inventory.returnUi()) g.dropItem(item, this.pos)
    try { this.save() } catch (e) { this.saveFailed = true; g.log('⚠️ ' + this.name + ' を保存できませんでした: ' + e.message) }
    if (!this.spawned) return
    if (g.scripts) { g.scripts.fire('before', 'playerLeave', { player: g.scripts.mc.wrapEntity(this) }); g.scripts.dropForms(this) }
    g.players.delete(this.id)
    g.plugins?.fire('leave', this)
    g.scripts?.fire('after', 'playerLeave', { playerId: String(this.id), playerName: this.name })
    g.broadcast('remove_entity', { entity_id_self: this.id })
    g.broadcast('player_list', { records: [{ type: 'remove', legacy_type: 1, uuid: this.uuid }] })
    g.message('§e' + this.name + ' がゲームを抜けました')
    g.emit('leave', this)
  }
}

const cap0 = s => (s ? s[0].toUpperCase() + s.slice(1) : s)

// 入力の印(配列でも、名前 -> true/false の形でも)を、名前 -> true の形にそろえる
function flagsOf(data) {
  if (!data) return {}
  if (Array.isArray(data)) return Object.fromEntries(data.map(n => [n, true]))
  if (typeof data === 'object') return data
  return {}
}

function difficulty(name) {
  return { peaceful: 0, easy: 1, normal: 2, hard: 3 }[name] ?? 2
}

// 壊したときに落ちる物(サバイバル)
function drops(name, tool, r) {
  const pick = /_pickaxe$/.test(tool)
  const tier = !pick ? 0 : /netherite|diamond/.test(tool) ? 4 : /iron/.test(tool) ? 3 : /stone/.test(tool) ? 2 : 1
  const one = n => [{ name: n, count: 1 }]
  if (/^(stone|deepslate|cobblestone|.*_ore|obsidian|sandstone|.*brick.*|andesite|diorite|granite|tuff|calcite|furnace|.*_slab|.*_stairs)$/.test(name) && /stone|ore|deepslate|obsidian|brick|andesite|diorite|granite|tuff|calcite|furnace|sandstone/.test(name) && !/wood|oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|crimson|warped/.test(name) && tier === 0) return []
  if (name === 'stone') return one('cobblestone')
  if (name === 'deepslate') return one('cobbled_deepslate')
  if (name === 'grass_block' || name === 'mycelium' || name === 'podzol') return one('dirt')
  if (/coal_ore$/.test(name)) return one('coal')
  if (/diamond_ore$/.test(name)) return tier >= 3 ? one('diamond') : []
  if (/emerald_ore$/.test(name)) return tier >= 3 ? one('emerald') : []
  if (/gold_ore$/.test(name)) return tier >= 3 ? one('raw_gold') : []
  if (/iron_ore$/.test(name)) return tier >= 2 ? one('raw_iron') : []
  if (/copper_ore$/.test(name)) return tier >= 2 ? [{ name: 'raw_copper', count: 2 + Math.floor(Math.random() * 3) }] : []
  if (/redstone_ore$/.test(name)) return tier >= 3 ? [{ name: 'redstone', count: 4 + Math.floor(Math.random() * 2) }] : []
  if (/lapis_ore$/.test(name)) return tier >= 2 ? [{ name: 'lapis_lazuli', count: 4 + Math.floor(Math.random() * 5) }] : []
  if (/leaves$/.test(name)) return Math.random() < 0.05 ? one(name.replace('leaves', 'sapling')) : Math.random() < 0.02 && /oak/.test(name) ? one('apple') : []
  if (/^(short_grass|tall_grass|fern|large_fern)$/.test(name)) return Math.random() < 0.125 ? one('wheat_seeds') : []
  if (/glass|^ice$|^air$|water|lava|fire|snow_layer|bedrock/.test(name)) return []
  if (name === 'gravel') return Math.random() < 0.1 ? one('flint') : one('gravel')
  if (/door$/.test(name) && !/trap/.test(name)) return one(name === 'wooden_door' ? 'wooden_door' : name)
  if (r.items.has(name)) return one(name)
  return []
}

module.exports = { Player }
