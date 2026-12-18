require('./protocol-ext') // (部品がまだ持っていない新しい版(1.26.70 など)を足す)
// ============================================================
// Bedrock サーバー(公式BDS / PowerNukkitX)に接続するクライアントを作る
//
// スマホ(ARM)で動かすための回避策と、BDS 用の追加処理をまとめたもの。
// ============================================================

require('./raknet-compat')

const crypto = require('crypto')
const path = require('path')

// ログイン時の DeviceId などは毎回ランダムに作られる。
// 公式BDS(オフライン)はこれでプレイヤーを見分けるので、
// そのままだと再接続のたびに別人扱いになり、持ち物も位置も消える。
// 名前から決まる値にするため、bedrock-protocol より先に差し替える。
const util = require('bedrock-protocol/src/datatypes/util')
const originalNextUUID = util.nextUUID
let fixedUUIDs = null
util.nextUUID = () => (fixedUUIDs && fixedUUIDs.length ? fixedUUIDs.shift() : originalNextUUID())

const bedrock = require('bedrock-protocol')
const { loginData } = require('./skin')

// ログインで伝える端末の情報。bedrock-protocol のままだと
//   ・端末名が "PrismarineJS"(ボットのライブラリの名前そのもの)
//   ・Switch としてログインする(認証の種類が Switch)のに、入力はマウス
//   ・端末 ID がログインのたびに変わる
// Switch らしい値にそろえて、ID はボットごとに auth/<名前>/device.json に覚えておく。
// DEVICE_MODEL / LANGUAGE で変えられる
function deviceIdentity(username) {
  const fs = require('fs')
  const file = require('../paths').root('auth', username, 'device.json')
  let saved = {}
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (_) {}
  if (!saved.DeviceId) {
    saved = {
      DeviceId: crypto.randomUUID(),
      SelfSignedId: crypto.randomUUID(),
      PlayFabId: crypto.randomBytes(8).toString('hex')
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(saved, null, 2))
    } catch (_) {}
  }
  return {
    ...saved,
    DeviceModel: process.env.DEVICE_MODEL || 'Switch',
    CurrentInputMode: 3, // ゲームパッド(player_auth_input の input_mode と合わせる)
    DefaultInputMode: 3,
    LanguageCode: process.env.LANGUAGE || 'en_GB',
    // 端末の性能(1.21.42〜)。ライブラリは 0 を送るが、本物の端末は描画距離 6〜96・メモリの段階 1 以上を送る。
    MaxViewDistance: maxViewDistance(),
    MemoryTier: 2
  }
}

// ログインで伝える最大の描画距離(チャンク)。読み込む半径(bot は 6)より小さくせず、6〜96 に収める
function maxViewDistance() {
  const n = Math.round(Number(process.env.MAX_VIEW_DISTANCE) || 12)
  return Math.min(96, Math.max(6, n))
}

// 名前から決まる偽の XUID(16桁)。
// オフラインだと全員 XUID が '0' になり、サーバーに同一人物と
// みなされて後から入った方が前の人を追い出してしまう。
function fakeXuid(username) {
  const hash = crypto.createHash('sha1').update(username).digest()
  return (hash.readBigUInt64BE(0) % 9000000000000000n + 1000000000000000n).toString()
}

// バージョンごとの書き方の違いを直す
//   prepare(名前, 中身): 送る前に、その版の形にした写しを返す
//   receive(名前, 中身): 受け取った物を、ボットが使う形に直す
function packetFixes(protocolTypes) {
  // 1.26.20〜1.26.30 は持ち物の stack_id を { type: 'item_stack_net_id', id } の形で書く。
  // 受け取ったら数字に直し、送るときはその形に戻す(他の版はそのまま数字)
  const stackIdVariant = JSON.stringify(protocolTypes.ItemV4 || '').includes('ItemV4NetIdVariant')
  const walkItems = (value, fn, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 8) return
    if (Array.isArray(value)) { for (const v of value) walkItems(v, fn, depth + 1); return }
    if ('has_stack_id' in value) fn(value)
    for (const k in value) if (value[k] && typeof value[k] === 'object') walkItems(value[k], fn, depth + 1)
  }
  const ITEM_PACKETS = new Set(['inventory_content', 'inventory_slot', 'inventory_transaction', 'mob_equipment', 'mob_armor_equipment'])
  const toNumber = item => { if (item.stack_id && typeof item.stack_id === 'object') item.stack_id = item.stack_id.id ?? 0 }
  const toVariant = item => { if (item.has_stack_id && typeof item.stack_id === 'number') item.stack_id = { type: 'item_stack_net_id', id: item.stack_id } }
  // 1.26.40・1.26.45 の player_auth_input は、後ろの方の項目(transaction など)の前に
  // 「ある」という印(*_presence)が1つずつ入る。中身が無くても、印はいつも true で書く
  const authInput = protocolTypes.packet_player_auth_input
  const presenceFields = (Array.isArray(authInput) ? authInput[1] : []).map(f => f.name).filter(n => n && n.endsWith('_presence'))
  // 1.26.60 からは、殴る・使うのをやめる(inventory_transaction)と腕を振る(animate)に「どちらの手か」(hand)が入る。
  // 書いていなければ利き手(main_hand)にする(無いと送れない)
  const handTransaction = JSON.stringify(protocolTypes.Transaction || '').includes('"hand"')
  const handAnimate = JSON.stringify(protocolTypes.packet_animate || '').includes('"hand"')
  const HAND_TRANSACTIONS = new Set(['item_use_on_entity', 'item_release'])
  // 1.21.20 より前は、持ち物の枠の種類(slot_type)が { container_id } ではなく、種類の名前だけ。
  // 送るときは名前だけにして、受け取ったら { container_id } の形にそろえる
  // (古い BDS で持ち物の操作が全部 status 49 で断られ、道具を作れなかった)
  const plainSlotType = !protocolTypes.FullContainerName
  const SLOT_PACKETS = new Set(['item_stack_request', 'item_stack_response', 'player_auth_input'])
  const walkSlotTypes = (value, fn, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 10) return
    if (Array.isArray(value)) { for (const v of value) walkSlotTypes(v, fn, depth + 1); return }
    if ('slot_type' in value) value.slot_type = fn(value.slot_type)
    for (const k in value) if (value[k] && typeof value[k] === 'object') walkSlotTypes(value[k], fn, depth + 1)
  }
  // 持ち物の操作(item_stack_request)の「種類の番号」(legacy_type_id)。minecraft-data の type_id は、Mojang の資料でいう
  // 「並びの何番目か」(0, 1, 2, … の通し番号)で、本当の種類の番号はその次の legacy_type_id の方。
  // 1.26.60(プロトコル 2225)からは、並びから「容器に置く・取る」(7・8)が消えたが、種類の番号は欠番のまま残り、
  // 「予約」(18)が増えたので、結果(results_deprecated)は 19 → 20 になった。bot は 19 のまま送っていて、
  // サーバーは読めずに切っていた(作業台で板材を作るたびに切られ、入ったり抜けたりをくり返していた)。
  // その版では書いた数字を使わず、並びから本当の番号を出す(7 番目から後ろを 2 つずらす)
  const actionNames = (() => {
    let found = null
    const visit = node => {
      if (found || !node || typeof node !== 'object') return
      if (Array.isArray(node) && node[0] === 'mapper' && node[1]?.mappings && Object.values(node[1].mappings).includes('craft_recipe')) { found = node[1].mappings; return }
      for (const k in node) visit(node[k])
    }
    visit(protocolTypes.ItemStackRequest)
    return found
  })()
  const actionIds = new Map()
  // (古い版は、書いた数字のまま送る。前から動いているので変えない)
  if (actionNames && Object.values(actionNames).includes('craft_reserved') && !Object.values(actionNames).includes('place_in_container')) {
    for (const [k, v] of Object.entries(actionNames)) actionIds.set(v, Number(k) >= 7 ? Number(k) + 2 : Number(k))
  }
  const fixActionIds = params => {
    let copy = null
    params.requests?.forEach((r, i) => r.actions?.forEach((a, j) => {
      const id = actionIds.get(a.type_id)
      if (id === undefined || a.legacy_type_id === id) return
      copy ||= structuredClone(params)
      copy.requests[i].actions[j].legacy_type_id = id
    }))
    return copy || params
  }
  const toPlainSlot = t => (t && typeof t === 'object' ? t.container_id : t)
  const toFullSlot = t => (typeof t === 'string' ? { container_id: t } : t)
  const prepare = (name, params) => {
    if (name === 'item_stack_request' && actionIds.size) params = fixActionIds(params)
    if (plainSlotType && SLOT_PACKETS.has(name)) {
      params = structuredClone(params)
      walkSlotTypes(params, toPlainSlot)
    }
    const presence = name === 'player_auth_input' && presenceFields.length > 0
    const hand = (handTransaction && name === 'inventory_transaction' && HAND_TRANSACTIONS.has(params.transaction?.transaction_type) && params.transaction.transaction_data?.hand === undefined) ||
      (handAnimate && name === 'animate' && params.hand === undefined)
    if (!presence && !hand && (!stackIdVariant || !ITEM_PACKETS.has(name) && name !== 'player_auth_input')) return params
    const copy = structuredClone(params)
    if (stackIdVariant) walkItems(copy, toVariant)
    if (presence) {
      for (const f of presenceFields) copy[f] = true
      if (copy.transaction) copy.transaction.actions_presence = true
    }
    if (hand && name === 'animate') copy.hand = 'main_hand'
    else if (hand) copy.transaction.transaction_data.hand = 'main_hand'
    return copy
  }
  const receive = (name, params) => {
    if (stackIdVariant && ITEM_PACKETS.has(name)) walkItems(params, toNumber)
    if (plainSlotType && SLOT_PACKETS.has(name)) walkSlotTypes(params, toFullSlot)
  }
  // 1.16.201・1.16.210: アイテムなどの書き方がまったく違うので、別の所(legacy-116.js)で今の形と読みかえる
  const legacy = require('./legacy-116').legacyFixes(protocolTypes)
  if (!legacy) return { prepare, receive }
  return {
    prepare: (name, params) => legacy.prepare(name, prepare(name, params)),
    receive: (name, params) => { legacy.receive(name, params); receive(name, params) }
  }
}

// ---------- サーバーへの NetherNet(26.60 からの本物のつなぎ方) ----------
// 統合版 26.60(2026-10-27)から、本物のクライアントはサーバーに RakNet でつながず、NetherNet でつなぐ:
//   1. GET  https://<host>:<port>/v1/join            → 200 なら NetherNet が使える(名前・protocol・version・人数が JSON で届く)
//   2. POST https://<host>:<port>/v1/join/<自分の networkId>  本文 = WebRTC の offer(SDP。ICE の候補を全部入れる)
//      → 200 の本文が answer(SDP)
//   3. WebRTC のデータチャンネル ReliableDataChannel / UnreliableDataChannel で、ゲームのパケットを送り合う
//      (先頭1バイトが「残りの切れ端の数」。LAN の NetherNet と同じ)
// 合図は HTTPS が本来の形。HTTP しか答えないサーバーもあるので、HTTPS がだめなら HTTP も試す
const netherHttp = new Map() // "host:port" → { ok, base, info, at }
async function probeNetherHttp(host, port, timeoutMs = 5000) {
  const key = `${host}:${port}`
  const hit = netherHttp.get(key)
  if (hit && Date.now() - hit.at < 10 * 60000) return hit
  let result = { ok: false, at: Date.now() }
  for (const scheme of ['https', 'http']) {
    try {
      const res = await fetch(`${scheme}://${host}:${port}/v1/join`, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) continue
      const info = await res.json().catch(() => ({}))
      result = { ok: true, base: `${scheme}://${host}:${port}`, info, at: Date.now() }
      break
    } catch (_) {}
  }
  netherHttp.set(key, result)
  return result
}
function netherHttpCached(host, port) {
  return netherHttp.get(`${host}:${port}`) || null
}

// nethernet の Client に渡す「合図の送り先」: offer を HTTP で送って、answer を受け取る
// (ライブラリは offer を作った直後に送ろうとし、ICE の候補は1つずつ後から渡すが、HTTP の合図は1回で全部送る決まりなので、
//  候補が集まり終わるのを待ってから、SDP に入れて送る)
function netherHttpSignal(nn, base) {
  const { SignalType, SignalStructure } = require('nethernet/src/signalling')
  const candidates = []
  let sent = false
  return signal => {
    if (signal.type === SignalType.CandidateAdd) { candidates.push(signal.data); return }
    if (signal.type !== SignalType.ConnectRequest || sent) return
    sent = true
    const rtc = nn.rtcConnection
    ;(async () => {
      for (let i = 0; i < 30 && rtc && rtc.iceGatheringState !== 'complete'; i++) await new Promise(resolve => setTimeout(resolve, 100))
      let sdp = signal.data
      const eol = sdp.includes('\r\n') ? '\r\n' : '\n'
      const have = new Set(sdp.split(/\r?\n/).filter(l => l.startsWith('a=candidate:')))
      const extra = candidates.map(c => 'a=' + String(c).replace(/^a=/, '')).filter(l => !have.has(l))
      if (extra.length || !/a=end-of-candidates/.test(sdp)) {
        sdp = sdp.replace(/(\r?\n)*$/, '') + eol + [...extra, ...(/a=end-of-candidates/.test(sdp) ? [] : ['a=end-of-candidates'])].join(eol) + eol
      }
      if (process.env.DEBUG_NETHER) {
        const part = i => { try { return JSON.parse(Buffer.from(String(nn.identity?.token || '').split('.')[i], 'base64url').toString('utf8')) } catch (_) { return {} } }
        const head = part(0)
        const claims = part(1)
        console.log(`[nether] token alg=${head.alg} 欄=${Object.keys(claims).join(',')} iss=${claims.iss} aud=${claims.aud}`)
      }
      if (process.env.DEBUG_NETHER) console.log(`[nether] offer: identity=${/a=identity:/.test(sdp)} 候補=${(sdp.match(/a=candidate:/g) || []).length}\n${sdp.split(/\r?\n/).filter(l => !/^a=identity/.test(l)).join('\n')}`)
      const res = await fetch(`${base}/v1/join/${nn.networkId}`, { method: 'POST', headers: { 'Content-Type': 'application/sdp', Accept: 'application/sdp' }, body: sdp, signal: AbortSignal.timeout(15000) })
      const text = await res.text()
      // 200 でも SDP でない返事(BDS 26.66 は数字だけ「37」を返す)は断られた印。本人の証明(Xbox の署名 a=identity)が
      // 無い申し込みを、1.26.66 からの BDS は online-mode=false でも受け付けない(オフラインの bot は入れない)
      // (SDP の answer なら、1行目が「v=0」で、データの通り道(m=application)と鍵の指紋(a=fingerprint)がある)
      const looksSdp = /^v=0\r?\n/.test(text.trimStart()) && /\nm=application /.test(text) && /\na=fingerprint:/.test(text)
      if (res.ok && !looksSdp) {
        const entry = [...netherHttp.values()].find(e => e.base === base)
        if (entry) entry.rejected = `返事 ${text.trim().slice(0, 20)}`
        throw new Error(`NetherNet の申し込みを断られた(返事「${text.trim().slice(0, 40)}」)。` +
          (/a=identity:/.test(sdp) ? '' : '1.26.66 からの BDS は、Microsoft アカウントの bot(AUTH=microsoft)でないと入れない'))
      }
      if (!res.ok) {
        // はっきり断られた(本人の証明(a=identity)を受け付けない など): このサーバーでは、しばらく NetherNet を使わない
        const entry = [...netherHttp.values()].find(e => e.base === base)
        if (entry) entry.rejected = `HTTP ${res.status}${text ? ' ' + text.slice(0, 60) : ''}`
        throw new Error(`NetherNet の合図を断られた(HTTP ${res.status}${text ? ': ' + text.slice(0, 160) : ''})。次は RakNet でつなぐ`)
      }
      nn.handleSignal(new SignalStructure(SignalType.ConnectResponse, nn.connectionId, text, nn.serverNetworkId))
    })().catch(err => {
      console.log(`⚠️ ${err.message}`)
      nn.failNegotiation(nn.serverNetworkId, 'signalling')
    })
  }
}

// transport: 'raknet'(BDS・PowerNukkitX) / 'nethernet'(スマホなどで開いた LAN のワールド)
//            / 'netherhttp'(サーバーへ NetherNet で。26.60 からの本物のつなぎ方。上の probeNetherHttp で使えるか確かめてから)
//            / 'friend'(Xbox のフレンドが開いているワールド。friend にフレンドの名前かワールド名(空ならどれでも))
// realm: Realms の招待コード(あれば Realms に入る)
// auth: 'offline'(アカウントなし) / 'microsoft'(Microsoft アカウント。auth/名前/ にトークンを保存)
// advertisedHost: ログインのときにサーバーへ伝えるアドレス(ServerAddress)。移動(transfer)で IP に移っても、
// protocol: 名乗るプロトコル番号(省略なら version の番号)。データの無い新しい版のサーバーに、
//   一番新しいデータ(version)の形で話しつつ、相手の番号を名乗って入るため(番号だけ上がった版なら入れる)
function createClient({ host, port, username, version, transport = 'raknet', auth = 'offline', networkId, friend = '', realm = '', skin = 'classic', advertisedHost = null, protocol = null }) {
  const online = auth === 'microsoft' || transport === 'friend' || !!realm
  require('./raknet-compat').setProtocolForVersion(version)
  const client = bedrock.createClient({
    // NetherNet は LAN 全体に呼びかけて見つける(自分のスマホで開いたワールドも同じ)
    host: transport === 'nethernet' && host === '127.0.0.1' ? '255.255.255.255' : host,
    port,
    username,
    version,
    offline: !online,
    ...(online && {
      profilesFolder: require('../paths').root('auth', username),
      onMsaCode: d => console.log(`🔑 ${username}: ${d.verification_uri} でコード ${d.user_code} を入力して、この bot 用の Microsoft アカウントでログインしてください`)
    }),
    ...(transport === 'nethernet' && {
      transport: 'nethernet',
      nethernet: { networkId: BigInt(networkId), signalling: 'lan' }
    }),
    // (相手の networkId は HTTP の合図では使わない。ライブラリが値を要るので 1 にしておく)
    ...(transport === 'netherhttp' && {
      transport: 'nethernet',
      nethernet: { networkId: 1n, signalling: 'http' }
    }),
    // フレンドのワールドの合図(signalling)は、新しい方式(JSON-RPC)の中継を通す。今の Minecraft のホストは
    // そちらにしかいないので、古い方式で送ると中継が「Player not found」と返し、ホストに届かず connecterror:14 になっていた
    // (ライブラリは古い方式につながる限り新しい方式に切り替えない)
    ...(transport === 'friend' && {
      world: { pickSession: sessions => pickFriendWorld(sessions, friend, username) },
      nethernet: { _signallingProtocol: process.env.FRIEND_SIGNALLING || 'jsonrpc' }
    }),
    // Realms: 招待コード(招待リンク)で入る。フレンドでなくても入れる(どこへつなぐかは Realms に聞く)
    ...(realm && { realms: { realmInvite: realm } }),
    // 本物の RakNet(raknet-native)が使えればそちら。なければ純 JS 版(jsp-raknet。raknet-compat.js で直して使う)
    raknetBackend: require('./raknet-compat').nativeRaknet ? 'raknet-native' : 'jsp-raknet',
    // フレンド・LAN のワールド(NetherNet = WebRTC)は、純 JS の WebRTC(werift)でつなぐので、スマホだと9秒では間に合わない
    // (外のサーバーは、通信が落ちて送り直すうちに9秒を超える(大きなサーバーで、暗号の準備の途中で時間切れになっていた))
    connectTimeout: Number(process.env.CONNECT_TIMEOUT) || (transport === 'raknet' && !realm ? (/^(127\.|10\.|192\.168\.|localhost$)/.test(host) ? 9000 : 25000) : 30000),
    // ワーカースレッドだと raknet-compat のパッチが効かない
    useRaknetWorkers: false,
    // ping は raknet-native 前提なので飛ばす
    skipPing: true,
    skinData: { ...loginData(skin, username), ...deviceIdentity(username) }
  })

  // (ライブラリは名乗る番号を options.protocolVersion から、つないだ後に読む。ここで差し替えれば間に合う)
  if (protocol && Number(protocol) !== client.options.protocolVersion) client.options.protocolVersion = Number(protocol)

  // 遅れの確かめ(network_stack_latency)への返事は、本物のクライアントと同じく時刻を 100万倍して返す
  // (今の統合版はそうする。PS5 だけ 1000 倍。Geyser・Boar は割って照らし合わせるので、そのまま返すと
  // (ライブラリはつないだとき(connect_allowed)に、そのまま返す処理を足すので、そのあとで差し替える)
  const answerLatency = () => {
    client.removeAllListeners('network_stack_latency')
    client.on('network_stack_latency', packet => {
      if (process.env.DEBUG && (client.latencyLogged = (client.latencyLogged || 0) + 1) <= 3) console.log(`[debug] 遅れの確かめ: ${packet.timestamp} 返事がいる=${packet.needs_response}`)
      if (!packet.needs_response) return
      //  そのまま掛けると範囲を超えて書けず、ボットが落ちた)
      client.queue('network_stack_latency', { timestamp: BigInt.asUintN(64, BigInt(packet.timestamp) * 1000000n), needs_response: false })
    })
  }
  answerLatency()
  client.once('connect_allowed', answerLatency)

  // サーバーへの NetherNet: LAN に呼びかける仕組みは止めて、合図を HTTP で送る(つなぐ前に差し替える)
  // (ping を飛ばすと、つなぐ準備(connect_allowed)は createClient の中で済んでしまうので、もうできていればすぐ差し替える)
  if (transport === 'netherhttp') {
    const useHttp = () => {
      const nn = client.connection?.nethernet
      if (!nn) return
      clearInterval(nn.pingInterval)
      const probed = netherHttpCached(host, port)
      nn.signalHandler = netherHttpSignal(nn, probed?.base || `https://${host}:${port}`)
      // ライブラリが先に「つなぐ」を始めていたら、相手(LAN の返事)を待ったまま止まっている。
      // HTTP の合図ではその返事は来ないので、ここで申し込み(offer)を始める
      // (待ったままだと 15 秒後に connecterror:14 になり、BDS 26.66 に入れなかった)
      if (nn._pendingConnect) {
        nn._pendingConnect = false
        nn.startOffer()
      }
    }
    if (client.connection) useHttp()
    else client.once('connect_allowed', useHttp)
  }

  // ログインのデータを作る間だけ、伝えるアドレスを差し替える(つなぐ先は host のまま。つながったあとに作られる)
  if (advertisedHost && advertisedHost !== host) {
    const makeChain = client.createClientUserChain
    client.createClientUserChain = (...args) => {
      const real = client.options.host
      client.options.host = advertisedHost
      console.log(`🏷️ ログインで伝えるアドレス: ${advertisedHost}:${client.options.port}(つなぐ先は ${real})`)
      try {
        return makeChain(...args)
      } finally {
        client.options.host = real
      }
    }
  }

  // オフラインのときだけ: XUID を名前から決まる値にする(アカウントがあればサーバーが本物を使う)
  if (!online) {
    // skipPing だと profile は createClient の中で同期的に作られ、
    // ログイン情報はその後(サーバー接続時)に作られるので、ここで間に合う。
    client.profile.xuid = fakeXuid(username)
  }

  // DeviceId・PlayFabId・SelfSignedId は、アカウントがあってもなくても名前から決まる同じ値にする
  // (本物のクライアントは同じ端末の ID を使い続ける。接続のたびに変わると、
  //  ロビーから本サーバーへ移るサーバーで別人扱いされて弾かれることがある)
  // DeviceId, PlayFabId, SelfSignedId の順に使われる
  const createUserChain = client.createClientUserChain
  client.createClientUserChain = (...args) => {
    fixedUUIDs = ['device', 'playfab', 'self'].map(kind => util.uuidFrom(username + ':' + kind))
    try {
      return createUserChain(...args)
    } finally {
      fixedUUIDs = null
    }
  }

  // 調べ物用: DEBUG_PACKETS=update_block,level_event のように書くと、届いたパケットを表示する(送る方は >名前)
  const watch = new Set((process.env.DEBUG_PACKETS || '').split(',').filter(Boolean))

  // そのバージョンに無いパケットは送らない(古いサーバー用。例: 1.21.2 以前の serverbound_loading_screen)
  const protocolTypes = require('minecraft-data')('bedrock_' + version).protocol.types
  const known = new Set(Object.keys(protocolTypes)
    .filter(k => k.startsWith('packet_')).map(k => k.slice(7)))
  const { prepare, receive } = packetFixes(protocolTypes)

  const queue = client.queue.bind(client)
  client.queue = (name, params) => {
    if (name === 'player_auth_input' && watch.has('>dig') && params.block_action) console.log(`[send] dig tick=${params.tick} pos=${['x', 'y', 'z'].map(k => params.position[k].toFixed(1))} ` + params.block_action.map(a => `${a.action}@${a.position.x},${a.position.y},${a.position.z}/${a.face}`).join(' '))
    if (watch.has('>' + name) || (watch.has('>*') && name !== 'player_auth_input')) console.log(`[send] ${name} ` + JSON.stringify(params, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, Number(process.env.DEBUG_PACKETS_LEN || 400)))
    // (prepare が null を返したら、その版では送れない物なので送らない)
    const fixed = known.has(name) ? prepare(name, params) : null
    return fixed ? queue(name, fixed) : undefined
  }
  // 読めない通信(ライブラリの表にない形。サーバー独自のものや、版の違い)は、その1つだけ捨てて続ける。
  const unreadable = new Set()
  // (読む部品(deserializer)は、つなぐ準備(connect_allowed)でできる。フレンドのワールド・Realms は、Xbox に聞いてから準備するので、
  //  createClient から戻った時点ではまだない。前はここで触って「parsePacketBuffer を読めない」で落ちていた)
  const markUnreadable = () => {
    const deserializer = client.deserializer
    if (!deserializer || deserializer._unreadableMarked) return
    deserializer._unreadableMarked = true
    const parse = deserializer.parsePacketBuffer.bind(deserializer)
    deserializer.parsePacketBuffer = packet => {
      try {
        return parse(packet)
      } catch (e) {
        let id = 0
        for (let i = 0, shift = 0; i < 5 && i < packet.length; i++, shift += 7) { id |= (packet[i] & 0x7f) << shift; if (!(packet[i] & 0x80)) break }
        e.unreadable = { id: id & 0x3ff, length: packet.length }
        throw e
      }
    }
  }
  if (client.deserializer) markUnreadable()
  else client.once('connect_allowed', markUnreadable)
  const emitBefore = client.emit
  client.emit = function (event, error, ...rest) {
    if (event === 'error' && error?.unreadable) {
      const { id, length } = error.unreadable
      if (!unreadable.has(id)) { unreadable.add(id); console.log(`⚠️ 読めない通信を捨てた(番号 ${id}・${length} バイト: ${String(error.message).slice(0, 80)})`) }
      return true
    }
    return emitBefore.call(this, event, error, ...rest)
  }

  const write = client.write.bind(client)
  // リソースパック: 本物と同じ2段階で返す。案内(resource_packs_info)には「全部持っている(have_all_packs)」、
  // 並び(resource_pack_stack)が来てから「終わった(completed)」。ライブラリはすぐ completed と返すので、
  let packStage = 'none'
  client.on('resource_packs_info', () => { packStage = 'info' })
  client.on('resource_pack_stack', () => { packStage = 'stack' })
  client.write = (name, params) => {
    // (ライブラリの返事は、案内を受け取った見張りより先に動くので、「並びがまだ来ていない最初の completed」で見分ける)
    if (process.env.PACK_TWO_STEP === '1' && name === 'resource_pack_client_response' && params?.response_status === 'completed' && packStage !== 'stack' && packStage !== 'answered') {
      params = { ...params, response_status: 'have_all_packs', response_status_name: process.env.PACK_HAVE_NAME ?? 'resourcepackstackhaveall' }
      packStage = 'answered'
    }
    if (watch.has('>' + name) || watch.has('>*')) console.log(`[send] ${name} ` + JSON.stringify(params, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, Number(process.env.DEBUG_PACKETS_LEN || 400)))
    const fixed = known.has(name) ? prepare(name, params) : null
    return fixed ? write(name, fixed) : undefined
  }

  // 公式BDSは「ロード画面が終わった」と言われるまで player_auth_input を
  // 全部無視する(移動も向きも反映されない)。スポーン時に送っておく。
  // (PowerNukkitX では不要だが、送っても問題ない)
  client.on('spawn', () => {
    client.queue('serverbound_loading_screen', { type: 1 }) // 開始
    client.queue('serverbound_loading_screen', { type: 2 }) // 終了
  })

  // close() は全リスナーを外すのに、接続タイムアウトのタイマーは残る。
  // その後に 'error' が出ると受け手がいなくてプロセスごと落ちるので、
  // 受け手がいない 'error' はログだけにする。
  const emit = client.emit.bind(client)
  client.emit = (event, ...args) => {
    if (watch.has('*') && event === 'packet') console.log(`[packet*] ${args[0]?.data?.name}`)
    receive(event, args[0])
    if (watch.has(event)) console.log(`[packet] ${event} ` + JSON.stringify(args[0], (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, Number(process.env.DEBUG_PACKETS_LEN || 400)))
    if (event === 'error' && client.listenerCount('error') === 0) {
      console.log('⚠️ (切断済みの接続のエラー)', args[0]?.message)
      return false
    }
    return emit(event, ...args)
  }

  return client
}

// フレンドが開いているワールド(Xbox のセッション)の一覧から、入るワールドを選ぶ
//   want: フレンドの名前かワールド名の一部(空ならどれでも)。見つかった一覧はログに出す
// (セッションの中身(customProperties)は空のことが多いので、ホストはゲーマータグを調べて出す)
function describeWorld(s, names = {}) {
  const c = s.customProperties || {}
  return {
    host: c.hostName || names[s.ownerXuid] || s.ownerXuid || '?',
    world: c.worldName || '?',
    version: c.version || '?',
    players: `${c.MemberCount ?? '?'}/${c.MaxMemberCount ?? '?'}`
  }
}
// 入れた名前(ゲーマータグ)を xuid に変える(一度調べたら覚えておく)
// (xuid → ゲーマータグの逆引きは Xbox が 404 を返すので使わない)
const gamertagXuids = new Map()
async function wantedXuid(want, username) {
  if (!want) return null
  if (/^\d+$/.test(want)) return want
  if (!gamertagXuids.has(want.toLowerCase())) {
    try {
      const { xboxFor } = require('./xbox-friends')
      const profile = await xboxFor(username).getProfile({ gamertag: want })
      gamertagXuids.set(want.toLowerCase(), profile.xuid)
    } catch (_) { return null }
  }
  return gamertagXuids.get(want.toLowerCase())
}

// 新しい方式(JSON-RPC)の合図の宛先は、数字の NetherNetId ではなく、ワールドの情報にある GUID(PmsgId)。
// ライブラリは NetherNetId をそのまま宛先に入れるので、中継に「toPlayerId を GUID に変えられない」と全部はじかれていた。
// 行き: NetherNetId → PmsgId、帰り: PmsgId → NetherNetId(ライブラリは送り主がホストの NetherNetId でない返事を捨てる)
const pmsgIds = new Map() // NetherNetId → PmsgId
const netherNetIds = new Map() // PmsgId(小文字) → NetherNetId
function rememberPmsgIds(session) {
  for (const c of session?.customProperties?.SupportedConnections || []) {
    if (!c.NetherNetId || !c.PmsgId) continue
    pmsgIds.set(String(c.NetherNetId), String(c.PmsgId))
    netherNetIds.set(String(c.PmsgId).toLowerCase(), String(c.NetherNetId))
  }
}
;(() => {
  const { NethernetSignal } = require('bedrock-protocol/src/nethernet/signalling')
  if (NethernetSignal.prototype._pmsgPatched) return
  NethernetSignal.prototype._pmsgPatched = true
  const write = NethernetSignal.prototype.write
  NethernetSignal.prototype.write = function (signal) {
    const to = this._protocol === 'jsonrpc' && pmsgIds.get(String(signal.networkId))
    if (to) signal = Object.assign(Object.create(Object.getPrototypeOf(signal)), signal, { networkId: to })
    return write.call(this, signal)
  }
  const emit = NethernetSignal.prototype.emit
  NethernetSignal.prototype.emit = function (event, signal, ...rest) {
    if (event === 'signal' && signal?.networkId != null) {
      const from = netherNetIds.get(String(signal.networkId).toLowerCase())
      if (from) signal.networkId = from
    }
    return emit.call(this, event, signal, ...rest)
  }
})()

// フレンドのワールドで切れたとき、なぜ切れたかを出す(ライブラリは理由を捨てて「close」だけにする)
;(() => {
  const { Client } = require('nethernet')
  if (Client._reasonPatched) return
  Client._reasonPatched = true
  const emit = Client.prototype.emit
  Client.prototype.emit = function (event, address, reason, ...rest) {
    if (event === 'disconnect' && !this._reasonLogged) {
      this._reasonLogged = true
      const r = String(reason ?? address ?? '')
      const m = /^connecterror:(\d+)/.exec(r)
      console.log(`🌍 ホストとの通信が切れた: ${m ? `ホストがつなぐのを断った(connecterror:${m[1]}。フレンドだけのワールドで持ち主とフレンドでない、満員、ホストの版が違うなど)`
        : r === 'disconnected' ? 'ホストまでの通り道(WebRTC)がつながらなかった・途中で切れた(回線・Wi-Fi の制限か、ホストがもういない古いワールド)' : r}`)
    }
    return emit.call(this, event, address, reason, ...rest)
  }
})()

// 1.26.60 のホストは、入ってくる人ごとに合言葉(nonce)を Xbox のセッションの customProperties.nonces[xuid] に書き、
// ログインのクライアント情報に同じ nonce が入っていないと nonce_missing で弾く(本物の Minecraft は「Waiting for server nonce」で待つ)。
// ライブラリはこれを知らないので、セッションに参加した後(worldAuthenticate の後)に自分の nonce が書かれるのを待って、クライアント情報に入れる
;(() => {
  const auth = require('bedrock-protocol/src/client/auth')
  if (auth._noncePatched) return
  auth._noncePatched = true
  const worldAuthenticate = auth.worldAuthenticate
  auth.worldAuthenticate = async (client, options) => {
    await worldAuthenticate(client, options)
    const session = client.nethernet?.session
    if (!session || client._closed) return
    const first = session.current?.properties?.custom
    // 合図の方式: ワールドの情報に GUID の宛先(PmsgId)があれば新しい方式(JSON-RPC)、なければ古い方式
    // (1.26.60 より前のホストにも入れるように。FRIEND_SIGNALLING で決め打ちもできる)
    if (!process.env.FRIEND_SIGNALLING && first?.SupportedConnections) {
      options.nethernet._signallingProtocol = first.SupportedConnections.some(c => c.NetherNetId && c.PmsgId) ? 'jsonrpc' : 'legacy'
    }
    // 合言葉の欄(nonces)を持たないホスト(古い版)は、合言葉が要らないので待たない
    if (first && !('nonces' in first)) return
    try {
      const { xboxFor } = require('./xbox-friends')
      const xbox = xboxFor(options.username)
      const me = await xbox.getProfile('me')
      for (let i = 0; i < 20 && !client._closed; i++) {
        const custom = session.current?.properties?.custom || (await xbox.getSession(session.name).catch(() => null))?.properties?.custom
        const nonce = custom?.nonces?.[me.xuid]
        if (nonce) {
          options.skinData = { ...options.skinData, Nonce: nonce }
          console.log('🌍 ホストから合言葉(nonce)が届いた')
          return
        }
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      console.log('🌍 ホストから合言葉(nonce)が届かない(古いホストなら要らない。このまま入る)')
    } catch (e) {
      console.log(`🌍 合言葉(nonce)を調べられなかった(${e.message})`)
    }
  }
})()

// 前に選んだワールド(入り直すときも同じワールドに入る。findFriendWorld で決めた物を pickSession でも使う)
let chosenWorld = null
// 入れなかったセッション(sessionRef.name → 回数)。同じワールドが2つ見えることがあり(片方はホストが開き直す前の古い物)、
// 古い方は合言葉までは進むが、その先で切れる。入れなかった方は後回しにして、もう片方を試す
const failedWorlds = new Map()
function friendJoinFailed() {
  const name = chosenWorld?.sessionRef?.name
  if (!name) return
  failedWorlds.set(name, (failedWorlds.get(name) || 0) + 1)
  chosenWorld = null
}

// ワールドの持ち主(ホスト)とフレンドか(5分覚えておく)
const friendCache = new Map()
async function isFriendOf(username, xuid) {
  const hit = friendCache.get(xuid)
  if (hit && hit.until > Date.now()) return hit.rel
  const { relationTo } = require('./xbox-friends')
  const rel = await relationTo(username, xuid)
  friendCache.set(xuid, { rel, until: Date.now() + 5 * 60000 })
  return rel
}

// 入れないワールドなら、その理由(入れるなら null)
//  Xbox に見えるのは「フォローしている人がいるワールド」なので、フレンドのフレンドのワールドも混ざる。
//  「フレンドだけ」のワールドは、持ち主とフレンドでないとホストが返事をせず、つなぎに行っても connecterror:14 で終わる
async function whyNotJoinable(s, username) {
  const c = s.customProperties || {}
  if (c.Joinability === 'invite_only') return '招待した人だけ入れるワールド'
  // (フレンドになっていない相手のワールドは、中身(ワールド名・版・つなぎ先)が空で届く)
  if (!c.version && !c.protocol && !c.SupportedConnections) return '中身が見えない(持ち主とまだフレンドでない、またはワールドのマルチプレイがオフ)'
  const host = c.ownerId || s.ownerXuid
  if (c.Joinability === 'joinable_by_friends' && host && host !== s.ownerXuid) {
    const rel = await isFriendOf(username, host)
    if (rel && !rel.isFriend) return `フレンドだけ入れるワールドで、持ち主の ${rel.gamertag || host} とフレンドでない(フレンドの ${c.hostName || s.ownerXuid} さんが遊びに行っている先)`
  }
  return null
}

// 入れるワールドを選ぶ。満員・閉じた・入れない設定のワールドは選ばない。前に選んだワールドがあればそれを優先する
//  FRIEND_KEY(管理画面の一覧のボタンで選んだ「xuid|ワールド名」)があれば、まずそのワールドだけを選ぶ(名前の似たワールドと取り違えない)
function keyOf(s) { return `${s.ownerXuid}|${s.customProperties?.worldName || ''}` }
async function chooseFriendWorld(sessions, want, username) {
  const exact = process.env.FRIEND_KEY && sessions.filter(s => keyOf(s) === process.env.FRIEND_KEY && !s.relatedInfo?.closed)
  if (exact?.length) sessions = exact
  const key = (want || '').toLowerCase()
  const byName = s => { const d = describeWorld(s); return d.world.toLowerCase().includes(key) || d.host.toLowerCase() === key }
  // ワールド名・ホストの名前で見つからないときだけ、ゲーマータグを Xbox に聞いて xuid で比べる
  const wantXuid = want && (/^\d+$/.test(want) || !sessions.some(byName)) ? await wantedXuid(want, username) : null
  const names = wantXuid ? { [wantXuid]: want } : {}
  const matches = s => !want || exact?.length || (wantXuid && (s.ownerXuid === wantXuid || s.customProperties?.ownerId === wantXuid)) || byName(s)
  const full = s => { const c = s.customProperties || {}; return c.MaxMemberCount > 0 && c.MemberCount >= c.MaxMemberCount }
  const candidates = sessions.filter(s => matches(s) && !s.relatedInfo?.closed)
  const blocked = new Map()
  for (const s of candidates) {
    const why = await whyNotJoinable(s, username).catch(() => null)
    if (why) blocked.set(s, why)
  }
  const fails = s => failedWorlds.get(s.sessionRef?.name) || 0
  const open = candidates.filter(s => !full(s) && !blocked.has(s)).sort((a, b) => fails(a) - fails(b))
  const same = chosenWorld && open.find(s => s.sessionRef?.name === chosenWorld.sessionRef?.name || (s.ownerXuid === chosenWorld.ownerXuid && describeWorld(s).world === describeWorld(chosenWorld).world))
  return { picked: same || open[0] || null, full: candidates.some(full) && open.length === 0, blocked, names }
}

// 入る前に、フレンドのワールドを Xbox に聞いて選び、そのワールドの版を決める
//   戻り値: { version, note } / ワールドが無ければ { version: null, note: なぜ無いか }
async function findFriendWorld(username, want) {
  const { xboxFor } = require('./xbox-friends')
  const { pick, warning } = require('./version')
  const xbox = xboxFor(username)
  const me = await xbox.getProfile('me')
  // bot が、入りたいワールドの持ち主と同じアカウントでログインしている: 自分のワールドには自分で入れない
  if (want && (want.toLowerCase() === String(me.gamertag || '').toLowerCase() || want === String(me.xuid))) return { version: null, note: sameAccountNote(me.gamertag) }
  const sessions = await xbox.getActivityHandles(me.xuid)
  const { picked, full, blocked, names } = await chooseFriendWorld(sessions, want, username)
  if (!picked) {
    const list = sessions.map(s => { const d = describeWorld(s, names); return `${d.world}(${d.host}、${d.version}、${d.players}人)` })
    const why = blocked.size ? `入れるワールドがない: ${[...blocked].map(([s, r]) => `「${describeWorld(s, names).world}」は${r}`).join('、')}`
      : full ? `「${want}」のワールドは満員` : sessions.length === 0
      ? `フレンドが開いているワールドがない(ホストがワールドを開いていて、この bot(${me.gamertag})とフレンドになっているか見てください。bot がワールドを開いている人と同じアカウントなら入れません)`
      : `「${want}」に合うワールドがない(見えているのは ${list.join('、')})`
    return { version: null, note: why }
  }
  chosenWorld = picked
  rememberPmsgIds(picked)
  const c = picked.customProperties || {}
  const d = describeWorld(picked, names)
  const version = pick({ protocol: Number(c.protocol), version: c.version }) || null
  const note = `フレンドのワールド「${d.world}」(ホスト ${d.host}、${d.version}、${d.players}人)` +
    (version ? warning(version, { protocol: Number(c.protocol) }) : '')
  return { version, note }
}

function sameAccountNote(gamertag) {
  return `この bot は「${gamertag}」でログインしていて、入りたいワールドの持ち主と同じアカウントです。Minecraft は同じアカウントで2か所から入れないので、自分のワールドには入れません。bot 用に別の Microsoft アカウントを作り、管理画面の「ログアウト」を押して、そのアカウントでログインし直してください`
}

// アプリの「🔍 探す」: この bot のアカウントから見えるフレンドのワールドの一覧(入れないものは理由つき)
async function listFriendWorlds(username) {
  const { xboxFor } = require('./xbox-friends')
  const xbox = xboxFor(username)
  const me = await xbox.getProfile('me')
  const sessions = await xbox.getActivityHandles(me.xuid)
  const worlds = []
  for (const s of sessions) {
    const c = s.customProperties || {}
    const d = describeWorld(s)
    const full = c.MaxMemberCount > 0 && c.MemberCount >= c.MaxMemberCount
    const why = (await whyNotJoinable(s, username).catch(() => null)) || (full ? '満員' : null)
    worlds.push({ ...d, pick: c.hostName || d.world, key: keyOf(s), why })
  }
  return { gamertag: me.gamertag, worlds }
}

const open1 = s => failedWorlds.get(s.sessionRef?.name) ? `前に入れなかった方。もう片方も入れなかったので、もう一度` : `入れなければ、次はもう片方を試す`
async function pickFriendWorld(sessions, want, username) {
  const { picked, full, blocked, names } = await chooseFriendWorld(sessions, want, username)
  console.log(`🌍 フレンドのワールド(${sessions.length}個):`)
  for (const s of sessions) {
    const d = describeWorld(s, names)
    console.log(`   - ${d.world}(ホスト ${d.host}、${d.version}、${d.players}人)${blocked.has(s) ? ` ✖ ${blocked.get(s)}` : ''}`)
  }
  if (picked) {
    chosenWorld = picked
    rememberPmsgIds(picked)
    const twins = sessions.filter(s => keyOf(s) === keyOf(picked)).length
    console.log(`🌍 ${describeWorld(picked, names).host} さんのワールドに入ります${twins > 1 ? `(同じワールドが${twins}個見える。${open1(picked)})` : ''}`)
  } else {
    console.log(full ? `🌍 「${want}」のワールドは満員です` : `🌍 「${want}」に合うワールドがありません`)
  }
  return picked
}

// LAN に出ているワールドを NetherNet で探す(ワールドの ID と、お知らせ)。見つからなければ null
// (bedrock-protocol の ping は ARM で動かない raknet-native を読み込むので、NetherNet の部品を直接使う)
// LAN のワールドを探す。255.255.255.255 なら、それに加えて、つながっている通り道ごとのブロードキャスト
// (192.168.0.255 など)にも同時に聞き、いちばん先に返事があったものを使う(見つけた宛先は ad.via)。
// (Windows で、VPN・仮想マシン用の通り道があると 255.255.255.255 が Wi-Fi に出ていかず、同じ Wi-Fi のワールドが見つからなかった)
function broadcastAddresses() {
  const out = new Set(['255.255.255.255'])
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue
      const ip = a.address.split('.').map(Number)
      const mask = a.netmask.split('.').map(Number)
      out.add(ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.'))
    }
  }
  return [...out]
}

async function discoverNethernet(host = '255.255.255.255', timeout = 5000) {
  const { NethernetClient } = require('bedrock-protocol/src/nethernet')
  const hosts = host === '255.255.255.255' ? broadcastAddresses() : [host]
  const clients = hosts.map(h => ({ h, con: new NethernetClient({ host: h }) }))
  try {
    return await new Promise(resolve => {
      let left = clients.length
      for (const { h, con } of clients) {
        con.ping(timeout).then(ad => resolve(ad ? { ...ad, via: h } : null), () => { if (--left === 0) resolve(null) })
      }
      setTimeout(() => resolve(null), timeout + 500)
    })
  } finally {
    for (const { con } of clients) try { con.close() } catch (_) {}
  }
}

module.exports = { deviceIdentity, createClient, packetFixes, discoverNethernet, findFriendWorld, friendJoinFailed, probeNetherHttp, netherHttpCached, chooseFriendWorld, pickFriendWorld, listFriendWorlds }
