// 材料をたどる計画(getter.js)を、本物のレシピ(1.26.70)で確かめる
//   node test/getter.js
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { EventEmitter } = require('events')
const { Inventory } = require('../src/core/inventory')
const { Getter } = require('../src/core/getter')

let failed = 0
const check = (label, ok, detail = '') => { console.log(`${ok ? '✅' : '❌'} ${label}${ok ? '' : ' ' + detail}`); if (!ok) failed++ }
const load = name => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'mcserver', 'data', '1.26.70', name + '.json.gz'))), (k, v) => (v && v.type === 'Buffer' ? Buffer.from(v.data) : v))

const client = new EventEmitter()
client.queue = () => {}
const inv = new Inventory(client, () => 1)
client.emit('item_registry', load('item_registry'))
client.emit('crafting_data', load('crafting_data'))
check('レシピが読めた', inv.recipes.length > 500, inv.recipes.length)

const survival = { inventory: inv, bot: {}, bestTier: () => 0, findTable: () => null }
const getter = new Getter(survival)
const stockOf = o => new Map(Object.entries(o))
const plan = (item, n, have = {}, opt = {}) => getter.plan(item, n, { stock: stockOf(have), pick: 0, tableNear: false, ...opt })
const PICK = { wooden_pickaxe: 1, stone_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4 }

// 頭の中で実行する。本物の bot と同じく、1つ終わるたびに計画を立て直す。
// 材料が足りない・道具が弱い・作業台がないのに作ろうとした・いつまでも終わらないときは、その理由を返す
function simulate(item, amount, have = {}, { pick = 0, tableNear = false } = {}) {
  const s = new Map(Object.entries(have))
  const n = k => s.get(k) || 0
  const add = (k, v) => s.set(k, n(k) + v)
  const use = (names, count) => { for (const k of [...names].sort((a, b) => n(b) - n(a))) { const g = Math.min(count, n(k)); add(k, -g); count -= g } return count === 0 }
  for (let round = 0; round < 400; round++) {
    if (n(item) >= amount) return null
    const level = Math.max(pick, ...Object.entries(PICK).map(([k, l]) => (n(k) ? l : 0)))
    const p = getter.plan(item, amount, { stock: s, pick: level, tableNear })
    if (!p) return '計画できない'
    const t = p.tasks[0]
    if (!t) return '仕事がないのに、まだ足りない'
    if (t.kind === 'gather' || t.kind === 'kill') {
      if ((t.src.level || 0) > level) return `${t.item} を掘る道具がない`
      add(t.item, t.n)
    } else if (t.kind === 'smelt') {
      if (!use(t.inputs, t.n)) return `${t.item} を焼く材料がない`
      add(t.item, t.n)
    } else if (t.kind === 'fill') {
      if (!use(['bucket'], t.n)) return 'バケツがない'
      add('water_bucket', t.n)
    } else {
      if (t.table && !tableNear && !n('crafting_table')) return `${t.item} を作る作業台がない`
      const rec = getter.build().recipes.get(t.item).find(r => r.need.every(g => g.names.reduce((a, k) => a + n(k), 0) >= g.count))
      if (!rec) return `${t.item} の材料が足りない`
      for (const g of rec.need) if (!use(g.names, g.count)) return `${t.item} の材料が足りない(重なり)`
      add(t.item, rec.n)
    }
  }
  return '400 歩たっても終わらない'
}

const kinds = p => p && p.tasks.map(t => t.kind + ':' + t.item)
check('はじめから木のツルハシ: 木を集める所から', kinds(plan('wooden_pickaxe', 1))?.[0] === 'gather:oak_log', JSON.stringify(kinds(plan('wooden_pickaxe', 1))))
const ip = kinds(plan('iron_pickaxe', 1))
const at = k => ip.indexOf(k)
check('はじめから鉄のツルハシ: 木 → 石 → 鉄 → 焼く → 作る', at('craft:wooden_pickaxe') >= 0 && at('craft:wooden_pickaxe') < at('gather:cobblestone') && at('craft:stone_pickaxe') < at('gather:raw_iron') && at('gather:raw_iron') < at('smelt:iron_ingot') && at('smelt:iron_ingot') < at('craft:iron_pickaxe'), JSON.stringify(ip))
check('材料がそろっていれば、作るだけ', JSON.stringify(kinds(plan('iron_pickaxe', 1, { iron_ingot: 3, stick: 2 }, { tableNear: true }))) === '["craft:iron_pickaxe"]', JSON.stringify(kinds(plan('iron_pickaxe', 1, { iron_ingot: 3, stick: 2 }, { tableNear: true }))))
check('もう持っていれば、何もしない', plan('diamond', 2, { diamond: 5 }).tasks.length === 0)
check('シラカバの丸太しかなければ、シラカバの板材で作る', kinds(plan('crafting_table', 1, { birch_log: 2 }))[0] === 'craft:birch_planks', JSON.stringify(kinds(plan('crafting_table', 1, { birch_log: 2 }))))
check('水バケツ: バケツを作ってくむ', kinds(plan('water_bucket', 1)).slice(-2).join() === 'craft:bucket,fill:water_bucket', JSON.stringify(kinds(plan('water_bucket', 1))))
check('取り方のない物は null(エリトラ)', plan('elytra', 1) === null)
check('棒と板材の両方に使う丸太を、二重に数えない', simulate('wooden_pickaxe', 1, { oak_log: 1 }) === null, simulate('wooden_pickaxe', 1, { oak_log: 1 }))
check('日本語の名前', getter.resolve('鉄のツルハシ') === 'iron_pickaxe' && getter.resolve('Iron Pickaxe') === 'iron_pickaxe' && getter.resolve('ないもの') === null)

// 手に入れ方が分かる物を全部、3通りの持ち物から計画して、頭の中で実行する
const items = [...getter.build().via.keys()]
const bad = []
const t0 = Date.now()
for (const item of items) {
  for (const [have, opt, count] of [[{}, {}, 1], [{ oak_log: 3, cobblestone: 5, raw_iron: 2, stick: 1, birch_planks: 2, coal: 1 }, { pick: 1 }, 3], [{ iron_ingot: 4, gold_ingot: 2, stone: 4, spruce_log: 1, string: 1 }, { pick: 3, tableNear: true }, 2]]) {
    const why = simulate(item, count, have, opt)
    if (why) bad.push(`${item}: ${why}`)
  }
}
check(`${items.length} 種類 × 3 通りの計画を実行すると、最後までそろう(${((Date.now() - t0) / items.length / 3).toFixed(2)} ms/個)`, bad.length === 0, bad.length + ' 件: ' + bad.slice(0, 12).join(' / '))
check('400 種類以上', items.length >= 400, items.length)
console.log(failed ? `❌ ${failed} 個 失敗` : '✅ 全部 OK')
process.exit(failed ? 1 : 0)