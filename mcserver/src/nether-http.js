'use strict'
// NetherNet の HTTP の受け口(統合版 26.60 からの本物のつなぎ方)
//   本物の Minecraft は「サーバー」タブのサーバーに、RakNet ではなく次の形でつなぐ:
//   1. GET  https://<host>:<port>/v1/join            → 200 と JSON(名前・protocol・version・人数)なら NetherNet で入る
//   2. POST https://<host>:<port>/v1/join/<networkId> 本文 = WebRTC の offer(SDP) → 200 の本文に answer(SDP)
//   3. WebRTC のデータチャンネルで、ゲームのパケットを送り合う(LAN の NetherNet と同じ)
//   ポートは統合版のポートと同じ番号の TCP。Minecraft は先に HTTPS を試し、断られたら平文の HTTP でつなぐ。
//   家の BDS(1.26.66)は HTTPS を断って HTTP で答えるので、同じにする(届いた最初のバイトで TLS かを見分ける)
const net = require('net')
const http = require('http')
const crypto = require('crypto')

const MAX_BODY = 64 * 1024

// サーバーの「本人の証明」(a=identity)。BDS 1.26.66 と同じく、自分で作った P-384 の鍵で署名する(idp の domain は "self")
//   token: ヘッダー {alg: ES384, x5u: 公開鍵(SPKI DER の base64)}、中身 {cpk: 公開鍵(JWK), exp, iat} を自分の鍵で署名した JWT
//   fingerprints: 答えの DTLS の指紋 {"fingerprint":[{algorithm,digest}]} への、本文を外に出した ES384 の署名
//   (Minecraft はこれが無い答えを受け付けず、「このサーバーに招待されていません(Door)」になる)
// (鍵はデータのフォルダに保存して使い回す。変わると Minecraft が毎回「このサーバーを信用しますか?」と聞く)
let serverKey = null
let keyDir = null
function loadServerKey() {
  const fs = require('fs')
  const path = require('path')
  const file = keyDir && path.join(keyDir, 'nethernet-identity.pem')
  try {
    if (file && fs.existsSync(file)) {
      const privateKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'))
      return { privateKey, publicKey: crypto.createPublicKey(privateKey) }
    }
  } catch (_) {}
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
  try { if (file) fs.writeFileSync(file, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 }) } catch (_) {}
  return pair
}
function serverIdentity() {
  if (!serverKey) serverKey = loadServerKey()
  const { publicKey, privateKey } = serverKey
  const b64url = s => Buffer.from(s).toString('base64url')
  const jwk = publicKey.export({ format: 'jwk' })
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'ES384', x5u: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }) + '\n')
  const payload = b64url(JSON.stringify({ cpk: { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }, exp: now + 60, iat: now }) + '\n')
  const sig = crypto.sign('SHA384', Buffer.from(header + '.' + payload), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return { privateKey, token: header + '.' + payload + '.' + b64url(sig), domain: 'self' }
}

// つながりを「できた」と認める前に届いたデータを取っておき、認めたあとに渡す
// (bedrock-protocol は、まだ知らない相手からのデータを捨てる。Minecraft(とくに別の端末や iOS)は、データの通り道が
//  開いた瞬間に最初のパケットを送るので、それが捨てられてログインが始まらず、タイムアウトしていた)
function holdEarlyPackets(server) {
  const t = server.transport
  if (!t || t._holdsEarly) return
  t._holdsEarly = true
  const pending = new Map() // address → [buffer]
  const passOn = t.onEncapsulated
  const open = t.onOpenConnection
  t.onEncapsulated = (buf, address) => {
    if (server.clients[address]) return passOn(buf, address)
    let q = pending.get(address)
    if (!q) {
      q = []
      pending.set(address, q)
      setTimeout(() => pending.delete(address), 30000).unref?.()
    }
    if (q.length < 64) q.push(buf)
  }
  t.onOpenConnection = conn => {
    open(conn)
    const q = pending.get(conn.address)
    pending.delete(conn.address)
    if (q && server.clients[conn.address]) for (const b of q) passOn(b, conn.address)
  }
}

// bedrock-protocol のサーバーを、NetherNet で「UDP の 7551 番で見つけ合う」部分なしで作る
function createSignalServer(common) {
  const { Server } = require('bedrock-protocol/src/server')
  const { NethernetServer } = require('bedrock-protocol/src/nethernet')
  class HttpNethernetServer extends NethernetServer {
    async listen() {} // (合図は HTTP で受けるので、UDP は開かない)
  }
  const server = new Server({ port: 0, ...common, transport: 'nethernet', nethernet: { networkId: BigInt('0x' + crypto.randomBytes(8).toString('hex')), acceptTimeoutMs: 30000 } })
  // (つながるまでの待ち時間は 30 秒。初めてのサーバーだと、Minecraft が「信用しますか?」と聞いている間も待つ)
  server.transportServer = HttpNethernetServer
  return server
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const parts = []
    req.on('data', b => {
      size += b.length
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return }
      parts.push(b)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })
}

// SDP から IPv6 のつながりの候補を外す(家の Wi-Fi で、IPv6 の経路が選ばれるとデータが届かない端末があった。iOS など)
// (MCSERVER_NETHER_IPV6=1 で外さない)
function onlyIpv4(sdp) {
  if (process.env.MCSERVER_NETHER_IPV6 === '1') return sdp
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n'
  const lines = sdp.split(/\r?\n/)
  const kept = lines.filter(l => !(l.startsWith('a=candidate:') && (l.split(' ')[4] || '').includes(':')))
  // (候補が1つも残らなければ、そのまま使う)
  return kept.some(l => l.startsWith('a=candidate:')) ? kept.join(eol) : sdp
}

// offer(SDP)から answer(SDP)を作る。ICE の候補は、集まり終わるまで待って answer に入れる
function answerOffer(nn, offerSdp, networkId, onState = () => {}) {
  const { SignalStructure, SignalType } = require('nethernet/src/signalling')
  return new Promise((resolve, reject) => {
    const connectionId = BigInt('0x' + crypto.randomBytes(8).toString('hex'))
    const candidates = []
    let done = false
    const finish = (err, sdp) => { if (done) return; done = true; clearTimeout(timer); err ? reject(err) : resolve(sdp) }
    const timer = setTimeout(() => finish(new Error('answer timeout')), 10000)
    const respond = async signal => {
      if (signal.type === SignalType.CandidateAdd) { candidates.push(String(signal.data)); return }
      if (signal.type === SignalType.ConnectError) return finish(new Error('connect error ' + signal.data))
      if (signal.type !== SignalType.ConnectResponse) return
      const rtc = nn.connections.get(connectionId)?.rtcConnection
      try {
        rtc?.connectionStateChange?.subscribe?.(s => onState('つながり ' + s))
        rtc?.iceConnectionStateChange?.subscribe?.(s => onState('ICE ' + s))
      } catch (_) {}
      for (let i = 0; i < 30 && rtc && rtc.iceGatheringState !== 'complete'; i++) await new Promise(r => setTimeout(r, 100))
      let sdp = rtc?.localDescription?.sdp || String(signal.data)
      const eol = sdp.includes('\r\n') ? '\r\n' : '\n'
      const have = new Set(sdp.split(/\r?\n/).filter(l => l.startsWith('a=candidate:')))
      const extra = candidates.map(c => 'a=' + c.replace(/^a=/, '')).filter(l => !have.has(l))
      if (extra.length || !/a=end-of-candidates/.test(sdp)) {
        sdp = sdp.replace(/(\r?\n)*$/, '') + eol + [...extra, ...(/a=end-of-candidates/.test(sdp) ? [] : ['a=end-of-candidates'])].join(eol) + eol
      }
      sdp = onlyIpv4(sdp)
      try { sdp = require('nethernet/src/identity').attachIdentity(sdp, serverIdentity()) } catch (e) { return finish(e) }
      finish(null, sdp)
    }
    nn.handleOffer(new SignalStructure(SignalType.ConnectRequest, connectionId, offerSdp, networkId), respond).catch(e => finish(e))
  })
}

// 受け口を開く。game: Game(名前・人数・設定を読む)、common: bedrock-protocol のサーバーの共通の設定
async function startNetherHttp(game, common, port, onServer) {
  keyDir = game.dataDir
  serverKey = null
  // (WebRTC の部品を読むのに数秒かかるので、最初の申し込みが来たときに作る。起動を遅くしない)
  let server = null
  let serverP = null
  const getNN = () => {
    if (!serverP) serverP = (async () => { server = createSignalServer(common); await server.listen(); holdEarlyPackets(server); onServer(server); return server.transport.nethernet })()
    return serverP
  }
  setTimeout(() => getNN().catch(() => {}), 3000).unref?.() // (起動のあと、手が空いたら先に作っておく)

  const handler = async (req, res) => {
    const url = (req.url || '').split('?')[0]
    const who = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
    if (process.env.MCSERVER_NETHER_DEBUG === '1' || req.method !== 'GET') game.log('🌐 ' + req.method + ' ' + url + '(' + who + ')')
    try {
      if (req.method === 'GET' && (url === '/v1/join' || url === '/v1/join/')) {
        const c = game.config
        const body = JSON.stringify({
          name: c.motd || c.name,
          protocol: require('bedrock-protocol/src/options').Versions[game.registry?.version],
          version: game.registry?.version,
          level: c.world,
          players: game.players?.size ?? 0,
          maxPlayers: c.maxPlayers,
          gameType: ({ survival: 0, creative: 1, adventure: 2, spectator: 6 })[c.gamemode] ?? 0
        })
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
        return res.end(body)
      }
      const m = req.method === 'POST' && url.match(/^\/v1\/join\/(\d{1,20})$/)
      if (m) {
        const nn = await getNN()
        // (つなぎかけ・入っている人の数に上限。申し込みを大量に送られて重くならないように)
        if (nn.connections.size >= Math.max(16, (game.config.maxPlayers || 10) + 8)) { res.writeHead(503); return res.end() }
        const offer = await readBody(req)
        if (!/^v=0\r?\n/.test(offer.trimStart())) { res.writeHead(400); return res.end() }
        const cands = offer.split(/\r?\n/).filter(l => l.startsWith('a=candidate:'))
        game.log('   申し込み: 候補 ' + cands.length + ' 個(' + [...new Set(cands.map(l => (l.match(/ typ (\w+)/) || [])[1] + ':' + (l.split(' ')[4] || '').replace(/\.local$/, '.local')))].slice(0, 6).join(', ') + ')・本人の証明 ' + (/a=identity:/.test(offer) ? 'あり' : 'なし'))
        const answer = await answerOffer(nn, onlyIpv4(offer), BigInt(m[1]), s => game.log('   WebRTC: ' + s))
        if (process.env.MCSERVER_NETHER_DUMP) require('fs').writeFileSync(process.env.MCSERVER_NETHER_DUMP, '--- offer ---\n' + offer + '\n--- answer ---\n' + answer)
        game.log('   答え: 候補 ' + (answer.match(/a=candidate:/g) || []).length + ' 個(' + [...new Set((answer.match(/a=candidate:[^\r\n]*/g) || []).map(l => l.split(' ')[4]))].slice(0, 6).join(', ') + ')')
        res.writeHead(200, { 'Content-Type': 'application/sdp', 'Content-Length': Buffer.byteLength(answer) })
        return res.end(answer)
      }
      res.writeHead(404); res.end()
    } catch (e) {
      if (!res.headersSent) { res.writeHead(500); res.end() }
      game.log('⚠️ NetherNet(HTTP)の申し込みを受けられませんでした: ' + e.message)
    }
  }
  const plain = http.createServer(handler)
  for (const s of [plain]) { s.headersTimeout = 10000; s.requestTimeout = 15000; s.on('clientError', (e, sock) => sock.destroy()) }
  // 最初の1バイトで、TLS(0x16)か平文の HTTP かを見分ける
  const tcp = net.createServer(sock => {
    sock.on('error', () => {})
    sock.setTimeout(15000, () => sock.destroy())
    sock.once('readable', () => {
      const first = sock.read(1)
      if (!first) return sock.destroy()
      sock.unshift(first)
      sock.setTimeout(0)
      // TLS(0x16)の申し込みには、BDS 1.26.66 と同じく「TLS はしない」(handshake_failure)と返して切る。
      // (自分で作った証明書で HTTPS に答えると、Minecraft は証明書を信じずにそこで止まる(Door のエラー)。
      //  TLS を断ると、Minecraft は平文の HTTP でつなぎ直す。BDS 1.26.66 もこの形)
      if (first[0] === 0x16) { if (process.env.MCSERVER_NETHER_DEBUG === '1') game.log('🌐 HTTPS の申し込みを断りました(HTTP でつなぎ直してもらう)'); sock.end(Buffer.from([0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x28])); return }
      plain.emit('connection', sock)
    })
  })
  tcp.maxConnections = 64
  await new Promise((resolve, reject) => {
    tcp.once('error', reject)
    tcp.listen(port, '0.0.0.0', () => { tcp.removeListener('error', reject); resolve() })
  })
  tcp.on('error', e => game.log('⚠️ NetherNet(HTTP)の受け口のエラー: ' + e.message))
  return { tcp, close() { try { tcp.close() } catch (_) {} try { server?.close() } catch (_) {} } }
}

module.exports = { startNetherHttp, holdEarlyPackets }
