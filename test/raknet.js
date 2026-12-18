// 通信(jsp-raknet)の受信の窓を、サーバーなしで調べる
//   node test/raknet.js
require('../src/core/raknet-compat')
const { SlidingOrderedWindow, SlidingReceiveWindow } = require('jsp-raknet/js/SlidingWindow')

let bad = 0
const check = (label, ok, detail = '') => {
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : detail)
}

// 0番が落ちて、そのあと 1〜1000番が先に届き、最後に0番が届き直す
const ordered = new SlidingOrderedWindow(256)
const got = []
for (let i = 1; i <= 1000; i++) {
  ordered.set(i, { i })
  got.push(...ordered.read())
}
check('落ちた1個を待つ間は、先へ進まない', got.length === 0, got.length)
ordered.set(0, { i: 0 })
got.push(...ordered.read())
check('届き直したら、窓より先の分も全部・順番どおりに読める', got.length === 1001 && got.every((p, i) => p.i === i), `${got.length} 個`)

// データグラムの窓も同じ
const datagrams = new SlidingReceiveWindow(256)
const have = []
for (let i = 1; i <= 1000; i++) {
  datagrams.set(i, { i })
  have.push(...datagrams.read()[1])
}
datagrams.set(0, { i: 0 })
have.push(...datagrams.read()[1])
check('データグラムも、窓より先の分を捨てない', have.length === 1001, `${have.length} 個`)

// 取っておくのは上限まで。超えたら「もう直らない」(切断して入り直す)
const { MAX_AHEAD, MAX_WAIT } = require('../src/core/raknet-compat')
const big = new SlidingOrderedWindow(256)
big.set(MAX_AHEAD + 10, { i: 1 })
check(`${MAX_AHEAD}個より先は取っておかない(メモリを使いすぎない)`, big.broken() && big.window.length <= 256, big.window.length)
// 落ちた1個を長く待ちすぎたら「もう直らない」
const slow = new SlidingOrderedWindow(256)
slow.set(1, { i: 1 })
slow.read()
check('待ち始めたばかりなら、まだ待つ', !slow.broken())
check(`${MAX_WAIT / 1000}秒待っても届かなければ、あきらめる`, slow.broken(Date.now() + MAX_WAIT + 1))
slow.set(0, { i: 0 })
slow.read()
check('届いたら、待つのをやめる', !slow.broken(Date.now() + MAX_WAIT + 1))

// データグラムの番号の抜けは3秒で飛ばす。飛ばした後に遅れて届いた中身も捨てずに読む
const gap = new SlidingReceiveWindow(256)
const realNow = Date.now
gap.set(0, { seq: 0 })
gap.read()
gap.set(2, { seq: 2 }) // 1 が抜けている
gap.read()
Date.now = () => realNow() + 4000
gap.set(3, { seq: 3 })
gap.read()
Date.now = realNow
check('データグラムの抜けは、3秒で飛ばして先へ進む', gap.windowStart >= 4, gap.windowStart)
gap.set(1, { seq: 1 }) // 遅れて届いた
const [, late] = gap.read()
check('飛ばした後に遅れて届いたデータグラムも読む', late.some(d => d.seq === 1), JSON.stringify(late))

// 送ったデータグラムに ACK が来なければ送り直す。ACK が来たらやめる
{
  const { Connection } = require('jsp-raknet/js/Connection')
  const { RESEND_MS, RESEND_LIMIT } = require('../src/core/raknet-compat')
  const sent = []
  const conn = Object.create(Connection.prototype)
  conn.recoveryList = new Map()
  conn.listener = { sendBuffer: buf => sent.push(buf) }
  conn.address = {}
  conn.sendSequenceNumber = 10
  const pk = { sequenceNumber: 5, buffer: Buffer.from([5]), packets: [] }
  conn.sendPacket(pk)
  conn.recoveryList.set(5, pk)
  const t0 = pk.sentAt
  conn.resendUnacked(t0 + 10)
  check('すぐには送り直さない', sent.length === 1, sent.length)
  conn.resendUnacked(t0 + RESEND_MS + 1)
  check(`ACK が ${RESEND_MS}ms 来なければ送り直す`, sent.length === 2, sent.length)
  check('送り直しは新しい番号で(前の番号は忘れる)', !conn.recoveryList.has(5) && conn.recoveryList.has(10), [...conn.recoveryList.keys()].join(','))
  // (送り直すたびに間を空ける: 1秒・2秒・4秒・8秒・8秒…)
  conn.resendUnacked(t0 + RESEND_MS + 10 + RESEND_MS)
  check('2回目は、もう少し待つ(間を空ける)', sent.length === 2, sent.length)
  for (let i = 0; i < RESEND_LIMIT + 2; i++) conn.resendUnacked(t0 + (i + 3) * 8 * RESEND_MS)
  check(`${RESEND_LIMIT} 回送ってもだめなら、あきらめる`, conn.recoveryList.size === 0 && sent.length === RESEND_LIMIT + 1, sent.length)
}

console.log(bad ? `❌ ${bad} 個 失敗` : '✅ 全部 OK')
process.exit(bad ? 1 : 0)
