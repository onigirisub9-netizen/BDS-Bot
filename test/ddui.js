// 新しい形式の画面(データ駆動 UI)と NPC の会話を読む・答える(src/core/ddui.js)
// バイト列は BDS 1.26.66 + MegaEnchant の /mega:megaui で実際に届いた物・BDS が受け付けた物
const assert = require('assert')
const d = require('../src/core/ddui')
const { formButtons, formContent, cleanText } = require('../src/core/forms')
let n = 0
const ok = (name, fn) => { fn(); n++; console.log('✅ ' + name) }

const STORE = 'ca020101096d696e6563726166741b637573746f6d5f666f726d5f646174615f323631333936313239360100000006000000040b636c6f7365427574746f6e0600000004076f6e436c69636b030000000000000000000000056c6162656c0400000005436c6f73650776697369626c6501000000010e627574746f6e5f76697369626c650100000001066c61796f7574060000000d02313106000000030474657874040000000e56657273696f6e20322e312e31350776697369626c6501000000010d6c6162656c5f76697369626c65010000000102313006000000020776697369626c6501000000010e7370616365725f76697369626c650100000001013206000000020776697369626c6501000000010f646976696465725f76697369626c65010000000101390600000004076f6e436c69636b030000000000000000000000056c6162656c040000000fe2978f20204d6f62436170747572650776697369626c6501000000010e627574746f6e5f76697369626c65010000000101360600000004076f6e436c69636b030000000000000000000000056c6162656c040000000de296a320204d6567614974656d0776697369626c6501000000010e627574746f6e5f76697369626c65010000000101370600000004076f6e436c69636b030000000000000000000000056c6162656c0400000013e2889e2020556e6c696d69746564537461636b0776697369626c6501000000010e627574746f6e5f76697369626c650100000001013106000000030474657874040000001f426564726f636b2045646974696f6e20e280a2204f726555492d7374796c650776697369626c6501000000010d6c6162656c5f76697369626c65010000000101350600000004076f6e436c69636b030000000000000000000000056c6162656c0400000010e29a9420204d656761456e6368616e740776697369626c6501000000010e627574746f6e5f76697369626c65010000000101380600000004076f6e436c69636b030000000000000000000000056c6162656c0400000010e28c96202052616e646f6d537061776e0776697369626c6501000000010e627574746f6e5f76697369626c650100000001013406000000020776697369626c6501000000010e7370616365725f76697369626c650100000001013006000000030474657874040000000b4d656761456e6368616e740776697369626c6501000000010e6865616465725f76697369626c6501000000010133060000000304746578740600000001077261777465787405000000010600000001097472616e736c61746504000000136d6567612e73656c6563745f666561747572650776697369626c6501000000010d6c6162656c5f76697369626c650100000001066c656e677468020000000c00000000000000087374796c655f696404000000096d6f64616c466f726d057469746c65040000000b4d656761456e6368616e74'
const SHOW = 'cd02156d696e6563726166743a637573746f6d5f666f726d07000000015009109e'
const CLOSE = 'ce020107000000'

ok('画面の中身(表)を読む', () => {
  const u = d.parseDataStore(Buffer.from(STORE, 'hex'))
  assert.strictEqual(u.length, 1)
  assert.strictEqual(u[0].kind, 'change')
  assert.strictEqual(u[0].property, 'custom_form_data_2613961296')
  assert.strictEqual(u[0].value.title, 'MegaEnchant')
  assert.strictEqual(JSON.stringify(u[0].value.layout['3'].text), JSON.stringify({ rawtext: [{ translate: 'mega.select_feature' }] }))
})
ok('画面を開く・閉じるの合図を読む', () => {
  assert.deepStrictEqual(d.parseShowScreen(Buffer.from(SHOW, 'hex')), { screenId: 'minecraft:custom_form', formId: 7, instanceId: 2651851088 })
  assert.deepStrictEqual(d.parseCloseScreen(Buffer.from(CLOSE, 'hex')), { formId: 7 })
})
const state = new d.DduiState()
state.apply(d.parseDataStore(Buffer.from(STORE, 'hex')))
const prop = 'custom_form_data_2613961296'
const shaped = d.toForm({ screenId: 'minecraft:custom_form', formId: 1, instanceId: 2613961296 }, state.props.get(prop).value)
ok('ふだんのメニューの形にする(題名・文・ボタン・押す場所)', () => {
  assert.strictEqual(state.propertyOf({ instanceId: 2613961296 }), prop)
  assert.strictEqual(cleanText(shaped.form.title), 'MegaEnchant')
  assert.deepStrictEqual(formButtons(shaped.form), ['⚔ MegaEnchant', '▣ MegaItem', '∞ UnlimitedStack', '⌖ RandomSpawn', '● MobCapture'])
  assert.ok(formContent(shaped.form).includes('mega.select_feature'))
  assert.deepStrictEqual(shaped.paths, ['layout[5].onClick', 'layout[6].onClick', 'layout[7].onClick', 'layout[8].onClick', 'layout[9].onClick'])
  assert.strictEqual(shaped.closePath, 'closeButton.onClick')
})
ok('ボタンを押す = onClick を 1 増やして書く(BDS が受け付けた形・場所の回数は 1, 2, …)', () => {
  const b = state.write(prop, 'layout[5].onClick', 1)
  assert.strictEqual(b.toString('hex'), 'cc02096d696e6563726166741b637573746f6d5f666f726d5f646174615f32363133393631323936116c61796f75745b355d2e6f6e436c69636b00000000000000f03f0100000001000000')
  assert.strictEqual(state.value(prop, 'layout[5].onClick'), 1)
  const b2 = state.write(prop, 'layout[5].onClick', 2)
  assert.strictEqual(b2.readUInt32LE(b2.length - 4), 2)
})
ok('画面を閉じた合図(番号は 4 バイト・理由は小文字)', () => {
  assert.strictEqual(d.encodeClosed(7).toString('hex'), 'd702070000000e636c69656e7463616e63656c6564')
})
ok('サーバーからの 1 か所だけの変更(update)も反映する', () => {
  const s = new d.DduiState()
  s.apply([{ kind: 'change', property: 'p', updateCount: 1, value: { layout: { 0: { label: 'a' } } } }])
  s.apply([{ kind: 'update', property: 'p', path: 'layout[0].label', value: 'b', updateCount: 1, pathUpdateCount: 4 }])
  assert.strictEqual(s.value('p', 'layout[0].label'), 'b')
  assert.strictEqual(s.write('p', 'layout[0].onClick', 1).readUInt32LE(0) >= 0, true)
})
ok('はい/いいえの画面(message_box)のボタン', () => {
  const f = d.toForm({ screenId: 'minecraft:message_box' }, { title: 'T', body: 'B', button1: { label: 'Yes', onClick: 0 }, button2: { label: 'No', onClick: 0, visible: true } })
  assert.deepStrictEqual(formButtons(f.form), ['Yes', 'No'])
  assert.deepStrictEqual(f.paths, ['button1.onClick', 'button2.onClick'])
})
ok('NPC の会話のボタン・閉じる', () => {
  assert.strictEqual(d.encodeNpcRequest(5n, 1, 2, 's').toString('hex'), '620501000201' + '73')
  assert.strictEqual(d.encodeNpcRequest(300, 2, 0, '').toString('hex'), '62ac02020000' + '00')
})
ok('__proto__ などで、ほかの物を書き換えられない', () => {
  const s = new d.DduiState()
  s.apply([{ kind: 'change', name: 'minecraft', property: 'p', updateCount: 1, value: Object.create(null) }])
  s.apply([{ kind: 'update', name: 'minecraft', property: 'p', path: '__proto__.visible', value: false, updateCount: 1, pathUpdateCount: 1 }])
  assert.strictEqual(({}).visible, undefined)
  assert.strictEqual(s.value('p', 'constructor'), undefined)
})
ok('短すぎるパケットは読まずにエラーにする', () => assert.throws(() => d.parseDataStore(Buffer.from(STORE.slice(0, 200), 'hex')), /short packet/))
ok('負の番号でも止まらない(符号なしで書く)', () => assert.ok(d.encodeNpcRequest(-1, 1, 0, '').length < 20))
ok('minecraft 以外の表は使わない', () => { const s = new d.DduiState(); s.apply([{ kind: 'change', name: 'other', property: 'custom_form_data_1', updateCount: 1, value: {} }]); assert.strictEqual(s.propertyOf({ screenId: 'minecraft:custom_form', instanceId: 1 }), null) })
ok('配列の length などは書き換えない・終わりのない数は読まない', () => {
  const o = Object.create(null); o.list = ['a', 'b']
  d.setPath(o, 'list.length', 0); d.setPath(o, 'list[5]', 'x'); d.setPath(o, 'list[1]', 'c')
  assert.deepStrictEqual([...o.list], ['a', 'c'])
  assert.throws(() => d.parseDataStore(Buffer.from('ca02' + '80'.repeat(10) + '00', 'hex')), /bad varint|short/)
})
console.log(`✅ 全部 OK(${n})`)
