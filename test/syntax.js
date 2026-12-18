// すべての .js が読み込める(文法の間違いがない)か調べる
//   node test/syntax.js
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
// いちばん上と src/・test/・tools/ の中(src はフォルダの奥まで)
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'public' ? [] : walk(path.join(dir, e.name))) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : [])
const files = [
  ...fs.readdirSync(root).filter(f => f.endsWith('.js')).map(f => path.join(root, f)),
  ...['src', 'test', 'tools'].flatMap(d => walk(path.join(root, d)))
]
let bad = 0
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch (e) {
    bad++
    console.log('❌', path.relative(root, file), String(e.stderr).split('\n').slice(0, 5).join('\n'))
  }
}
// 管理画面(src/web/public)の .js と、.html の中に直接書いたスクリプトも、ブラウザに渡す前に文法を確かめる
// (読むだけで動かさない。index.html の ] が1つ多くて、画面が「読み込み中…」のまま何も動かなかったことがある)
const vm = require('vm')
const pub = path.join(root, 'src', 'web', 'public')
let pages = 0
for (const name of fs.readdirSync(pub)) {
  const file = path.join(pub, name)
  const sources = name.endsWith('.js') ? [fs.readFileSync(file, 'utf8')]
    : name.endsWith('.html') ? [...fs.readFileSync(file, 'utf8').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1])
      : []
  sources.forEach((src, i) => {
    pages++
    try {
      new vm.Script(src, { filename: `${name}#${i}` })
    } catch (e) {
      bad++
      console.log('❌', path.relative(root, file), `(${i + 1}個目のスクリプト)`, e.message, String(e.stack).split('\n')[0])
    }
  })
}
console.log(bad ? `❌ ${bad} 個のファイルに間違い` : `✅ ${files.length} 個のファイル・画面のスクリプト ${pages} 個 OK`)
process.exit(bad ? 1 : 0)
