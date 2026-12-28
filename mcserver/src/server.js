// ============================================================
// サーバー本体(Game): 受け口・プレイヤー・時刻・保存・落ちているアイテム
//   受け口(通信の入口)は bedrock-protocol を使う(暗号・圧縮・ログインの確認)。
//   ゲームの中身はここと player.js・world.js・inventory.js・commands.js が自分で処理する。
//     RakNet:   「サーバー」タブから IP とポートで入る(既定 19132)
//     NetherNet: 同じ Wi-Fi の「フレンド」タブ(LAN のワールド)に出る
// ============================================================

const path = require('path')
const fs = require('fs')
const { EventEmitter } = require('events')
const { Registry } = require('./registry')
const { World } = require('./world')
const { Player } = require('./player')
const { wire } = require('./inventory')
const { PluginManager } = require('./plugins')
const { JavaMappings, JAVA_VERSION } = require('./java/mappings')
const { JavaPlayer } = require('./java/javaplayer')

const TICK_MS = 50

const { DEFAULTS } = require('./config')

class Game extends EventEmitter {
  constructor(config = {}, dataDir) {
    super()
    this.config = { ...DEFAULTS, ...config }
    this.dataDir = dataDir
    this.players = new Map() // runtimeId -> Player(入り終わった人だけ)
    this.connecting = new Set()
    this.items = new Map() // 落ちているアイテム runtimeId -> { item, pos, pickupAt }
    this.nextId = 2n
    this.servers = []
    this.tickCount = 0
    this.started = Date.now()
  }

  log(...args) {
    const line = args.join(' ')
    console.log(line)
    this.emit('log', line)
  }

  entityId() { return this.nextId++ }

  // ---- 版のちがう Minecraft ----
  versionList() {
    const { VERSIONS, SERVE_FLOOR } = require('./registry')
    const want = String(this.config.version || 'auto')
    if (want !== 'auto' && want !== 'latest') return [this.registry.version]
    const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
    // bedrock-protocol が話せる版(プロトコル番号がある版。1.26.70 は protocol-ext が足す)のうち、
    //  下限(SERVE_FLOOR=1.20.0)〜本体の版まで。登録データが無い版は本体の表で最善努力で入れる(registryFor)
    const bpVersions = require('bedrock-protocol/src/options').Versions
    const floor = this.config.minVersion || SERVE_FLOOR
    const list = Object.keys(bpVersions)
      .filter(v => /^\d+\.\d+\.\d+$/.test(v) && bpVersions[v] != null)
      .filter(v => cmp(v, floor) >= 0 && cmp(v, this.registry.version) <= 0)
    // 登録データのある版と本体の版は必ず入れる
    for (const v of [this.registry.version, ...VERSIONS]) if (cmp(v, this.registry.version) <= 0 && !list.includes(v)) list.push(v)
    return [...new Set(list)].sort(cmp)
  }

  // その版の表(本体の版なら本体の表)
  registryFor(version) {
    if (!version || version === this.registry.version) return this.registry
    this.otherRegistries = this.otherRegistries || new Map()
    if (!this.otherRegistries.has(version)) {
      const { Registry, VERSIONS } = require('./registry')
      if (!VERSIONS.includes(version)) {
        // その版の登録データ(アイテム表など)が無い: 本体の表をそのまま使う(地形はブロックのハッシュで出る。
        //  アイテムの番号は本体の版のまま=最善努力)。人ごとの通信の形は bedrock-protocol が版に合わせる
        this.log('🔀 ' + version + ' の Minecraft: 登録データが無いので本体(' + this.registry.version + ')の表で最善努力で入れます(地形は出ます)')
        this.otherRegistries.set(version, this.registry)
        return this.registry
      }
      const r = new Registry(version, { second: true })
      try { if (this.addons && this.config.addons !== false) this.addons.apply(r) } catch (e) { this.log('⚠️ ' + version + ' 用のアドオンの表: ' + e.message) }
      const { VersionBridge } = require('./version-bridge')
      r.bridge = new VersionBridge(this.registry, r)
      this.otherRegistries.set(version, r)
      this.log('🔀 ' + version + ' の Minecraft 用の表を用意しました(アイテムの番号のちがい ' + r.bridge.toTheirs.size + ' 個を読みかえます)')
    }
    return this.otherRegistries.get(version)
  }

  async start() {
    const t = Date.now()
    this.log('🧱 表を読み込み中...')
    // ワールドの名前は、worlds/ の中の1つのフォルダだけを指す名前にする(.. や / で外を指させない)
    if (!validWorldName(this.config.world)) throw new Error('ワールドの名前が使えません: ' + this.config.world + '(英数字・_・-・. だけ。. で始めない)')
    this.registry = new Registry(this.config.version) // (「auto」ならいちばん新しい版)
    this.mobs = new (require('./mobs').MobManager)(this) // (アドオンとプラグインがモブの種類を足せるように、先に作る)
    // アドオン・mod(addons フォルダ)。追加のアイテム・ブロック・モブ・レシピを表に足す
    this.addons = new (require('./addons').AddonManager)(this, path.join(this.dataDir, 'addons'))
    if (this.config.addons !== false) {
      try { this.addons.load(); this.addons.apply(this.registry) } catch (e) { this.log('⚠️ アドオンを読めませんでした: ' + (e.stack || e.message).split('\n').slice(0, 3).join(' / ')) }
    }
    this.world = new World(this.registry, path.join(this.dataDir, 'worlds', this.config.world), { seed: this.config.seed ?? undefined, type: this.config.worldType })
    this.log('🌍 ワールド「' + this.config.world + '」(シード ' + this.world.seed + '・' + (this.world.level.type === 'flat' ? 'フラット' : 'ふつう') + ')、出現地点 ' + [this.world.spawn.x, this.world.spawn.y, this.world.spawn.z].join(', '))
    // プラグイン
    this.plugins = new PluginManager(this, path.join(this.dataDir, 'plugins'))
    if (this.config.plugins !== false) this.plugins.load()
    // アドオンのスクリプト(Script API)。読み込みは、サーバーの時間を動かし始めてから(下)
    this.scripts = new (require('./script/host').ScriptHost)(this)
    // 出現地点のまわりを先に作っておく(最初の人が早く入れる)
    const s = this.world.spawn
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) this.world.chunk((s.x >> 4) + dx, (s.z >> 4) + dz)

    const bp = require('bedrock-protocol')
    const common = {
      version: this.registry.version,
      // 使える版: 「auto」なら持っている版の全部(1.26.70 のサーバーに 1.26.60〜1.26.66 の人も入れる。人ごとにその版の形で話す)
      //  版を決めてあれば、その版だけ(ちがう版の Minecraft は「新しくして」と断る。BDS と同じ)
      versions: this.versionList(),
      strictVersion: process.env.MCSERVER_ANY_VERSION !== '1',
      offline: !this.config.onlineMode,
      maxPlayers: this.config.maxPlayers,
      motd: { motd: this.config.motd || this.config.name, levelName: this.config.world }
    }
    if (this.config.raknet) {
      // ポートが空いているか先に確かめる(同じ端末で Minecraft がワールドを開いていると 19132 を使っている。
      //  そのまま開くと、C++ 版は「開けた」と返すのに入れず、Minecraft のほうが答えてしまう)
      if (!(await udpPortFree(this.config.port))) {
        const want = this.config.port
        let alt = null
        for (let p = want + 1; p <= Math.min(want + 40, 65535); p++) if (await udpPortFree(p)) { alt = p; break }
        this.log('⚠️ ポート ' + want + ' は、この端末のほかのアプリが使っています(同じ端末の Minecraft でワールドを開いている、など)')
        if (alt == null) throw new Error('空いているポートが見つかりません。設定でポートを変えてください')
        this.log('   → ポート ' + alt + ' で開きます。Minecraft の「サーバー」タブでは、ポートを ' + alt + ' にしてください(ずっと使うなら設定のポートも変えてください)')
        this.config.port = alt
      }
      try {
        require('../../src/core/raknet-compat') // (スマホでは自前で作った RakNet を使う)
      } catch (_) {}
      let native = nativeRaknet()
      let server = null
      if (native) {
        server = bp.createServer({ ...common, host: '0.0.0.0', port: this.config.port, transport: 'raknet', raknetBackend: 'raknet-native' })
        // (C++ 版は、ポートを開けなくても「開けた」と返すことがある(Linux の proot など)。
        //  自分に「いる?」を送って答えるか確かめ、答えなければ JavaScript 版に切りかえる)
        if (!(await probeRaknet(this.config.port, this.config.world))) {
          this.log('⚠️ C++ 版の RakNet がポート ' + this.config.port + ' を開けなかったので、JavaScript 版に切りかえます')
          try { server.close() } catch (_) {}
          native = false
          server = null
        }
      }
      if (!native) {
        require('./raknet').patchJspServer()
        server = bp.createServer({ ...common, host: '0.0.0.0', port: this.config.port, transport: 'raknet', raknetBackend: 'jsp-raknet' })
        if (!(await probeRaknet(this.config.port, this.config.world))) this.log('⚠️ ポート ' + this.config.port + ' の受け口が答えません(ほかのプログラムが使っているかもしれません)')
      }
      this.log('📡 RakNet: ' + (native ? 'C++ 版(raknet-native)' : 'JavaScript 版(jsp-raknet)'))
      this.attach(server, 'RakNet')
    }
    if (this.config.lan) {
      // (LAN の見つけ合いは 7551 番を使う。同じ端末で Minecraft が開いていると、Minecraft が使っていて開けない)
      // 7551 番がふさがっていたら、空いている番号から「ここにサーバーがあります」を流す(nether-lan.js)
      const beacon = process.env.MCSERVER_LAN_BEACON === '1' || !(await udpPortFree(7551))
      require('./nether-lan').patchNethernet()
      // (古い版の Minecraft の一覧にも出すための、別の番号の知らせ)
      // (「フレンド」タブの知らせは版ごとに1つ出すので、全部だと多すぎる。データのある版+下限の数個だけ出す。
      //  「サーバー」タブ(IP:ポート)で入る分には、この知らせは要らない)
      const { VERSIONS: DATA_VERS, SERVE_FLOOR: FLOOR } = require('./registry')
      const adVers = [...new Set([...this.versionList().filter(v => DATA_VERS.includes(v)), FLOOR])]
        .filter(v => v !== this.registry.version && this.versionList().includes(v))
      const extraAds = adVers.map(v => ({
        networkId: BigInt.asUintN(64, BigInt(Math.floor(Math.random() * 2 ** 52)) * 4096n + BigInt(Math.floor(Math.random() * 4096))),
        ad: buf => {
          const { NethernetServerAdvertisement: A } = require('bedrock-protocol/src/nethernet/advertisement')
          const a = A.fromBuffer(buf)
          a.protocol = require('bedrock-protocol/src/options').Versions[v]
          a.gameVersion = v
          return a.toBuffer()
        }
      }))
      if (extraAds.length) this.log('   「フレンド」タブ: ' + this.versionList().join('・') + ' の Minecraft の一覧に出します')
      if (beacon) {
        this.lanBeacon = true
        this.log('📢 「フレンド」タブ(LAN): ポート 7551 をこの端末のほかのアプリ(Minecraft など)が使っているので、こちらから LAN 全体に知らせを流します(' + require('./nether-lan').broadcastAddresses().join('・') + ')')
      }
      {
        const server = bp.createServer({ ...common, host: '0.0.0.0', port: this.config.port, transport: 'nethernet', nethernet: { signalling: 'lan', beacon, extraAds } })
        this.attach(server, 'NetherNet')
        // (LAN の受け口も、つながりを認める前に届いたデータを捨てないようにする。受け口ができてから差し込む)
        const hold = setInterval(() => {
          if (server._closed || this.stopping) return clearInterval(hold)
          if (server.transport?.onEncapsulated === server.onEncapsulated) { clearInterval(hold); require('./nether-http').holdEarlyPackets(server) }
        }, 100)
        setTimeout(() => clearInterval(hold), 30000).unref?.()
      }
    }
    // 本物の Minecraft(26.60 から)の「サーバー」タブは、同じ番号の TCP に HTTP で NetherNet を申し込む
    if (this.config.raknet && this.config.netherHttp !== false) {
      try {
        this.netherHttp = await require('./nether-http').startNetherHttp(this, common, this.config.port, server => this.attach(server, 'NetherNet'))
        this.log('🌐 NetherNet(HTTP)の受け口: TCP ' + this.config.port + '(26.60 からの Minecraft はこちらでつなぐ)')
      } catch (e) {
        this.log('⚠️ NetherNet(HTTP)の受け口を開けませんでした(TCP ' + this.config.port + '): ' + e.message + '。この端末の 26.60 からの Minecraft は入れないかもしれません')
      }
    }
    if (this.config.java) await this.startJava()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    // (スクリプトの一番上で数 tick 待つことがあるので、時間を動かしながら読み込む。本物の BDS と同じ)
    if (this.config.scripts !== false) this.scripts.load(this.addons).catch(e => this.log('⚠️ スクリプトを読めませんでした: ' + e.message))
    this.saveTimer = setInterval(() => this.save(), 60000)
    this.log('✅ サーバーを起動しました(' + ((Date.now() - t) / 1000).toFixed(1) + ' 秒)')
    if (this.config.raknet) this.log('   「サーバー」タブ: この端末の IP アドレス と ポート ' + this.config.port + '(同じ端末なら 127.0.0.1)')
    if (this.config.lan && !this.lanFailed) this.log('   「フレンド」タブ: 同じ Wi-Fi なら「' + (this.config.motd || this.config.name) + '」が出ます')
    if (this.javaServer) this.log('   Java 版 ' + JAVA_VERSION + ': 「マルチプレイ」でこの端末の IP アドレス:' + this.config.javaPort)
    this.emit('started')
  }

  // Java 版の受け口(minecraft-protocol)。入ってきた人は JavaPlayer が統合版の形と訳し合う
  async startJava() {
    try {
      this.javaMappings = await JavaMappings.load(this.registry)
      this.javaMappings.game = this // (モブの種類を引くため)
      const mc = require('minecraft-protocol')
      // 入る途中(configuration)で送る表: 本物の Java 版サーバー(同じ版)が送る物を記録した data/java-<版>/config.json.gz を使う
      //  (登録データ・タグ・機能の印。タグが無いと、本物の Java 版は「ネットワークプロトコルのエラー」で切る)
      let javaConfig = null
      try {
        const f = require('path').join(__dirname, '..', 'data', 'java-' + JAVA_VERSION, 'config.json.gz')
        if (require('fs').existsSync(f)) {
          javaConfig = JSON.parse(require('zlib').gunzipSync(require('fs').readFileSync(f)).toString(), (k, v) => v && typeof v === 'object' && Object.keys(v).length === 1 ? (typeof v.__big === 'string' ? BigInt(v.__big) : typeof v.__buf === 'string' ? Buffer.from(v.__buf, 'hex') : v) : v)
        }
      } catch (e) { this.log('⚠️ Java 版の入る途中の表を読めませんでした: ' + e.message) }
      const server = mc.createServer({
        ...(javaConfig && { registryCodec: Object.fromEntries(javaConfig.registry_data.map(r => [r.id, r])) }),
        'online-mode': !!this.config.javaOnlineMode,
        host: '0.0.0.0',
        port: this.config.javaPort,
        version: JAVA_VERSION,
        motd: this.config.motd || this.config.name,
        maxPlayers: this.config.maxPlayers,
        hideErrors: true
      })
      // (26.3 から、ログインの成功の合図に sessionId、login に onlineMode が要る。古い版では余分な値は無視される)
      server.on('connection', client => {
        const w = client.write.bind(client)
        let sentFlags = false
        client.write = (name, params, ...rest) => {
          if (name === 'success' && params && params.sessionId === undefined) params = { ...params, sessionId: params.uuid }
          if (javaConfig && name === 'registry_data' && !sentFlags) { sentFlags = true; if (javaConfig.feature_flags) w('feature_flags', javaConfig.feature_flags) }
          if (javaConfig && name === 'finish_configuration' && javaConfig.tags) w('tags', javaConfig.tags)
          if (name === 'login' && params && params.onlineMode === undefined) params = { ...params, onlineMode: !!this.config.javaOnlineMode }
          return w(name, params, ...rest)
        }
      })
      server.on('playerJoin', client => {
        const p = new JavaPlayer(this, client, this.javaMappings)
        if (!p.joined) this.connecting.delete(p)
      })
      server.on('error', e => this.log('⚠️ Java の受け口のエラー: ' + (e?.message || e)))
      server.on('listening', () => {})
      this.javaServer = server
      this.log('☕ Java 版 ' + JAVA_VERSION + ' の受け口: ポート ' + this.config.javaPort + (this.config.javaOnlineMode ? '(正規のアカウントだけ)' : ''))
    } catch (e) {
      this.log('⚠️ Java 版の受け口を開けませんでした: ' + e.message)
    }
  }

  attach(server, label) {
    this.servers.push(server)
    // (bedrock-protocol の JavaScript 版 RakNet の受け口は、「切れた」の知らせを空の処理につないだままにしていた。
    //  受け口ができたら、本当の処理につなぎ直す)
    if (label === 'RakNet') {
      const hook = setInterval(() => {
        if (server._closed || this.stopping) return clearInterval(hook)
        const rak = server.transport?.raknet
        if (!rak) return
        clearInterval(hook)
        if (rak.connections instanceof Map) rak.on('closeConnection', conn => server.onCloseConnection(conn, 'closed'))
      }, 100)
      setTimeout(() => clearInterval(hook), 30000).unref?.()
    }
    server.on('connect', conn => {
      if (label === 'NetherNet' && process.env.MCSERVER_NETHER_DEBUG !== '0') {
        this.log('   NetherNet: データの通り道ができました(ログインを待っています)')
        // (届いたデータの大きさを、入る前だけ記録する。どこで止まるかを見るため)
        let n = 0
        const orig = conn.handle?.bind(conn)
        if (orig) conn.handle = buf => { if (n++ < 6) this.log('   NetherNet: 受信 ' + (buf?.length ?? '?') + ' バイト'); return orig(buf) }
        let m = 0
        const origSend = conn.sendMCPE?.bind(conn)
        if (origSend) conn.sendMCPE = (buf, imm) => { if (m++ < 6) this.log('   NetherNet: 送信 ' + (buf?.length ?? '?') + ' バイト'); return origSend(buf, imm) }
      }
      const p = new Player(this, conn, label)
      this.connecting.add(p)
      conn.on('close', () => this.connecting.delete(p))
    })
    server.on('error', e => {
      if (label === 'NetherNet' && e?.code === 'EADDRINUSE') {
        this.lanFailed = true
        return this.log('⚠️ 「フレンド」タブ(LAN)の受け口を開けませんでした: ポート ' + (e.port || 7551) + ' を、この端末のほかのアプリ(Minecraft など)が使っています。' +
          'この端末で Minecraft を開いている間は LAN には出せません。「サーバー」タブから IP アドレスとポートで入ってください')
      }
      this.log('⚠️ ' + label + ' の受け口のエラー: ' + (e?.message || e))
    })
    // 一覧に出る名前・人数
    const ad = server.advertisement
    if (ad) {
      ad.motd = this.config.motd || this.config.name
      ad.levelName = this.config.world
      if ('worldName' in ad) ad.worldName = this.config.motd || this.config.name
      if ('hostName' in ad) ad.hostName = this.config.name
      ad.gamemode = cap(this.config.gamemode)
    }
    const update = server.getAdvertisement?.bind(server)
    if (update) server.getAdvertisement = () => { const a = update(); a.playersOnline = this.players.size; return a }
  }

  // ---- 全員に送る ----
  broadcast(name, params, except = null) {
    for (const p of this.players.values()) if (p !== except) p.send(name, params)
  }

  message(text, except = null) {
    this.log('💬 ' + text.replace(/§./g, ''))
    for (const p of this.players.values()) if (p !== except) p.tell(text)
  }

  playerByName(name) {
    const lower = String(name ?? '').toLowerCase()
    if (!lower) return null // (空の名前で先頭の人に当たらないように)
    for (const p of this.players.values()) if (p.name.toLowerCase() === lower) return p
    for (const p of this.players.values()) if (p.name.toLowerCase().startsWith(lower)) return p
    return null
  }

  isOp(name) { return this.config.ops.some(o => o.toLowerCase() === String(name).toLowerCase()) }

  // この人が OP か。アカウントなしの人は名前をだれでも名乗れるので、offlineOps にしない限り OP にしない
  opOf(p) {
    if (!p) return false
    if (p.console) return true
    return this.isOp(p.name) && (p.authed || !!this.config.offlineOps)
  }

  // ---- 時間を進める ----
  tick() {
    this.tickCount++
    try {
      if (this.config.daylightCycle !== false) this.world.time++
      if (this.tickCount % 100 === 0) this.broadcast('set_time', { time: this.world.time | 0 })
      for (const p of this.players.values()) p.tick()
      for (const p of this.connecting) if (!p.spawned) p.tick()
      this.moveItems()
      if (this.tickCount % 4 === 0) this.tickItems()
      this.mobs?.tick()
      this.scripts?.tick()
      if (this.plugins?.has('tick')) this.plugins.fire('tick', this.tickCount)
    } catch (e) {
      this.log('⚠️ tick のエラー: ' + e.stack)
    }
  }

  // ---- 落ちているアイテム ----
  // (BDS と同じく、落ちる・すべる・水に浮く動きはサーバーで計算して、2 tick ごとに差分を送る。
  //  最初の速さは add_item_entity で伝えるので、Minecraft はその先を自分で予測して動かす)
  dropItem(item, pos, motion = { x: 0, y: 0.2, z: 0 }, delay = 500) {
    const id = this.entityId()
    const e = { id, item, pos: { x: pos.x, y: pos.y, z: pos.z }, vel: { x: motion.x || 0, y: motion.y || 0, z: motion.z || 0 }, pickupAt: Date.now() + delay, born: Date.now(), resting: false }
    this.items.set(id, e)
    this.broadcast('add_item_entity', this.itemEntityPacket(e, { ...e.pos }, { ...e.vel }))
    e.sent = { x: e.pos.x, y: e.pos.y, z: e.pos.z, fullAt: this.tickCount }
    return e
  }

  // 落ちているアイテムの動き(統合版の値: 重力 0.04・空気 0.98・地面 0.6×0.98・水では浮く)
  moveItems() {
    const { deltaMove } = require('./mobs')
    const solid = (x, y, z) => !/^(air|cave_air|water|flowing_water|short_grass|tall_grass|fern|snow_layer|.*_flower|dandelion|poppy|torch|wall_torch|.*_sapling|.*_carpet|rail|redstone_wire|vine|seagrass|kelp)$/.test(this.registry.blockName(this.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))))
    const water = (x, y, z) => /water/.test(this.registry.blockName(this.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))))
    for (const e of this.items.values()) {
      if (!e.vel) e.vel = { x: 0, y: 0, z: 0 }
      const p = e.pos, v = e.vel
      // (下が消えたら、また落ちる)
      if (e.resting && !solid(p.x, p.y - 0.05, p.z)) e.resting = false
      if (e.resting) continue
      const inWater = water(p.x, p.y + 0.1, p.z)
      if (inWater) { v.y = Math.min(v.y + 0.005, 0.06); v.x *= 0.95; v.z *= 0.95 } else v.y -= 0.04
      // y
      let onGround = false
      const ny = p.y + v.y
      if (v.y < 0 && solid(p.x, ny, p.z)) { p.y = Math.floor(ny) + 1; v.y = 0; onGround = true } else if (v.y > 0 && solid(p.x, ny + 0.25, p.z)) v.y = 0; else p.y = ny
      // x・z
      if (solid(p.x + v.x, p.y + 0.01, p.z)) v.x = 0; else p.x += v.x
      if (solid(p.x, p.y + 0.01, p.z + v.z)) v.z = 0; else p.z += v.z
      v.x *= onGround ? 0.588 : 0.98; v.z *= onGround ? 0.588 : 0.98; v.y *= 0.98
      if (p.y < -80) { this.removeItem(e.id); continue }
      if (onGround && Math.abs(v.x) < 0.003 && Math.abs(v.z) < 0.003) { v.x = v.z = 0; e.resting = true }
      if ((this.tickCount + Number(e.id % 2n)) % 2 === 0 || e.resting) deltaMove(this, e.id, e, p, null, onGround)
    }
    // (同じアイテムが近くにあればまとめる: 10 tick に 1 回。名前や説明を付けた物はまとめない)
    if (this.tickCount % 10 !== 0) return
    const list = [...this.items.values()].filter(e => e.resting && !e.item.customName && !e.item.lore && !e.item.nbt)
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      if (!this.items.has(a.id)) continue
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        if (!this.items.has(b.id) || a.item.name !== b.item.name || (a.item.metadata || 0) !== (b.item.metadata || 0)) continue
        if (Math.abs(a.pos.x - b.pos.x) > 0.5 || Math.abs(a.pos.y - b.pos.y) > 0.5 || Math.abs(a.pos.z - b.pos.z) > 0.5) continue
        const max = this.registry.maxStack(a.item.name)
        if (a.item.count + b.item.count > max) continue
        a.item.count += b.item.count
        this.removeItem(b.id)
        // (数が変わったので出し直す)
        this.broadcast('remove_entity', { entity_id_self: a.id })
        this.broadcast('add_item_entity', this.itemEntityPacket(a, { ...a.pos }, { x: 0, y: 0, z: 0 }))
      }
    }
  }

  itemEntityPacket(e, pos = e.pos, motion = { x: 0, y: 0, z: 0 }) {
    return { entity_id_self: e.id, runtime_entity_id: e.id, item: wire(e.item), position: pos, velocity: motion, metadata: [], is_from_fishing: false }
  }

  tickItems() {
    const now = Date.now()
    for (const [id, e] of this.items) {
      if (now - e.born > 5 * 60000) { this.removeItem(id); continue } // 5分で消える
      if (now < e.pickupAt) continue
      for (const p of this.players.values()) {
        if (!p.alive || p.gamemode === 'spectator') continue
        const dx = p.pos.x - e.pos.x, dy = p.pos.y - e.pos.y, dz = p.pos.z - e.pos.z
        // (拾える範囲: 本物と同じく、人の当たり判定を横に 1 マス・上下に 0.5 マス広げた箱にアイテムが重なるか)
        if (Math.abs(dx) > 1.425 || Math.abs(dz) > 1.425 || dy < -1.75 || dy > 0.75) continue
        const before = e.item.count
        const changed = []
        const left = p.inventory.add(e.item, changed)
        if (left === before) continue
        this.broadcast('take_item_entity', { runtime_entity_id: id, target: Number(p.id) })
        p.sendSlots(changed)
        this.removeItem(id)
        // 一部だけ拾えた: 拾う絵で消えるので、残りを新しく置き直す
        if (left > 0) this.dropItem({ ...e.item, count: left }, e.pos, { x: 0, y: 0, z: 0 }, 1000)
        break
      }
    }
  }

  removeItem(id) {
    if (!this.items.delete(id)) return
    this.broadcast('remove_entity', { entity_id_self: id })
  }

  // そのチェストを開いている人
  chestViewers(key) {
    return [...this.players.values()].filter(p => p.inventory.chestKey === key)
  }

  // チェストの中身が変わったとき、開いている人みんなの画面を更新する(統合版も Java 版も)
  syncChestViewers(key, except = null) {
    for (const v of this.chestViewers(key)) if (v !== except) v.syncOpenChest()
  }

  // ---- ブロック ----
  setBlock(x, y, z, hash, except = null) {
    // チェストなどを別のブロックに変えたら、開いている人の画面を閉じて、中身の記録も消す
    // (壊したときの中身は、呼ぶ側(壊す処理)が先に落としている)
    const be = this.world.blockEntity(x, y, z)
    if (be && !/^(chest|trapped_chest|barrel)$/.test(this.registry.blockName(hash))) {
      for (const viewer of this.chestViewers(x + ',' + y + ',' + z)) viewer.closeChest(true)
      this.world.setBlockEntity(x, y, z, null)
    }
    if (!this.world.setBlock(x, y, z, hash)) return false
    this.broadcast('update_block', { position: { x, y, z }, block_runtime_id: hash, flags: { neighbors: true, network: true }, layer: 0 }, except)
    return true
  }

  // 保存する。1人の保存に失敗しても、ほかの人とワールドは保存する。全部できたら true
  save() {
    let ok = true
    const keep = new Set()
    for (const p of this.players.values()) {
      for (const k of p.loaded) keep.add(k)
      try { p.save() } catch (e) { ok = false; this.log('⚠️ ' + p.name + ' を保存できませんでした: ' + e.message) }
    }
    try {
      const n = this.world.save(keep)
      if (n) this.emit('saved', n)
    } catch (e) {
      ok = false
      this.log('⚠️ ワールドを保存できませんでした: ' + e.message)
    }
    return ok
  }

  status() {
    return {
      running: !!this.timer,
      name: this.config.name,
      world: this.config.world,
      port: this.config.port,
      seed: this.world?.seed,
      time: this.world ? Math.floor(this.world.time % 24000) : 0,
      raknet: !!this.config.raknet,
      java: !!this.javaServer,
      javaPort: this.config.javaPort,
      plugins: this.plugins?.list() || [],
      lan: !!this.config.lan && !this.lanFailed,
      motd: this.config.motd || this.config.name,
      uptime: Math.floor((Date.now() - this.started) / 1000),
      players: [...this.players.values()].map(p => ({ edition: p.edition || 'bedrock', name: p.name, gamemode: p.gamemode, pos: { x: Math.floor(p.pos.x), y: Math.floor(p.pos.y), z: Math.floor(p.pos.z) }, health: p.health, via: p.via, op: this.opOf(p), xbox: !!p.authed }))
    }
  }

  async stop(reason = 'サーバーを止めました') {
    if (this.stopping) return
    this.stopping = true
    clearInterval(this.timer)
    clearInterval(this.saveTimer)
    this.timer = null
    // (画面の物を持ち物に戻して保存してから外す)
    for (const pl of this.plugins?.plugins || []) this.plugins.unload(pl)
    const leaving = [...this.players.values(), ...this.connecting]
    for (const p of leaving) p.leave(reason)
    try { this.scripts?.fire('before', 'shutdown', {}); this.scripts && (this.scripts.dirty = true, this.scripts.save()) } catch (_) {}
    const saved = this.save() && !leaving.some(p => p.saveFailed)
    await new Promise(r => setTimeout(r, 300))
    await Promise.all(this.servers.map(s => s.close?.(reason)?.catch?.(() => {})))
    try { this.javaServer?.close() } catch (_) {}
    try { this.netherHttp?.tcp.close() } catch (_) {}
    this.log(saved ? '⏹️ サーバーを止めました(保存済み)' : '⏹️ サーバーを止めました(⚠️ 保存できなかった所があります。上の記録を見てください)')
    this.emit('stopped')
  }
}

function validWorldName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,31}$/.test(name)
}

function cap(s) { return String(s).charAt(0).toUpperCase() + String(s).slice(1) }

// RakNet の「いる?」(unconnected ping)を自分のポートに送り、答え(pong)が来るか
// (pong の中にこのサーバーのワールド名があるときだけ「答えた」とする。ほかのサーバーの pong で間違えないように)
function probeRaknet(port, levelName, ms = 2000) {
  return new Promise(resolve => {
    const dgram = require('dgram')
    const sock = dgram.createSocket('udp4')
    const MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex')
    const pkt = Buffer.concat([Buffer.from([0x01]), Buffer.alloc(8), MAGIC, Buffer.alloc(8)])
    let done = false, timer = null, iv = null
    const finish = ok => { if (done) return; done = true; clearTimeout(timer); clearInterval(iv); try { sock.close() } catch (_) {} resolve(ok) }
    sock.on('message', m => { if (m[0] === 0x1c && (!levelName || m.toString('utf8').includes(';' + levelName + ';'))) finish(true) })
    sock.on('error', () => finish(false))
    const send = () => sock.send(pkt, port, '127.0.0.1', () => {})
    sock.bind(0, () => { send(); iv = setInterval(send, 250) })
    timer = setTimeout(() => finish(false), ms)
  })
}

// UDP のポートが空いているか(少しだけ開いて、すぐ閉じる)
function udpPortFree(port) {
  return new Promise(resolve => {
    const sock = require('dgram').createSocket({ type: 'udp4', reuseAddr: false })
    sock.once('error', () => { try { sock.close() } catch (_) {} resolve(false) })
    sock.bind(port, '0.0.0.0', () => sock.close(() => resolve(true)))
  })
}

function nativeRaknet() {
  try { return !!require('raknet-native')?.Server } catch { return false }
}

module.exports = { Game, DEFAULTS, validWorldName }
