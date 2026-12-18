// フレンドのワールドの選び方を調べる(Xbox にはつながない)
//   node test/friend.js
const { chooseFriendWorld } = require('../src/core/bedrock-client')
const { pick } = require('../src/core/version')
const { Versions } = require('bedrock-protocol/src/options')

let bad = 0
const check = (label, got, want) => {
  const ok = got === want
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : `(${got} になった。${want} のはず)`)
}

const world = (name, owner, worldName, version, members = 1, max = 8, extra = {}) => ({
  sessionRef: { name }, ownerXuid: owner,
  customProperties: { hostName: 'Host' + owner, worldName, version, protocol: Versions[version] || 0, MemberCount: members, MaxMemberCount: max },
  ...extra
})

;(async () => {
  const a = world('s1', '111', 'みんなのサバイバル', '1.26.52')
  a.customProperties.protocol = Versions['1.26.51'] // (1.26.52 は 1.26.51 と同じプロトコル)
  const b = world('s2', '222', 'Creative Test', '1.26.60')
  const fullWorld = world('s3', '333', '満員の家', '1.26.60', 8, 8)
  const closed = world('s4', '444', '閉じた', '1.26.60', 1, 8, { relatedInfo: { closed: true } })
  const all = [fullWorld, closed, a, b]

  check('名前を書かなければ、入れる最初のワールド', (await chooseFriendWorld(all, '', 'x')).picked?.sessionRef.name, 's1')
  check('xuid で選ぶ', (await chooseFriendWorld(all, '222', 'x')).picked?.sessionRef.name, 's2')
  check('知らない xuid なら選ばない', (await chooseFriendWorld(all, '222000', 'x')).picked, null)
  check('ワールド名の一部で選ぶ', (await chooseFriendWorld(all, 'サバイバル', 'x')).picked?.sessionRef.name, 's1')
  check('ワールド名(大文字小文字は見ない)', (await chooseFriendWorld(all, 'creative', 'x')).picked?.sessionRef.name, 's2')
  const full = await chooseFriendWorld(all, '333', 'x')
  check('満員のワールドは選ばない', full.picked, null)
  check('満員だと分かる', full.full, true)
  check('閉じたワールドは選ばない', (await chooseFriendWorld([closed], '', 'x')).picked, null)
  const invite = world('s5', '555', '招待だけ', '1.26.60')
  invite.customProperties.Joinability = 'invite_only'
  const r = await chooseFriendWorld([invite], '', 'x')
  check('招待だけのワールドは選ばない', r.picked, null)
  check('入れない理由が分かる', r.blocked.get(invite), '招待した人だけ入れるワールド')
  const hidden = { sessionRef: { name: 's6' }, ownerXuid: '666', customProperties: {} }
  check('中身が見えないワールドは選ばない', (await chooseFriendWorld([hidden], '', 'x')).picked, null)
  // 一度入ったワールド(pickFriendWorld が覚える)は、並びが変わっても選び直す
  const { pickFriendWorld } = require('../src/core/bedrock-client')
  const log = console.log; console.log = () => {}
  await pickFriendWorld([b, a], '', 'x')
  console.log = log
  check('入り直すときも同じワールド', (await chooseFriendWorld([a, b], '', 'x')).picked?.sessionRef.name, 's2')
  // ワールドの版から、話す版を決める
  check('1.26.52 のホスト → 1.26.51 で話す(同じプロトコル)', pick({ protocol: a.customProperties.protocol, version: '1.26.52' }), '1.26.51')
  check('1.26.60 のホスト → 1.26.60', pick({ protocol: b.customProperties.protocol, version: '1.26.60' }), '1.26.60')

  console.log(bad ? `❌ ${bad} 個 失敗` : '✅ 全部 OK')
  process.exit(bad ? 1 : 0)
})()
