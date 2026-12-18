// サーバーのメニュー(フォーム)の文字を、人が読める形にする(src/core/forms.js)
const assert = require('assert')
const { cleanText, formButtons, formContent, toText } = require('../src/core/forms')
let n = 0
const ok = (name, fn) => { fn(); n++; console.log('✅ ' + name) }

ok('ふつうの文字はそのまま(色の印は消す)', () => assert.strictEqual(cleanText('§aこんにちは'), 'こんにちは'))
ok('rawtext の text をつなぐ(アドオンのメニュー)', () => assert.strictEqual(toText({ rawtext: [{ text: 'AI ' }, { text: 'Players' }] }), 'AI Players'))
ok('translate は辞書がないのでキーと with を出す', () => assert.strictEqual(toText({ rawtext: [{ translate: 'gm1.players', with: ['3'] }] }), 'gm1.players(3)'))
ok('with が rawtext の形でも読む', () => assert.strictEqual(toText({ translate: 'a.b', with: { rawtext: [{ text: 'x' }] } }), 'a.b(x)'))
ok('JSON の文字で届いた rawtext も読む', () => assert.strictEqual(toText('{"rawtext":[{"text":"Close"}]}'), 'Close'))
ok('[object Object] にならない(題名・ボタン・文)', () => {
  const form = { type: 'form', title: { rawtext: [{ translate: 'home.title' }] }, content: { rawtext: [{ text: '説明' }] }, buttons: [{ text: { rawtext: [{ text: '§aはい' }] } }, { text: 'TurboDog' }] }
  const all = [cleanText(form.title), formContent(form), ...formButtons(form)].join(' ')
  assert.ok(!all.includes('[object Object]'), all)
  assert.deepStrictEqual(formButtons(form), ['はい', 'TurboDog'])
  assert.strictEqual(formContent(form), '説明')
})
ok('新しい版の elements(ボタンだけ数える)も rawtext を読む', () => {
  const form = { type: 'form', title: 't', elements: [{ type: 'label', text: { rawtext: [{ text: 'L' }] } }, { type: 'button', text: { rawtext: [{ text: 'B1' }] } }] }
  assert.deepStrictEqual(formButtons(form), ['B1'])
  assert.strictEqual(formContent(form), 'L')
})
ok('modal のボタンも rawtext を読む', () => assert.deepStrictEqual(formButtons({ type: 'modal', button1: { rawtext: [{ text: 'はい' }] }, button2: 'いいえ' }), ['はい', 'いいえ']))
ok('JSON の文字が text・translate だけの形でも読む', () => { assert.strictEqual(toText('{"text":"Hi"}'), 'Hi'); assert.strictEqual(toText('{"translate":"a.b"}'), 'a.b'); assert.strictEqual(toText('{"x":1}'), '{"x":1}') })
ok('elements に空(null)が混ざっても落ちない', () => { const f = { type: 'form', elements: [null, { type: 'button', text: 'B' }, { type: 'label', text: 'L' }] }; assert.deepStrictEqual(formButtons(f), ['B']); assert.strictEqual(formContent(f), 'L') })
console.log(`✅ 全部 OK(${n})`)
