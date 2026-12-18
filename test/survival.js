// 死因から学ぶ・隠れ家の形を、サーバーなしで確かめる
//   node test/survival.js
const S = require('../src/core/survival.js')
const Survival = S.Survival || S

let failed = 0
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✅' : '❌'} ${label} ${ok ? '' : detail}`)
  if (!ok) failed++
}

const s = Object.create(Survival.prototype)
s.deaths = []
s.isNight = () => true
s.save = () => {}
const log = console.log
console.log = () => {}
check('はじめは体力8で避難', s.emergencyHealth() === 8)
for (let i = 0; i < 4; i++) s.noteDeath('death.attack.arrow', '%entity.skeleton.name')
console.log = log
check('矢で4回死ぬと、体力12で避難', s.emergencyHealth() === 12, s.emergencyHealth())
check('夜に死ぬと、早く隠れ始める', s.duskStart() < 11800, s.duskStart())
check('矢で死ぬと、遠くの敵から警戒する', s.dangerRange() === 32)
s.deaths = s.deaths.map(d => ({ ...d, time: Date.now() - 7 * 3600000 }))
check('6時間より前の死に方は数えない', s.emergencyHealth() === 8 && s.dangerRange() === 24)
console.log = () => {}
for (let i = 0; i < 12; i++) s.noteDeath('death.fell.accident.generic', '')
console.log = log
check('覚えるのは最近10回', s.deaths.length === 10)

const cells = s.boxCells({ x: 0, y: 64, z: 0 })
check('ブロックの囲いは9個(4方向 x 2段 + 屋根)', cells.length === 9 && cells.some(p => p.y === 66 && p.x === 0 && p.z === 0))

console.log(failed ? `❌ ${failed} 個 失敗` : '✅ 全部 OK')
process.exit(failed ? 1 : 0)
