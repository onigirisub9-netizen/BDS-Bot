// サーバーの答えから、使うバージョンを正しく選べるか調べる(サーバーは要らない)
//   node test/version.js
const { pick, warning, supported, compare, OLDEST } = require('../src/core/version')
const { Versions } = require('bedrock-protocol/src/options')

let bad = 0
const check = (label, got, want) => {
  const ok = got === want
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : `(${got} になった。${want} のはず)`)
}

const list = supported()
const newest = list[list.length - 1]

// 知っている版は、そのまま選ぶ
for (const v of list) check(`${v} はそのまま`, pick({ protocol: Versions[v], version: v + '.1' }), v)
// 4つ目の番号が付いていても同じ
check('1.21.130.4 → 1.21.130', pick({ protocol: Versions['1.21.130'], version: '1.21.130.4' }), '1.21.130')
// 名前が無くても、プロトコル番号で選ぶ
check('番号だけ(1.26.45)', pick({ protocol: Versions['1.26.45'], version: '' }), '1.26.45')
// 知らない新しい版は、いちばん新しい版で試す(注意も出す)
check('知らない新しい版 → ' + newest, pick({ protocol: Versions[newest] + 100, version: '9.9.9' }), newest)
check('知らない版には注意が出る', warning(newest, { protocol: Versions[newest] + 100 }).includes('⚠️'), true)
check('知っている版には注意が出ない', warning(newest, { protocol: Versions[newest] }), '')
// 古すぎる版は選ばない
check('1.20.80 に対応している(1.20.81 の BDS で確かめた)', pick({ protocol: Versions['1.20.80'], version: '1.20.81' }), '1.20.80')
check('1.19.80 に対応している', pick({ protocol: Versions['1.19.80'], version: '1.19.80' }), '1.19.80')
check('1.16.220 に対応している', pick({ protocol: Versions['1.16.220'], version: '1.16.220' }), '1.16.220')
check('1.16.201 に対応している', pick({ protocol: Versions['1.16.201'], version: '1.16.201' }), '1.16.201')
// 1.16.201 より古い版(1.16.100 = プロトコル 419 など)は、通信の形のデータが無いので選ばない
check('1.16.100(419)は対応していない', pick({ protocol: 419, version: '1.16.100' }), null)
check('1.13.0(388)は対応していない', pick({ protocol: 388, version: '1.13.0' }), null)
check('一番古いのは ' + OLDEST, list[0], OLDEST)
check('古い版の名前と新しい番号の案内(1.20・1001)→ 決めない(既定の版で話す)', pick({ protocol: 1001, version: '1.20' }), null)
check('新しい書き方の版名(26.60)は食い違いにしない', pick({ protocol: Versions['1.26.60'], version: '26.60' }), '1.26.60')
check('1.26.63 のサーバー → 1.26.60(同じ 1.26)', pick({ protocol: Versions['1.26.60'], version: '1.26.63' }), '1.26.60')
// 版名に飾りが付いていても食い違いを見つける(Gemini の指摘)・欠けた版名は食い違いにしない(Codex の指摘)
check('「v1.20」・1001 → 決めない', pick({ protocol: 1001, version: 'v1.20' }), null)
check('「1.20 (custom)」・1001 → 決めない', pick({ protocol: 1001, version: '1.20 (custom)' }), null)
check('「1..60」・1.26.51 の番号 → 番号で 1.26.51', pick({ protocol: Versions['1.26.51'], version: '1..60' }), '1.26.51')
check('「v1..60.1」・1.26.51 の番号 → 途中を読まず番号で 1.26.51', pick({ protocol: Versions['1.26.51'], version: 'v1..60.1' }), '1.26.51')
// データの無い新しい版(番号が知っている一番新しい版より大きい)は、一番新しいデータで話し、相手の番号を名乗る
{
  const { newerProtocol } = require('../src/core/version')
  const top = Math.max(...Object.values(Versions))
  const saved = process.env.MC_PROTOCOL
  delete process.env.MC_PROTOCOL
  check('新しい版(番号 +34)→ 一番新しい版のデータ', pick({ protocol: top + 34, version: '1.26.70' }), newest)
  check('新しい版 → 相手の番号を名乗る', newerProtocol({ protocol: top + 34 }), top + 34)
  check('知っている版 → 名乗り直さない', newerProtocol({ protocol: top }), null)
  check('古い版 → 名乗り直さない', newerProtocol({ protocol: 671 }), null)
  check('新しい版の注意には「名乗って試す」が出る', /名乗って試します/.test(warning(newest, { protocol: top + 34 })), true)
  process.env.MC_PROTOCOL = '3000'
  check('MC_PROTOCOL があれば、いつもその番号', newerProtocol({ protocol: top }), 3000)
  check('注意の文には、実際に名乗る番号(MC_PROTOCOL)が出る', /番号は 3000 を名乗って/.test(warning(newest, { protocol: top + 34 })), true)
  check('知っている版でも MC_PROTOCOL で別の番号なら注意が出る', /MC_PROTOCOL で番号 3000/.test(warning(newest, { protocol: Versions[newest] })), true)
  process.env.MC_PROTOCOL = 'abc'
  check('数でない MC_PROTOCOL は使わない', newerProtocol({ protocol: top }), null)
  if (saved === undefined) delete process.env.MC_PROTOCOL; else process.env.MC_PROTOCOL = saved
}
// 順番の比べ方
check('1.21.9 < 1.21.10', compare('1.21.9', '1.21.10') < 0, true)
check('1.26.0 > 1.21.130', compare('1.26.0', '1.21.130') > 0, true)

// サーバーへの問い合わせ(ping): 案内文のない短い返事が先に来ても落ちずに、正しい返事を読む
const dgram = require('dgram')
const server = dgram.createSocket('udp4')
server.on('message', (msg, rinfo) => {
  const short = Buffer.alloc(33)
  short[0] = 0x1c
  server.send(short, rinfo.port, rinfo.address)
  const text = Buffer.from('MCPE;テスト;975;1.26.51;0;10;1;bds;Survival;1;19132;19133;')
  const reply = Buffer.alloc(35 + text.length)
  reply[0] = 0x1c
  reply.writeUInt16BE(text.length, 33)
  text.copy(reply, 35)
  setTimeout(() => server.send(reply, rinfo.port, rinfo.address), 50)
})
server.bind(0, '127.0.0.1', () => {
  require('../src/core/version').ping('127.0.0.1', server.address().port, 2000)
    .then(ad => check('ping: 短い返事は読み飛ばす', `${ad.protocol} ${ad.version}`, '975 1.26.51'))
    .catch(err => check('ping: 短い返事は読み飛ばす', err.message, '975 1.26.51'))
    .finally(() => {
      server.close()
      console.log(bad ? `❌ ${bad} 個 失敗` : '✅ 全部 OK')
      process.exit(bad ? 1 : 0)
    })
})
