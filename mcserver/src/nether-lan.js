'use strict'
// LAN(「フレンド」タブ)の見つけ合い: 7551 番を同じ端末の Minecraft が使っていて開けないときの代わり
//   ふつうは、さがす側が 7551 番に「だれかいる?」を流し、サーバーが答える
//   開けないときは、空いている番号を使い、こちらから「ここにサーバーがあります」を毎秒、LAN 全体の 7551 番に流す
//   (Minecraft は 7551 番で待っているので、たずねられなくても受け取って一覧に出す。申し込みは、流した番号に届く)
const dgram = require('dgram')
const os = require('os')

function broadcastAddresses() {
  const out = new Set(['255.255.255.255'])
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue
      if (a.internal || !a.netmask) continue
      const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number)
      out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'))
    }
  }
  return [...out]
}

let patched = false
function patchNethernet() {
  if (patched) return
  patched = true
  const { Server } = require('nethernet')
  const { createPacketData, prepareSecurePacket } = require('nethernet/src/util')
  const { PACKET_TYPE } = require('nethernet/src/transforms/serializer')
  const { SignalStructure, SignalType } = require('nethernet/src/signalling')
  // 古い版の Minecraft にも一覧に出す: options.extraAds = [{ networkId, ad(buffer) }]
  //   同じサーバーが、別の番号(networkId)で「この版のサーバーです」の知らせも出す。その番号あての申し込みも受ける
  //   (つながったあとは、人ごとにその版の形で話す: protocol-ext.js)
  const origRequest = Server.prototype.handleRequest
  Server.prototype.handleRequest = function (rinfo) {
    origRequest.call(this, rinfo)
    for (const x of this.options?.extraAds || []) {
      if (!this.advertisement) break
      const data = createPacketData('discovery_response', PACKET_TYPE.DISCOVERY_RESPONSE, x.networkId, { data: x.ad(this.advertisement).toString('hex') })
      this.socket.send(prepareSecurePacket(this.serializer, data), rinfo.port, rinfo.address)
    }
  }
  const origMessage = Server.prototype.handleMessage
  Server.prototype.handleMessage = function (packet, rinfo) {
    const to = BigInt(packet.params.recipient_id).toString()
    const x = (this.options?.extraAds || []).find(e => BigInt(e.networkId).toString() === to)
    if (!x) return origMessage.call(this, packet, rinfo)
    const data = packet.params.data
    if (data === 'Ping' || data === '') return
    const respond = signal => {
      const pd = createPacketData('discovery_message', PACKET_TYPE.DISCOVERY_MESSAGE, x.networkId, { recipient_id: BigInt(signal.networkId), data: signal.toString() })
      this.socket.send(prepareSecurePacket(this.serializer, pd), rinfo.port, rinfo.address)
    }
    const signal = SignalStructure.fromString(data)
    signal.networkId = packet.params.sender_id
    if (signal.type === SignalType.ConnectRequest) this.handleOffer(signal, respond)
    else if (signal.type === SignalType.CandidateAdd) this.handleCandidate(signal, respond)
    else if (signal.type === SignalType.ConnectError) this.connections.get(signal.connectionId)?.close('connecterror:' + signal.data)
  }
  const origListen = Server.prototype.listen
  const origClose = Server.prototype.close
  Server.prototype.listen = async function () {
    if (!this.options || !this.options.beacon) return origListen.call(this)
    if (this._closed) throw new Error('Server is closed; create a new Server')
    this.socket = dgram.createSocket('udp4')
    this.socket.on('message', (buffer, rinfo) => this.processPacket(buffer, rinfo))
    this.socket.on('error', () => {})
    await new Promise((resolve, reject) => {
      this.socket.once('error', reject)
      this.socket.bind(0, '0.0.0.0', () => { this.socket.removeListener('error', reject); resolve() })
    })
    this.socket.setBroadcast(true)
    this.beaconPort = this.socket.address().port
    const beat = () => {
      if (this._closed || !this.advertisement) return
      for (const address of broadcastAddresses()) {
        try { this.handleRequest({ port: 7551, address }) } catch (_) {}
      }
    }
    this._beacon = setInterval(beat, 1000)
    beat()
  }
  Server.prototype.close = function (...a) {
    if (this._beacon) { clearInterval(this._beacon); this._beacon = null }
    return origClose.apply(this, a)
  }
}

module.exports = { patchNethernet, broadcastAddresses }
