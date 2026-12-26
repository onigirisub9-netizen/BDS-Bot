// ============================================================
// RakNet 互換パッチ
//
// スマホ(ARM)では raknet-native がビルドできないので、
// 純JS版の jsp-raknet を使う。ただし jsp-raknet は古く、
// PowerNukkitX と以下の点で合わないため実行時に補正する。
//
//  1. RakNet プロトコル 10 で接続しようとする → 11 に変更
//  2. OpenConnectionReply1 の security cookie(4byte) を読めない
//  3. OpenConnectionRequest2 に cookie を入れて返せない
//  4. 受信の窓が256個しかなく、届かなかった1個を待つ間に、その256個先より後に
//     来たパケットを黙って捨てる(相手には受け取ったと返事をしているので、二度と来ない)。
//     一度に大量に届くとき(入った直後の地形など)に1個でも落ちると、暗号の順番がずれて
//     "Checksum mismatch" で切断される → 窓より先のパケットが来たら、窓を広げて取っておく
//     ただし広げるのは4096個先まで(メモリを使いすぎない)。それを超えるか、落ちた1個を
//     20秒待っても届かなければ、もう直らないので、自分から切断して入り直す
//     (データグラムの番号の抜けは、送り直しが別の番号で来るので待たずに飛ばす)
//  5. 送ったパケットに「届いた(ACK)」が来なければ、送り直す(jsp-raknet は NACK のときだけ1回送り直していた)
// ============================================================

const Module = require('module')
const path = require('path')
const fs = require('fs')

// 本物の RakNet(raknet-native、C++)が使えるか。使えれば bedrock-client.js はそちらでつなぐ
//  - Android(アプリ・Termux の node): native/prebuilds/android-arm64/node-raknet.node(native/build-raknet-android.sh で作る)
//  - Windows・macOS・Linux(x64): raknet-native に入っている部品
//  - それ以外(ARM の Linux = proot の Ubuntu など)・RAKNET=js: jsp-raknet
let nativeRaknetError = null
function findNativeRaknet() {
  if (process.env.RAKNET === 'js') return null
  const own = process.env.RAKNET_NATIVE_PATH || (process.platform === 'android' && process.arch === 'arm64' ? path.join(__dirname, '../../native/prebuilds/android-arm64/node-raknet.node') : null)
  try {
    if (own) {
      if (!fs.existsSync(own)) return null
      // 名前が .node で終わらない(アプリでは lib の下の libnoderaknet.so)と、require は JavaScript として読もうとして失敗する。
      // 自分で読み込んで、raknet-native の binding.js の代わりに置く
      const loaded = { exports: {} }
      process.dlopen(loaded, own)
      const bindingFile = require.resolve('raknet-native/binding.js')
      const m = new Module(bindingFile, module)
      m.filename = bindingFile
      m.loaded = true
      m.exports = loaded.exports
      require.cache[bindingFile] = m
    }
    const native = require('raknet-native')
    return native && native.Client ? native : null
  } catch (e) {
    // (Windows で多いのは、Visual C++ のランタイム(MSVCP140.dll・VCRUNTIME140.dll)が入っていない PC)
    nativeRaknetError = String(e?.message || e).split('\n')[0].slice(0, 200)
    return null
  }
}
const nativeRaknet = findNativeRaknet()

// 暗号の準備の塩(salt)の長さの上限をゆるめる。bedrock-protocol は 64 バイトまでにしているが、
{
  try {
    const file = require.resolve('bedrock-protocol/src/handshake/keyExchange.js')
    if (!require.cache[file]) {
      const src = fs.readFileSync(file, 'utf8').replace('salt.length > 64)', 'salt.length > 4096)')
      const m = new Module(file, module)
      m.filename = file
      m.paths = Module._nodeModulePaths(path.dirname(file))
      m._compile(src, file)
      m.loaded = true
      require.cache[file] = m
    }
  } catch (_) {}
}

// 暗号を使い始めた後の送り・受け取り(encryption.js)も、圧縮の方式どおりにする
{
  try {
    const file = require.resolve('bedrock-protocol/src/transforms/encryption.js')
    if (!require.cache[file]) {
      const snappyPath = JSON.stringify(path.join(__dirname, 'snappy.js'))
      let src = fs.readFileSync(file, 'utf8')
      src = src.replace(
        `const compressed = Zlib.deflateRawSync(chunk, { level: client.compressionLevel })
    const buffer = client.features.compressorInHeader
      ? Buffer.concat([Buffer.from([0]), compressed])
      : compressed`,
        `const algo = client.compressionAlgorithm
    const header = algo === 'snappy' ? 1 : algo === 'none' ? 255 : 0
    const compressed = header === 1 ? require(${snappyPath}).compress(chunk) : header === 255 ? chunk : Zlib.deflateRawSync(chunk, { level: client.compressionLevel })
    const buffer = client.features.compressorInHeader
      ? Buffer.concat([Buffer.from([header]), compressed])
      : compressed`)
      src = src.replace(`        case 255:
          buffer = packet.slice(1)
          break`, `        case 255:
          buffer = packet.slice(1)
          break
        case 1:
          buffer = require(${snappyPath}).decompress(packet.slice(1))
          break`)
      const m = new Module(file, module)
      m.filename = file
      m.paths = Module._nodeModulePaths(path.dirname(file))
      m._compile(src, file)
      m.loaded = true
      require.cache[file] = m
    }
  } catch (_) {}
}

{
  try {
    const { Framer } = require('bedrock-protocol/src/transforms/framer.js')
    const snappy = require('./snappy')
    const compress = Framer.prototype.compress
    Framer.prototype.compress = function (buffer) {
      return this.compressor === 'snappy' ? snappy.compress(buffer) : compress.call(this, buffer)
    }
    // (送るときの「圧縮の方式」の1バイトを、方式どおりにする。ライブラリはいつも deflate(0)と書いていた)
    const { Client: BedrockClient } = require('bedrock-protocol/src/client.js')
    const update = BedrockClient.prototype.updateCompressorSettings
    BedrockClient.prototype.updateCompressorSettings = function (packet) {
      update.call(this, packet)
      this.compressionHeader = { deflate: 0, snappy: 1, none: 255 }[this.compressionAlgorithm] ?? 0
    }
    const decompress = Framer.decompress
    Framer.decompress = function (algorithm, buffer) {
      return algorithm === 1 || algorithm === 'snappy' ? snappy.decompress(buffer) : decompress.call(Framer, algorithm, buffer)
    }
  } catch (_) {}
}

// 使えなければ、raknet-native は空のモジュールに差し替える
// (bedrock-protocol の createClient が起動時に require するため)
// 1つの壊れた/読めないパケット(圧縮の方式ちがい・古い版の形・壊れたデータ)で、
// サーバー全体(= みんなの接続)が落ちないようにする。そのつながりだけ切って、ほかの人は続ける。
try {
  const { Connection } = require('bedrock-protocol/src/connection')
  const handle = Connection.prototype.handle
  Connection.prototype.handle = function (buffer) {
    try { return handle.call(this, buffer) } catch (e) {
      try { if (this.listenerCount && this.listenerCount('error')) this.emit('error', e) } catch (_) {}
      try { (this.close || this.disconnect || this.disconnectSelf)?.call(this, 'bad packet') } catch (_) {}
    }
  }
} catch (_) {}

const originalLoad = Module._load
Module._load = function (request, ...args) {
  if (request === 'raknet-native' && !nativeRaknet) return {}
  return originalLoad.call(this, request, ...args)
}

const OCR1 = require('jsp-raknet/js/protocol/OpenConnectionRequest1').default
const OCReply1 = require('jsp-raknet/js/protocol/OpenConnectionReply1').default
const OCR2 = require('jsp-raknet/js/protocol/OpenConnectionRequest2').default

// RakNet のプロトコル番号。1.19.30 より前の BDS は 10、それ以降(PowerNukkitX も含む)は 11。
// つなぐ版が決まるたび(createClient の前)に setProtocolForVersion で合わせる。決まらなければ 11(今までどおり)
let RAKNET_PROTOCOL = 11
function setProtocolForVersion(version) {
  const { Versions } = require('bedrock-protocol/src/options')
  const protocolVersion = Versions[version]
  RAKNET_PROTOCOL = (protocolVersion !== undefined && protocolVersion < Versions['1.19.30']) ? 10 : 11
}
// 通信の大きさの上限。スマホの回線は大きな通信を途中で落とすことがあるので、少し小さめに頼む(RAKNET_MTU で変えられる)
const MAX_MTU = Number(process.env.RAKNET_MTU || 1200)

// Reply1 で受け取った cookie を Request2 に渡すための置き場所
let pendingCookie = null
// サーバーから最後に届いたパケットの IP(Request2 にサーバーのアドレスを IP で書くため)
let lastRemoteIp = null

const originalOcr1Encode = OCR1.prototype.encode
OCR1.prototype.encode = function () {
  this.protocol = RAKNET_PROTOCOL
  if (this.mtuSize > MAX_MTU) this.mtuSize = MAX_MTU
  return originalOcr1Encode.call(this)
}

OCReply1.prototype.decode = function () {
  this.readByte() // packet id
  this.readMagic()
  this.serverGUID = this.readLong()
  const secure = this.readByte()
  pendingCookie = secure ? this.readInt() : null
  this.mtuSize = this.readShort()
}

OCR2.prototype.encode = function () {
  this.writeByte(this.id)
  this.writeMagic()
  if (pendingCookie !== null) {
    this.writeInt(pendingCookie)
    this.writeByte(0) // client はセキュリティ非対応
  }
  // 返事をくれたサーバーの IP で書く
  const address = this.serverAddress
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/
  this.writeAddress(!ipv4.test(address.address) && lastRemoteIp ? { ...address, address: lastRemoteIp, version: 4 } : address)
  this.writeShort(this.mtuSize)
  this.writeLong(this.clientGUID)
}

// 6. Request2 の通信の大きさ(MTU)は、Reply1 でサーバーが言った値に合わせる(jsp-raknet は 1400 で頭打ちにしていた)。
//    Request2 は返事(Reply2)が来るまで 0.5 秒ごとに送り直す(jsp-raknet は1回だけ送っていた)。
{
  const { Client } = require('jsp-raknet/js/Client')
  const OCReply1Class = require('jsp-raknet/js/protocol/OpenConnectionReply1').default
  const originalReply1 = Client.prototype.handleOpenConnectionReply1
  Client.prototype.handleOpenConnectionReply1 = async function (buffer) {
    if (this.state === 1 && this.request2) return null // (同じ Reply1 が2回来た)
    const decoded = new OCReply1Class()
    decoded.buffer = buffer
    decoded.decode()
    const packet = new OCR2()
    packet.mtuSize = Math.max(576, Math.min(decoded.mtuSize, MAX_MTU))
    packet.clientGUID = this.id
    packet.serverAddress = this.address
    packet.encode()
    this.state = 1
    this.mtuSize = packet.mtuSize
    this.request2 = packet.buffer
    let tries = 0
    clearInterval(this.request2Timer)
    this.request2Timer = setInterval(() => {
      if (this.connection || ++tries > 10 || !this.running) return clearInterval(this.request2Timer)
      this.sendBuffer(this.request2)
    }, 500)
    return packet.buffer
  }
  void originalReply1
  const originalReply2 = Client.prototype.handleOpenConnectionReply2
  Client.prototype.handleOpenConnectionReply2 = function (buffer) {
    clearInterval(this.request2Timer)
    if (this.connection) return // (送り直した分の Reply2)
    return originalReply2.call(this, buffer)
  }
}

// 7. 接続の要求(ConnectionRequest)と、受け入れへの返事(NewIncomingConnection)を「必ず届く」送り方(Reliable)で送る。
//    jsp-raknet は「届かなくてもよい」送り方で、1つ落ちるとサーバーが「接続できなかった」(0x11)を返していた
{
  const { Connection } = require('jsp-raknet/js/Connection')
  const ConnectionRequest = require('jsp-raknet/js/protocol/ConnectionRequest').default
  const ConnectionRequestAccepted = require('jsp-raknet/js/protocol/ConnectionRequestAccepted').default
  const NewIncomingConnection = require('jsp-raknet/js/protocol/NewIncomingConnection').default
  const EncapsulatedPacket = require('jsp-raknet/js/protocol/EncapsulatedPacket').default
  const RELIABLE = 2
  const IMMEDIATE = 1
  const sendReliable = (connection, buffer) => {
    const pk = new EncapsulatedPacket()
    pk.reliability = RELIABLE
    pk.buffer = buffer
    connection.addEncapsulatedToQueue(pk, IMMEDIATE)
  }
  Connection.prototype.sendConnectionRequest = function (clientGUID) {
    const packet = new ConnectionRequest()
    packet.clientGUID = clientGUID
    packet.requestTimestamp = BigInt(Date.now())
    packet.encode()
    sendReliable(this, packet.buffer)
  }
  Connection.prototype.handleConnectionRequestAccepted = async function (buffer) {
    if (this.listener.server) return
    if (this.acceptedOnce) return // (同じ受け入れが2回来た)
    this.acceptedOnce = true
    const accepted = new ConnectionRequestAccepted()
    accepted.buffer = buffer
    accepted.decode()
    const pk = new NewIncomingConnection()
    // 住所の欄が壊れ、サーバーが読めずに、そのあとのデータを受け取らなかった)
    const InetAddress = require('jsp-raknet/js/utils/InetAddress').default
    const ip = /^\d+\.\d+\.\d+\.\d+$/.test(this.listener.address.address) ? this.listener.address.address : (lastRemoteIp || '0.0.0.0')
    const server = new InetAddress(ip, this.listener.address.port, 4)
    pk.address = server
    pk.systemAddresses = []
    for (let i = 0; i < 20; i++) pk.systemAddresses.push(i === 0 ? server : new InetAddress('0.0.0.0', 0, 4))
    pk.requestTimestamp = accepted.requestTimestamp
    pk.acceptedTimestamp = accepted.acceptedTimestamp
    pk.encode()
    sendReliable(this, pk.buffer)
  }
}

// 4. 受信の窓より先のパケットを捨てない(上限つき)
const MAX_AHEAD = 4096 // 落ちた1個を待つ間に取っておく数の上限
const MAX_WAIT = 20000 // 落ちた1個を待つ時間の上限
const { SlidingOrderedWindow, SlidingReceiveWindow } = require('jsp-raknet/js/SlidingWindow')
for (const Window of [SlidingOrderedWindow, SlidingReceiveWindow]) {
  const originalSet = Window.prototype.set
  Window.prototype.set = function (entryIndex, data) {
    if (entryIndex > this.windowStart + MAX_AHEAD) {
      this.overflow = true // 取っておききれない(この接続はもう直らない)
      return
    }
    if (entryIndex > this.windowEnd) this.windowEnd = entryIndex
    return originalSet.call(this, entryIndex, data)
  }
  const originalRead = Window.prototype.read
  Window.prototype.read = function (...args) {
    const result = originalRead.apply(this, args)
    // まだ届いていない番号がある間は、いつから待っているかを覚える
    if (this.newest >= this.windowStart) this.waitingSince = this.waitingSince || Date.now()
    else this.waitingSince = 0
    return result
  }
  // 待ちすぎ・取っておききれない
  Window.prototype.broken = function (now = Date.now()) {
    return !!this.overflow || (!!this.waitingSince && now - this.waitingSince > MAX_WAIT)
  }
}

// データグラムの番号(sequenceNumber)の抜けは、待っても来ない。
// 抜けたデータグラムの中身は、サーバーが「新しい番号」のデータグラムに入れて送り直すので、
// 古い番号はずっと抜けたままになり、窓が進まず、20秒後に「落ちたパケットが届かない」で切れていた
// (インターネット越しで1つでも落ちると必ず起きる)。中身が確実に届くかは、もう1段下の
// 番号(messageIndex、reliableReceiveWindow)で見ているので、こちらは3秒で抜けを飛ばす
const SKIP_GAP = 3000
const receiveRead = SlidingReceiveWindow.prototype.read
SlidingReceiveWindow.prototype.read = function (...args) {
  const result = receiveRead.apply(this, args)
  if (this.waitingSince && (Date.now() - this.waitingSince > SKIP_GAP || this.newest - this.windowStart > MAX_AHEAD / 2)) {
    for (let i = this.windowStart; i <= this.newest; i++) if (this.get(i) == null) this.set(i, true)
    receiveRead.apply(this, args) // 埋めた分だけ窓を進める
    this.waitingSince = 0
  }
  return result
}
SlidingReceiveWindow.prototype.broken = () => false
// 飛ばした後に、遅れてそのデータグラムが届くことがある。受け取ったという返事(ACK)はもう返しているので、
// 中身を捨てると、サーバーは送り直さず、その中のパケットが永遠に欠ける(20秒後に「落ちたパケット」で切れていた)。
// 中身はそのまま読む(同じパケットが2回来ても、順番つき・確実に届けるものは下の番号で1回にまとめられる)
const receiveSet = SlidingReceiveWindow.prototype.set
SlidingReceiveWindow.prototype.set = function (entryIndex, data) {
  if (entryIndex < this.windowStart && data && data !== true) {
    ;(this.late ||= []).push(data)
    return
  }
  return receiveSet.call(this, entryIndex, data)
}
const receiveReadWithSkip = SlidingReceiveWindow.prototype.read
SlidingReceiveWindow.prototype.read = function (...args) {
  const result = receiveReadWithSkip.apply(this, args)
  if (this.late?.length) {
    result[1].unshift(...this.late)
    this.late = []
  }
  return result
}

const { Connection } = require('jsp-raknet/js/Connection')
const originalHandleDatagram = Connection.prototype.handleDatagram
Connection.prototype.handleDatagram = function (buffer) {
  const result = originalHandleDatagram.call(this, buffer)
  if (this.state !== 2 && (this.receiveWindow.broken() || this.reliableReceiveWindow.broken())) {
    const w = this.reliableReceiveWindow
    console.log(`⚠️ 通信で落ちたパケットが届かないので、切断して入り直す(${w.overflow ? '取っておききれない' : `${Math.round((Date.now() - w.waitingSince) / 1000)}秒待った`}、${w.windowStart}番を待っている、届いた一番先 ${w.newest})`)
    this.disconnect('lost packets')
  }
  return result
}

// 5. 送ったパケットの送り直し。jsp-raknet は、相手から「届いていない(NACK)」と言われたときに1回送り直すだけで、
//    「届いた(ACK)」が来ないまま放っておく(コードにも TODO と書いてある)。インターネット越しで、送ったデータグラムと
//    相手の NACK の両方が落ちると、ボットの入力が永遠に届かず、サーバー側で順番が止まっていた。
//    ACK が RESEND_MS 来なければ同じデータグラムを送り直す(RESEND_LIMIT 回まで)。NACK で送り直した分も残しておく
const RESEND_MS = 1000
const RESEND_LIMIT = 15
const originalSendPacket = Connection.prototype.sendPacket
Connection.prototype.sendPacket = function (packet) {
  if (packet && packet.sequenceNumber !== undefined && packet.sentAt === undefined) packet.sentAt = Date.now()
  return originalSendPacket.call(this, packet)
}
// 送り直すときは、中身を新しい番号(sequenceNumber)のデータグラムに入れ直す(本物の RakNet と同じ)。
// サーバーも届いていないと言い続けて、入るのに何十秒もかかったり時間切れになったりしていた
const { DataPacket } = require('jsp-raknet/js/protocol/DataPacket')
Connection.prototype.resendDatagram = function (seq, old, now = Date.now()) {
  this.recoveryList.delete(seq)
  const pk = new DataPacket()
  pk.packets = old.packets
  pk.sequenceNumber = this.sendSequenceNumber++
  pk.encode()
  pk.resends = (old.resends || 0) + 1
  pk.sentAt = now
  this.listener.sendBuffer(pk.buffer, this.address)
  this.recoveryList.set(pk.sequenceNumber, pk)
}
Connection.prototype.handleNACK = function (buffer) {
  const NACK = require('jsp-raknet/js/protocol/NACK').default
  const packet = new NACK()
  packet.buffer = buffer
  packet.decode()
  for (const seq of packet.packets) {
    const pk = this.recoveryList.get(seq)
    if (pk) this.resendDatagram(seq, pk)
  }
}
Connection.prototype.resendUnacked = function (now = Date.now()) {
  for (const [seq, pk] of this.recoveryList) {
    // 送り直すたびに間を空ける(1秒・2秒・4秒・…8秒まで)。全部を毎秒送り直すと、上りの回線が詰まって、もっと落ちていた
    if (now - (pk.sentAt || now) < RESEND_MS * 2 ** Math.min(pk.resends || 0, 3)) continue
    if ((pk.resends || 0) >= RESEND_LIMIT) {
      this.recoveryList.delete(seq) // もうあきらめる(相手が切れている)
      continue
    }
    this.resendDatagram(seq, pk, now)
  }
}
// 8. 受け取りの印(ACK)に、最近(1.5秒以内)受け取ったデータグラムの番号もまとめて毎回入れる。
//    上り(こちら → サーバー)で ACK が落ちると、サーバーは届かなかったと思って1秒待ってから送り直すので、
//    大きなパケット(start_game は 60〜70個に分かれる)が1秒に1個しか届かず、そろう前に時間切れになっていた
const ACK_REPEAT_MS = 1500
const originalDatagram = Connection.prototype.handleDatagram
Connection.prototype.handleDatagram = function (buffer) {
  const seq = buffer.readUIntLE(1, 3)
  ;(this.recentSeqs ||= new Map()).set(seq, Date.now())
  return originalDatagram.call(this, buffer)
}
const originalUpdate = Connection.prototype.update
Connection.prototype.update = function (timestamp) {
  if (this.ackQueue?.length && this.recentSeqs) {
    const now = Date.now()
    const have = new Set(this.ackQueue)
    for (const [seq, at] of this.recentSeqs) {
      if (now - at > ACK_REPEAT_MS) { this.recentSeqs.delete(seq); continue }
      if (!have.has(seq) && have.size < 256) { this.ackQueue.push(seq); have.add(seq) }
    }
  }
  const result = originalUpdate.call(this, timestamp)
  if (this.state !== 2) this.resendUnacked()
  return result
}

// 順番つきのパケット(ReliableOrdered)を、送られた順番(orderIndex)どおりに渡す。
// jsp-raknet は届いた番号(messageIndex)の順に渡すだけで、分割されたパケットを組み立てている間に、
// その後のパケットを先に渡してしまう。暗号化は1つでも順番がずれると読めなくなり、
// インターネット越し(パケットが遅れる・抜ける)で "Checksum mismatch" で切れていた
const ORDERED = new Set([3, 7]) // ReliableOrdered, ReliableOrderedWithAckReceipt
const EncapsulatedPacket = require('jsp-raknet/js/protocol/EncapsulatedPacket').default
Connection.prototype.handleSplit = function (packet) {
  if (!this.splitPackets.has(packet.splitID)) this.splitPackets.set(packet.splitID, new Map())
  const parts = this.splitPackets.get(packet.splitID)
  parts.set(packet.splitIndex, packet)
  if (parts.size !== packet.splitCount) return
  const whole = new EncapsulatedPacket()
  whole.buffer = Buffer.concat([...Array(packet.splitCount).keys()].map(i => parts.get(i).buffer))
  // 組み立てた物にも、元の種類と順番の番号を引き継ぐ(元のままだと順番なしの扱いになっていた)
  whole.reliability = packet.reliability
  whole.orderIndex = packet.orderIndex
  whole.orderChannel = packet.orderChannel
  this.splitPackets.delete(packet.splitID)
  this.handlePacket(whole)
}
const originalHandlePacket = Connection.prototype.handlePacket
Connection.prototype.handlePacket = function (packet) {
  if (packet.split || !ORDERED.has(packet.reliability)) return originalHandlePacket.call(this, packet)
  const queues = this.orderQueues || (this.orderQueues = [])
  const q = queues[packet.orderChannel || 0] || (queues[packet.orderChannel || 0] = { next: 0, pending: new Map() })
  if (packet.orderIndex < q.next) return // もう渡した(重複)
  if (packet.orderIndex > q.next) {
    // 前の番号を待つ(取っておく数には上限)
    if (q.pending.size < MAX_AHEAD) q.pending.set(packet.orderIndex, packet)
    return
  }
  originalHandlePacket.call(this, packet)
  q.next++
  while (q.pending.has(q.next)) {
    const next = q.pending.get(q.next)
    q.pending.delete(q.next)
    originalHandlePacket.call(this, next)
    q.next++
  }
}

// サーバーの起動中・停止中は、途中で切れた接続前のパケット(ping の返事など)が届くことがある。
// そのまま読むと例外がプロセスまで抜けてボットごと落ちるので、読めないパケットは捨てる
const { Client: RaknetClient } = require('jsp-raknet/js/Client')
// 通信の ID(client GUID)を、bot の名前から決まる同じ値にする(本物のクライアントは同じ ID を使い続ける。
// 接続のたびに変わると、ロビーから本サーバーへ移るときに別人扱いされることがある)
const originalConnect = RaknetClient.prototype.connect
RaknetClient.prototype.connect = function (...args) {
  // 通信の口(UDP)のエラー(名前が引けない EAI_AGAIN など)を受け止める。受け止める所がないと bot ごと落ちていた
  if (this.socket && !this.socket.listenerCount('error')) {
    this.socket.on('error', err => {
      console.log(`⚠️ 通信の口のエラー: ${err.code || err.message}`)
      try { this.emit('error', err) } catch (_) {}
    })
  }
  if (process.env.BOT_NAME) {
    this.id = require('crypto').createHash('sha1').update('raknet:' + process.env.BOT_NAME).digest().readBigInt64BE(0)
  }
  return originalConnect.apply(this, args)
}
const originalHandle = RaknetClient.prototype.handle
RaknetClient.prototype.handle = function (buffer, rinfo) {
  if (rinfo?.address && /^\d+\.\d+\.\d+\.\d+$/.test(rinfo.address)) lastRemoteIp = rinfo.address
  try {
    return originalHandle.call(this, buffer, rinfo)
  } catch (err) {
    console.log(`⚠️ 読めないパケットを捨てた(0x${buffer[0]?.toString(16)}): ${err.message}`)
  }
}

module.exports = { MAX_AHEAD, MAX_WAIT, RESEND_MS, RESEND_LIMIT, nativeRaknet: !!nativeRaknet, nativeRaknetError, setProtocolForVersion }
