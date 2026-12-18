'use strict'
// minecraft-data・bedrock-protocol がまだ持っていない新しい版の通信の形を、自分で足す
//   今は 統合版 1.26.70(プロトコル 2259)。形は tools/gen-proto-1.26.70.js で作った data/protocol/bedrock_1.26.70/protocol.json
//   ほかのデータ(ブロック・アイテムなど)は、いちばん近い 1.26.60 のものを使う
//   何度呼んでもよい。bedrock-protocol を使う前に呼ぶ
const path = require('path')
const fs = require('fs')

const EXTRA = [
  { version: '1.26.70', protocol: 2259, base: '1.26.60', file: 'bedrock_1.26.70/protocol.json' }
]

function findData(rel) {
  for (const dir of [path.join(__dirname, '..', '..', 'data', 'protocol'), path.join(process.cwd(), 'data', 'protocol')]) {
    const f = path.join(dir, rel)
    if (fs.existsSync(f)) return f
  }
  return null
}

// Java 版: npm の minecraft-data にまだ無い版(26.3)。data/protocol/pc_26.3/ にある物を使い、無い物は近い版(26.1)を使う
//   (PrismarineJS/minecraft-data の作りかけの 26.3 のデータ(suisarbre/minecraft-data 312f3cada1、MIT License)から取った)
const EXTRA_PC = [
  { version: '26.3', protocol: 777, base: '26.1', dir: 'pc_26.3' }
]

function installEntityDelta() {
  const types = require('minecraft-protocol/src/datatypes/minecraft')
  if (types.entityDelta) return
  const { types: { varint: VI } } = { types: { varint: null } }
  const readVarInt = (buf, off) => { let v = 0, s = 0, i = 0; for (;;) { if (off + i >= buf.length) throw new (require('protodef').utils.PartialReadError)(); const b = buf[off + i++]; v |= (b & 0x7f) << s; if (!(b & 0x80)) break; s += 7; if (s > 35) throw new Error('varint too big') } return { value: v, size: i } }
  const writeVarInt = (v, buf, off) => { v >>>= 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; buf[off++] = b } while (v); return off }
  const sizeVarInt = v => { v >>>= 0; let n = 1; while (v >= 0x80) { v >>>= 7; n++ } return n }
  const linear = s => s.length === 1 && !s[0].ticks
  function read(buf, off) {
    let c = off
    const p = readVarInt(buf, c); c += p.size
    const steps = []
    const n = p.value >>> 1
    const one = ticks => { if (c + 6 > buf.length) throw new (require('protodef').utils.PartialReadError)(); steps.push({ dX: buf.readInt16BE(c), dY: buf.readInt16BE(c + 2), dZ: buf.readInt16BE(c + 4), ticks }); c += 6 }
    if (n <= 0) one(0)
    else for (let i = 0; i < n; i++) { const t = readVarInt(buf, c); c += t.size; one(t.value) }
    return { value: { onGround: (p.value & 1) !== 0, steps }, size: c - off }
  }
  function write(v, buf, off) {
    const steps = v.steps || [{ dX: v.dX | 0, dY: v.dY | 0, dZ: v.dZ | 0, ticks: 0 }]
    const lin = linear(steps)
    off = writeVarInt((v.onGround ? 1 : 0) | ((lin ? 0 : steps.length) << 1), buf, off)
    for (const s of steps) { if (!lin) off = writeVarInt(s.ticks | 0, buf, off); buf.writeInt16BE(s.dX | 0, off); buf.writeInt16BE(s.dY | 0, off + 2); buf.writeInt16BE(s.dZ | 0, off + 4); off += 6 }
    return off
  }
  function sizeOf(v) {
    const steps = v.steps || [{ ticks: 0 }]
    const lin = linear(steps)
    let n = sizeVarInt((v.onGround ? 1 : 0) | ((lin ? 0 : steps.length) << 1))
    for (const s of steps) n += (lin ? 0 : sizeVarInt(s.ticks | 0)) + 6
    return n
  }
  types.entityDelta = [read, write, sizeOf]
  const comp = require('minecraft-protocol/src/datatypes/compiler-minecraft')
  if (comp.Read && !comp.Read.entityDelta) { comp.Read.entityDelta = ['native', read]; comp.Write.entityDelta = ['native', write]; comp.SizeOf.entityDelta = ['native', sizeOf] }
}

let done = false
function install() {
  if (done) return
  done = true
  const md = require('minecraft-data')
  const data = require('minecraft-data/data.js')
  let Versions = null
  try { Versions = require('bedrock-protocol/src/options').Versions } catch (_) {}
  for (const x of EXTRA) {
    if (data.bedrock[x.version]) { if (Versions && !Versions[x.version]) Versions[x.version] = x.protocol; continue } // (部品が対応した: そちらを使う)
    const file = findData(x.file)
    const base = data.bedrock[x.base]
    if (!file || !base) continue
    const entry = {}
    for (const k of Object.keys(base)) Object.defineProperty(entry, k, { get: () => base[k], enumerable: true, configurable: true })
    let proto = null
    Object.defineProperty(entry, 'protocol', { get: () => (proto = proto || JSON.parse(fs.readFileSync(file, 'utf8'))), enumerable: true })
    Object.defineProperty(entry, 'version', { get: () => ({ ...base.version, minecraftVersion: x.version, version: x.protocol, majorVersion: x.version.split('.').slice(0, 2).join('.') }), enumerable: true })
    data.bedrock[x.version] = entry
    const list = md.versions.bedrock
    const top = Math.max(...list.map(v => v.dataVersion ?? -Infinity))
    const pv = { minecraftVersion: x.version, version: x.protocol, dataVersion: top + 1, majorVersion: x.version.split('.').slice(0, 2).join('.'), releaseType: 'release', usesNetty: true }
    list.unshift(pv)
    md.versionsByMinecraftVersion.bedrock[x.version] = pv
    md.postNettyVersionsByProtocolVersion.bedrock[x.protocol] = [pv]
    if (Versions) Versions[x.version] = x.protocol
  }
  for (const x of EXTRA_PC) {
    if (data.pc[x.version]) continue
    const base = data.pc[x.base]
    const dir = findData(x.dir)
    if (!base || !dir) continue
    const entry = {}
    const cacheJ = {}
    for (const k of Object.keys(base)) {
      const f = path.join(dir, k + '.json')
      Object.defineProperty(entry, k, { get: () => fs.existsSync(f) ? (cacheJ[k] = cacheJ[k] || JSON.parse(fs.readFileSync(f, 'utf8'))) : base[k], enumerable: true, configurable: true })
    }
    data.pc[x.version] = entry
    // (版の一覧に無ければ足す)
    if (!md.versionsByMinecraftVersion.pc[x.version]) {
      const list = md.versions.pc
      const top = Math.max(...list.map(v => v.dataVersion ?? -Infinity))
      const pv = { minecraftVersion: x.version, version: x.protocol, dataVersion: top + 1, majorVersion: x.version, releaseType: 'release', usesNetty: true }
      list.unshift(pv)
      md.versionsByMinecraftVersion.pc[x.version] = pv
      md.postNettyVersionsByProtocolVersion.pc[x.protocol] = [pv]
    }
  }
  // minecraft-protocol は 26.3 の entityDelta(エンティティの動きの新しい書き方)をまだ知らない。読み書きを足す
  //   形: { onGround, steps: [{ dX, dY, dZ, ticks }] }(1つで ticks 0 なら昔と同じ 3 つの i16)
  try { installEntityDelta() } catch (_) {}
  // サーバー側: 1.26.70 からの network_settings には「SCTP の回復のしかた」が要る(無いと送れない)
  try {
    const SP = require('bedrock-protocol/src/serverPlayer').Player
    if (SP && !SP.prototype.__sctp) {
      const orig = SP.prototype.write
      SP.prototype.write = function (name, params, ...rest) {
        if (name === 'network_settings' && params && params.sctp_recovery_profile === undefined) params = { ...params, sctp_recovery_profile: 'default' }
        return orig.call(this, name, params, ...rest)
      }
      SP.prototype.__sctp = true
      // ちがう番号の Minecraft は入れない(BDS と同じ)。古い Minecraft を新しい形で話すと、途中で読めなくなって落ちるため
      // (サーバーの options.strictVersion が true のときだけ。bot の試験などで古い版を混ぜたいときは false)
      // サーバーが options.versions(使える版の一覧)を持っていれば、その人の版の形で話す(人ごとに読み書きの形を持つ)
      const origCheck = SP.prototype.handleClientProtocolVersion
      SP.prototype.handleClientProtocolVersion = function (clientVersion) {
        const opts = this.server.options
        const want = opts.protocolVersion
        if (Array.isArray(opts.versions) && opts.versions.length) {
          const V = require('bedrock-protocol/src/options').Versions
          // (同じ番号の版。無ければ、それより古い番号のうちいちばん新しい版 = 1.26.66 は 1.26.60 の形)
          const list = opts.versions.filter(v => V[v]).sort((a, b) => V[a] - V[b])
          const exact = list.filter(v => V[v] === clientVersion).pop()
          const lower = list.filter(v => V[v] <= clientVersion).pop()
          const pick = exact || lower
          if (!pick || clientVersion > V[list[list.length - 1]] + 0) {
            // (知らない新しい番号は断る。古すぎる番号も断る)
            if (!pick) { this.sendDisconnectStatus('failed_client'); return false }
            if (clientVersion > V[list[list.length - 1]]) { this.sendDisconnectStatus('failed_spawn'); return false }
          }
          this.mcVersion = pick
          if (pick !== opts.version) {
            const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
            this.serializer = createSerializer(pick)
            this.deserializer = createDeserializer(pick)
          }
          return true
        }
        if (opts.strictVersion && want && clientVersion < want) {
          this.sendDisconnectStatus('failed_client') // (「Minecraft を新しくしてください」と出る)
          return false
        }
        return origCheck.call(this, clientVersion)
      }
      // (読むときも、その人の形で読む。ライブラリはサーバー全体の形で読むので、読む間だけ入れかえる)
      const origRead = SP.prototype.readPacket
      SP.prototype.readPacket = function (packet) {
        if (!this.deserializer || this.deserializer === this.server.deserializer) return origRead.call(this, packet)
        const keep = this.server.deserializer
        this.server.deserializer = this.deserializer
        try { return origRead.call(this, packet) } finally { this.server.deserializer = keep }
      }
    }
  } catch (_) {}
}

install()
module.exports = { install, EXTRA }
