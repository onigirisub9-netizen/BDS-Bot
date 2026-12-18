// 仲間どうしの融通(team.js)を、サーバーなしで調べる
//   node test/team.js
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.TEAM_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'team-test-'))
const { Team } = require('../src/core/team')

let bad = 0
const check = (label, ok, detail = '') => {
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : detail)
}

// 持ち物と場所だけの、にせの bot
function fakeBot(name, pos, items, { dimension = 0 } = {}) {
  const slots = Object.entries(items).map(([n, count]) => ({ name: n, count }))
  const bot = {
    username: name, spawned: true, pos, dimension, health: 20, mode: 'survival', said: [],
    inventory: { slots, name: item => item.name },
    say: text => bot.said.push(text),
    giveTask: null
  }
  bot.team = new Team(bot, NAMES)
  return bot
}
const NAMES = ['Yuzu', 'Mikan', 'Kaede', 'Sora']
const step = bots => { for (const b of bots) { b.team.nextUpdate = 0; b.team.tick() } }

// Yuzu(建築)は木材が足りない。Mikan は原木をたくさん、Kaede も持っているが遠い
const yuzu = fakeBot('Yuzu', { x: 0, y: 64, z: 0 }, { oak_planks: 2 })
const mikan = fakeBot('Mikan', { x: 20, y: 64, z: 0 }, { oak_log: 40, cobblestone: 100 })
const kaede = fakeBot('Kaede', { x: 120, y: 64, z: 0 }, { oak_log: 40 })
const sora = fakeBot('Sora', { x: 10, y: 64, z: 0 }, { oak_log: 40 }, { dimension: 1 }) // ネザーにいる
const all = [yuzu, mikan, kaede, sora]

yuzu.team.noteWant('planks', 32)
step(all)
check('足りなくなってすぐは頼まない', yuzu.team.needs().length === 0)

// 40秒たったことにする
yuzu.team.wants.get('planks').since -= 41000
yuzu.team.noteWant('planks', 32)
step(all)
step(all)
const need = yuzu.team.needs()[0]
check('しばらく足りなければ頼む', need && need.resource === 'planks' && need.amount === 30, JSON.stringify(need))
check('一番近い Mikan が届けに行く', mikan.giveTask?.team && mikan.giveTask.name === 'Yuzu', JSON.stringify(mikan.giveTask))
check('遠い Kaede は行かない', !kaede.giveTask)
check('ネザーにいる Sora は行かない', !sora.giveTask)
const logs = mikan.giveTask?.items?.find(i => i.match === 'oak_log')
check('板材30枚分 = 原木8本を渡す', logs && logs.count === 8, JSON.stringify(mikan.giveTask?.items))
check('届けることをチャットで言う', mikan.said.some(t => t.includes('Yuzu') && t.includes('木材')))

// Yuzu からも、届けに来ているのが分かる(落とした原木を拾う)
step(all)
check('Yuzu は届いた原木を拾う', yuzu.team.incoming('oak_log') && !yuzu.team.incoming('cobblestone'))

// Mikan が渡し終わったら、届けるのをやめる
mikan.giveTask = null
step(all)
check('渡し終わったら届け先を消す', !mikan.team.delivery)
// 丸石は余っていても、頼まれていなければ持っていかない
check('頼まれていない物は持っていかない', !mikan.giveTask)

// 2人が同時に届けに行くと決めてしまったら、先に決めた方だけが行く
yuzu.team.wants.get('planks').since -= 200000
mikan.team.recent.clear()
kaede.pos = { x: 20, y: 64, z: 0 } // Mikan と同じ近さ
step([yuzu])
kaede.team.read()
mikan.team.read()
mikan.team.startDelivery('Yuzu', 'planks', 30)
kaede.team.startDelivery('Yuzu', 'planks', 30)
kaede.team.delivery.since = mikan.team.delivery.since + 1 // Kaede の方が後
kaede.team.write()
step([mikan, kaede])
check('同時に決めたら、後から決めた Kaede はやめる', !kaede.team.delivery && !kaede.giveTask)
check('先に決めた Mikan は届けに行く', mikan.team.delivery && mikan.giveTask?.team)

// 相手に90秒ずっと近づけなければ、あきらめる
mikan.team.delivery.bestAt -= 91000
mikan.team.delivery.best = 0
step([mikan])
check('ずっと近づけなければ、あきらめる', !mikan.team.delivery && !mikan.giveTask)
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)

// 渡したあと、相手の持ち物が増えたら「届いた」
const logs8 = mikan.inventory.slots.find(i => i.name === 'oak_log')
mikan.team.handing()
logs8.count -= 8 // 投げた分が減る
mikan.team.handed()
mikan.team.delivery.handedAt -= 4000
check('渡してすぐは、まだ確かめている', mikan.team.delivery?.state === 'handed')
yuzu.inventory.slots.push({ name: 'oak_log', count: 8 }) // Yuzu が拾った
yuzu.team.wants.clear()
step([yuzu])
yuzu.team.write()
const json = JSON.parse(fs.readFileSync(path.join(process.env.TEAM_DIR, 'Yuzu.json'), 'utf8'))
json.time = Date.now() + 2000
fs.writeFileSync(path.join(process.env.TEAM_DIR, 'Yuzu.json'), JSON.stringify(json))
step([mikan])
check('相手の持ち物が増えたら、届いたことにする', !mikan.team.delivery)

// 拾うところを見たら、届いたことにする
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)
mikan.team.handing()
mikan.team.noteThrown('item1', 'oak_log', 8)
mikan.team.noteThrown('item2', 'dirt', 3) // 届ける物でない物は数えない
mikan.team.handed()
mikan.team.notePickup('item1', 'Yuzu')
mikan.team.noteGone('item1')
step([mikan])
check('Yuzu が拾うのを見たら「届いた」', !mikan.team.delivery)

// 30個届けるのに、一部だけ拾われた(1個拾った・持ち物がいっぱいで残った)ときは、届いたことにしない
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)
mikan.team.handing()
mikan.team.noteThrown('itemA', 'oak_planks', 1)
mikan.team.noteThrown('itemB', 'oak_planks', 29)
mikan.team.handed()
mikan.team.notePickup('itemA', 'Yuzu')
mikan.team.noteGone('itemA')
step([mikan])
check('30個のうち1個拾っただけでは「届いた」にしない', mikan.team.delivery?.state === 'handed', JSON.stringify(mikan.team.delivery?.picked))
mikan.team.notePickup('itemB', 'Yuzu') // 拾った知らせは来たが、アイテムが残っている(一部だけ拾った)
step([mikan])
check('アイテムが残っている間は数えない', mikan.team.delivery?.state === 'handed')
mikan.team.noteGone('itemB')
const said2 = []
const origLog2 = console.log
console.log = (...a) => said2.push(a.join(' '))
step([mikan])
console.log = origLog2
check('全部拾ったら「届いた(30/30)」', !mikan.team.delivery && said2.some(l => l.includes('30/30')), said2.join(' / '))
// 30個届ける約束なのに、1個しか投げられなかった: 1個拾われても「届いた(1/1)」にしない
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)
mikan.team.handing()
mikan.team.noteThrown('itemE', 'oak_planks', 1)
mikan.team.handed()
mikan.team.notePickup('itemE', 'Yuzu')
mikan.team.noteGone('itemE')
const said4 = []
console.log = (...a) => said4.push(a.join(' '))
step([mikan])
console.log = origLog2
check('1個しか投げられなければ「一部だけ届いた(1/30)」', !mikan.team.delivery && said4.some(l => l.includes('一部だけ届いた(1/30')) && !said4.some(l => l.includes('✅')), said4.join(' / '))
check('残りはすぐまた届けられる', (mikan.team.recent.get('Yuzu:planks') || 0) - Date.now() <= 5000)

// 一部だけ拾われたまま時間が過ぎたら、そう言う
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)
mikan.team.handing()
mikan.team.noteThrown('itemC', 'oak_planks', 1)
mikan.team.noteThrown('itemD', 'oak_planks', 29)
mikan.team.handed()
mikan.team.notePickup('itemC', 'Yuzu')
mikan.team.noteGone('itemC')
mikan.team.delivery.handedAt -= 40000
const said3 = []
console.log = (...a) => said3.push(a.join(' '))
step([mikan])
console.log = origLog2
check('一部だけなら「一部だけ届いた(1/30)」', !mikan.team.delivery && said3.some(l => l.includes('一部だけ届いた(1/30')), said3.join(' / '))

// 相手の持ち物が1個増えただけ(自分で集めた分かもしれない)では、届いたことにしない
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'planks', 30)
mikan.team.handing()
logs8.count -= 8 // 原木8本 = 板材32枚分を投げた
mikan.team.handed()
mikan.team.delivery.handedAt -= 4000
const yj = JSON.parse(fs.readFileSync(path.join(process.env.TEAM_DIR, 'Yuzu.json'), 'utf8'))
yj.items.planks = mikan.team.delivery.before + 1
yj.time = Date.now() + 2000
fs.writeFileSync(path.join(process.env.TEAM_DIR, 'Yuzu.json'), JSON.stringify(yj))
step([mikan])
check('1個増えただけでは届いたことにしない', mikan.team.delivery?.state === 'handed', JSON.stringify(mikan.team.delivery))
// ほかの人が拾ってしまった
mikan.team.delivery.thrown.set('item3', 32)
mikan.team.notePickup('item3', 'Kaede')
mikan.team.noteGone('item3')
mikan.team.delivery.handedAt -= 40000
yj.items.planks = mikan.team.delivery.before
yj.needs = [{ resource: 'planks', amount: 30 }]
yj.time = Date.now() + 2000
fs.writeFileSync(path.join(process.env.TEAM_DIR, 'Yuzu.json'), JSON.stringify(yj))
const said = []
const origLog = console.log
console.log = (...a) => said.push(a.join(' '))
step([mikan])
console.log = origLog
check('ほかの人が拾ったら、そう言う', !mikan.team.delivery && said.some(l => l.includes('Kaede が拾って')), said.join(' / '))

// 仲間が作業している場所(木・鉱石)は取り合わない
kaede.survival = { skills: { dig: { pos: { x: 50, y: 70, z: 50 } } } }
kaede.team.write()
mikan.team.read()
check('仲間が切っている木のそばは避ける', mikan.team.claimedByMate({ x: 51, y: 72, z: 50 }) === 'Kaede')
check('離れていれば避けない', !mikan.team.claimedByMate({ x: 60, y: 70, z: 50 }))
// 2人が同時に同じ木を選んだら、先に選んだ方が続ける
kaede.survival = { skills: { dig: { pos: { x: 50, y: 70, z: 50 } } } }
kaede.team.workKey = null
kaede.team.tick()
mikan.survival = { skills: { dig: { pos: { x: 50, y: 71, z: 50 } } } }
mikan.team.workKey = null
mikan.team.tick()
mikan.team.workSince = kaede.team.workSince - 1000 // Mikan が先
kaede.team.write(); mikan.team.write()
mikan.team.lastRead = 0; kaede.team.lastRead = 0
check('先に選んだ方は続ける', !mikan.team.claimedByMate({ x: 50, y: 71, z: 50 }))
check('後から選んだ方はよける', kaede.team.claimedByMate({ x: 50, y: 70, z: 50 }) === 'Mikan')
mikan.survival = undefined


// 投げたのに自分の持ち物が減らない(投げられていない)なら、届いたことにしない
mikan.team.recent.clear()
mikan.team.startDelivery('Yuzu', 'stone', 10)
mikan.team.handing()
mikan.team.handed()
mikan.team.delivery.handedAt -= 4000
const lines = []
const log = console.log
console.log = (...a) => lines.push(a.join(' '))
step([mikan])
console.log = log
check('投げられていなければ、届いたことにしない', !mikan.team.delivery && lines.some(l => l.includes('投げられなかった')), lines.join(' / '))

// 自分も足りない物は、人にあげない
const a = fakeBot('Yuzu', { x: 0, y: 64, z: 0 }, { cobblestone: 100 })
a.team.noteWant('stone', 200)
check('自分も足りない物は余りにしない', a.team.spare('stone') === 0)
check('残しておく数より多い分だけあげる', mikan.team.spare('stone') === 100 - 32, mikan.team.spare('stone'))

// みんなの様子(!チーム)
const line = mikan.team.summary()[0]
check('!チーム の1行', line.startsWith('Mikan:') && line.includes('丸石100'), line)

// LAN などで、仲間がゲームでは Xbox の名前で見える: その名前も狙わない。いなくなったら外す(もとからの相手は残す)
{
  const ig = new Set(['OwnerOne', 'KnownGuy'])
  const t = Object.create(Object.getPrototypeOf(mikan.team)); t.bot = { ignore: ig }
  const log = console.log; console.log = () => {}
  t.syncGameNames(new Map([['GainedKey4964', 'Hinata'], ['KnownGuy', 'Y']]))
  const added = ig.has('GainedKey4964')
  t.syncGameNames(new Map())
  console.log = log
  check('仲間の Xbox の名前を狙わない・いなくなったら外す', added && !ig.has('GainedKey4964') && ig.has('KnownGuy') && ig.has('OwnerOne'), [...ig].join(','))
}

fs.rmSync(process.env.TEAM_DIR, { recursive: true, force: true })
console.log(bad ? `❌ ${bad} 個 失敗` : '✅ 全部 OK')
process.exit(bad ? 1 : 0)
