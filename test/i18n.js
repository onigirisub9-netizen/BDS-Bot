// 画面の言葉: 4言語とも同じキーがそろっているか・差し込む値の名前が同じか・画面で使っているキーが全部あるか
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ctx = { navigator: { language: 'ja-JP' }, localStorage: { getItem: () => null, setItem: () => {} }, document: {} }
vm.createContext(ctx)
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/web/public/i18n.js'), 'utf8') + ';this.I18N = I18N; this.t = t; this.errorText = errorText', ctx)
const { I18N } = ctx
const keys = Object.keys(I18N.ja).sort()
const vars = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join()

for (const lang of Object.keys(I18N)) {
  assert.deepStrictEqual(Object.keys(I18N[lang]).sort(), keys, `${lang} のキーが日本語とちがう`)
  for (const k of keys) assert.strictEqual(vars(I18N[lang][k]), vars(I18N.ja[k]), `${lang}.${k} の差し込む値がちがう`)
}
console.log(`✅ ${Object.keys(I18N).length} 言語 × ${keys.length} 個の言葉がそろっている`)

// 画面(HTML)で使っているキーが、全部ある
const used = new Set()
for (const f of ['index.html', 'chat.html']) {
  const html = fs.readFileSync(path.join(__dirname, '../src/web/public', f), 'utf8')
  for (const m of html.matchAll(/data-i18n(?:-ph|-title|-html)?="([^"]+)"/g)) used.add(m[1])
  for (const m of html.matchAll(/\bt\('([^']+)'/g)) used.add(m[1])
}
const missing = [...used].filter(k => !(k in I18N.ja) && !k.startsWith('err.') && !['mode.', 'modeHelp.', 'beh.', 'ph.', 'srvMenu.'].includes(k))
assert.deepStrictEqual(missing, [], `ない言葉: ${missing.join(', ')}`)
console.log(`✅ 画面で使っている ${used.size} 個の言葉が全部ある`)

assert.strictEqual(ctx.t('newer', { n: 3 }), '↓ 新しい行(3)')
assert.strictEqual(ctx.errorText({ error: 'x', code: 'notRunning', name: 'A' }), 'A は動いていません(起動してから送ってください)')
assert.strictEqual(ctx.errorText({ error: 'そのまま' }), 'そのまま')
console.log('✅ 言葉の差し込み・エラーの訳 OK')

// bot の言葉(lang.js): 4言語ともキーと差し込む値がそろっている・サバイバルの作業の名前が全部訳せる
const lang = require('../src/i18n/lang')
const botKeys = Object.keys(lang.WORDS.ja).sort()
for (const l of lang.SUPPORTED) {
  assert.deepStrictEqual(Object.keys(lang.WORDS[l]).sort(), botKeys, `bot の言葉 ${l} のキーがちがう`)
  for (const k of botKeys) assert.strictEqual(vars(lang.WORDS[l][k]), vars(lang.WORDS.ja[k]), `bot の言葉 ${l}.${k} の差し込む値がちがう`)
}
console.log(`✅ bot の言葉 ${lang.SUPPORTED.length} 言語 × ${botKeys.length} 個がそろっている`)

const survival = fs.readFileSync(path.join(__dirname, '../src/core/survival.js'), 'utf8')
const labels = [...survival.matchAll(/label: '([^']+)'/g)].map(m => m[1])
const templated = [...survival.matchAll(/label: `([^`]+)`/g)].map(m => m[1].replace(/\$\{[^}]+\}/g, '7'))
process.env.BOT_LANG_FIXED = 'en'
const untranslated = [...labels, ...templated].filter(l => lang.translateTask(l) === l || /[ぁ-んァ-ン一-龥]/.test(lang.translateTask(l)))
process.env.BOT_LANG_FIXED = 'ja'
assert.deepStrictEqual(untranslated, [], `訳のない作業: ${untranslated.join(' / ')}`)
assert.strictEqual(lang.translateTask('木を集める'), '木を集める') // 日本語のときはそのまま
console.log(`✅ サバイバルの作業 ${labels.length + templated.length} 個が全部訳せる`)
