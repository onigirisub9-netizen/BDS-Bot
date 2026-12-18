// ============================================================
// サーバーのバージョンを調べる
//
// RakNet の「接続しないping」(Unconnected Ping)を送ると、サーバーが
// "MCPE;名前;プロトコル番号;バージョン;人数;..." を返してくる。
// そのプロトコル番号に合う bedrock-protocol のバージョンを選ぶ。
// (raknet-native が使えないので、ping は自前で送る)
// ============================================================

const dgram = require('dgram')
require('./protocol-ext') // (部品がまだ持っていない新しい版(1.26.70 など)を足す)
const { Versions } = require('bedrock-protocol/src/options')

const MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex')

// 受け付けるいちばん古い版。bedrock-protocol・minecraft-data に通信の形があるのは 1.16.201 から(それより古い版の形は無い)。
// 1.20.0・1.20.81 の BDS では実際に確かめた。1.16.201〜1.19 は、このスマホの box64 で BDS が動かず、本物のサーバーでは未確認
// (1.16.201・1.16.210 はアイテムなどの形がまったく違うので、legacy-116.js で読みかえる。test/old-versions.js で書いて読み戻して確かめている)
const OLDEST = process.env.OLDEST_VERSION || '1.16.201'
// 実際のサーバーで試して動かなかった版(今は無し。1.26.40・1.26.45 は bedrock-client.js で直した)
const BROKEN = []

function compare(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  return 0
}

function supported() {
  return Object.keys(Versions).filter(v => compare(v, OLDEST) >= 0).sort(compare)
}

function ping(host, port, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4')
    const timer = setTimeout(() => { try { socket.close() } catch (_) {} reject(new Error('ping の返事がない')) }, timeout)
    socket.on('message', msg => {
      // 案内文(MOTD)のない短い返事は読まない(起動中のサーバーなど。そのまま待つ)
      if (msg[0] !== 0x1c || msg.length < 35) return
      const len = msg.readUInt16BE(33)
      const parts = msg.slice(35, 35 + len).toString('utf8').split(';')
      if (parts.length < 4) return
      clearTimeout(timer)
      try { socket.close() } catch (_) {}
      resolve({ motd: parts[1], protocol: Number(parts[2]), version: parts[3] })
    })
    // (名前が引けないなど: 通信の口がもう閉じていることがあるので、閉じるのに失敗しても落ちない)
    socket.on('error', e => { clearTimeout(timer); try { socket.close() } catch (_) {} reject(e) })
    const packet = Buffer.alloc(33)
    packet[0] = 0x01
    packet.writeBigUInt64BE(BigInt(Date.now()), 1)
    MAGIC.copy(packet, 9)
    packet.writeBigUInt64BE(BigInt(Math.floor(Math.random() * 1e15)), 25)
    socket.send(packet, port, host)
  })
}

// サーバーの答えから使うバージョンを選ぶ
// "1.26.63"・"26.60"(新しい書き方)を [1, 26] のような大きい番号 2 つにする。読めなければ null
// (「v1.20」「1.20 (custom)」のような飾りが付いていても数字の所だけ読む。「1..60」のような欠けた番号は読めない = null)
function majorMinor(v) {
  const m = /\d[\d.]*/.exec(String(v || ''))
  if (!m) return null
  const parts = m[0].replace(/\.$/, '').split('.')
  if (parts.length < 2 || parts.some(p => p === '')) return null
  const n = [Number(parts[0]), Number(parts[1])]
  return n[0] === 1 ? n : [1, n[0]]
}

function pick({ protocol, version }) {
  const list = supported()
  // どちらも当てにならない。null にして、呼び出し側の既定(新しい版)で話す
  // (1.26.30 で話すと、入った直後に「Corrupted packet」で蹴られた。1.26.60 なら入れた。2026-11-23)
  const named = majorMinor(version)
  const byProtocol = Object.keys(Versions).filter(v => Versions[v] === protocol).map(majorMinor)
  if (named && byProtocol.length && !byProtocol.some(m => m && m[0] === named[0] && m[1] === named[1])) return null
  // 1. バージョン名がそのままある
  const short = (version || '').split('.').slice(0, 3).join('.')
  if (list.includes(short) && Versions[short] === protocol) return short
  // 2. プロトコル番号が同じもの(同じなら中身も同じ)
  const same = list.filter(v => Versions[v] === protocol)
  if (same.length) return same[same.length - 1]
  // 3. 知らない番号: いちばん近い古い方(なければ一番新しい)
  const older = list.filter(v => Versions[v] < protocol)
  return older.length ? older[older.length - 1] : null
}

// 知っている一番新しい版より新しいサーバー(データがまだ無い)なら、相手のプロトコル番号を返す(そうでなければ null)。
// 一番新しいデータの形で話しつつ、この番号を名乗れば、番号だけ上がった版(修正版など)には入れる
// (MC_PROTOCOL があればいつもその番号を名乗る)
function newerProtocol(ad) {
  const forced = Number(process.env.MC_PROTOCOL)
  if (Number.isInteger(forced) && forced > 0) return forced
  const newest = Math.max(...Object.values(Versions))
  return ad && Number(ad.protocol) > newest ? Number(ad.protocol) : null
}

// 選んだ版について注意すること(無ければ空)
function warning(version, ad) {
  if (BROKEN.includes(version)) return '。⚠️ この版は動かないことが分かっています'
  const claimed = newerProtocol(ad)
  // (知っている版のサーバーでも、MC_PROTOCOL で別の番号を名乗るなら言っておく。断られたときの手がかり)
  if (claimed && claimed !== Versions[version] && Versions[version] === ad.protocol) return `。⚠️ MC_PROTOCOL で番号 ${claimed} を名乗ります(${version} の番号は ${Versions[version]})`
  if (Versions[version] === ad.protocol) return ''
  if (claimed) {
    return `。⚠️ この版(プロトコル ${ad.protocol})のデータはまだ無いので、${version} の形で話し、番号は ${claimed} を名乗って試します。` +
      '入れない・すぐ切られるなら、npm update bedrock-protocol minecraft-data で新しくしてください'
  }
  // 知らない(たぶん新しい)サーバー: 近い古い版で話すので、つながらない・途中で切られることがある
  return `。⚠️ この版のデータを持っていないので、近い ${version} で試します。` +
    'うまくいかなければ npm update bedrock-protocol minecraft-data で新しくしてください'
}

// 使うバージョンを決める。MC_VERSION があればそれ、なければサーバーに聞く
async function detectVersion(host, port, fallback) {
  if (process.env.MC_VERSION) return { version: process.env.MC_VERSION, protocol: newerProtocol(null), note: '設定(MC_VERSION)' }
  for (let i = 0; i < 3; i++) {
    try {
      const ad = await ping(host, port)
      const version = pick(ad)
      if (!version) return { version: fallback, protocol: newerProtocol(ad), note: `サーバー ${ad.version}(プロトコル ${ad.protocol})に合う版が決まらないので ${fallback} で試す` }
      return { version, protocol: newerProtocol(ad), note: `サーバー ${ad.version}(プロトコル ${ad.protocol})` + warning(version, ad) }
    } catch (e) {
      if (i === 2) return { version: fallback, protocol: newerProtocol(null), unreachable: true, note: `サーバーに聞けなかった(${e.message})` }
    }
  }
}

module.exports = { detectVersion, pick, warning, newerProtocol, supported, ping, compare, OLDEST, BROKEN }
