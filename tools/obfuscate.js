#!/usr/bin/env node
// 配布物(APK・Windows・Linux)に入れる自分の JavaScript を読みにくくする: node tools/obfuscate.js <配布物の app のフォルダ>
//   その場で書きかえる。GitHub のソースには使わない
//   強さ: 自作サーバー(mcserver/。アドオン・スクリプトの仕組みもここ)は高め、bot の本体(src/ など)は中くらい
//   (改造されにくくするため。処理の流れの組みかえ・ダミーのコード・文字列の隠しを使う。少し重くなる)
//   対象: bot.js・web.js・src/(画面のファイル src/web/public は除く)・mcserver/。node_modules・試験・道具は対象外
// (守り: 行き先を必ず指定させる。本物のソースのフォルダ(.git がある所)では動かない。
//  2026-12-08 に、行き先なしで動かして本物のソースを書きかえてしまったため)
if (!process.argv[2]) { console.error('❌ 配布物のフォルダを指定してください(本物のソースには使えません)'); process.exit(1) }
{
  const _t = require('path').resolve(process.argv[2])
  const _root = require('path').resolve(__dirname, '..')
  let _d = _t
  // (git の中なら、配布物を作る作業用のフォルダ(android/build など)の中だけ許す)
  while (true) {
    if (require('fs').existsSync(require('path').join(_d, '.git'))) {
      const _rel = require('path').relative(_d, _t).split(require('path').sep).join('/')
      if (!/^(android|linux|windows|termux|ios)\/build\/./.test(_rel)) { console.error('❌ ' + _t + ' は本物のソース(git の中)なので、書きかえません'); process.exit(1) }
      break
    }
    const _p = require('path').dirname(_d); if (_p === _d) break; _d = _p
  }
}

const fs = require('fs')
const path = require('path')
const JavaScriptObfuscator = require('javascript-obfuscator')

const dir = path.resolve(process.argv[2] || '.')
const OPTIONS = {
  target: 'node',
  compact: true,
  simplify: true,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  renameProperties: false, // (通信のパケットの名前・JSON の名前は変えない)
  transformObjectKeys: false,
  stringArray: true,
  stringArrayThreshold: 0.6,
  stringArrayEncoding: [],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  splitStrings: false,
  controlFlowFlattening: false, // (重くなる)
  deadCodeInjection: false,
  selfDefending: false, // (整形されると止まる仕組みは、こわれやすいので使わない)
  debugProtection: false,
  disableConsoleOutput: false,
  numbersToExpressions: false,
  unicodeEscapeSequence: false,
  log: false,
}
// 速さが大事な所(毎 tick・地形・チャンク・通信): 名前の置きかえと文字列の隠しだけ(重い隠し方は遅くなるので使わない)
const FAST = { ...OPTIONS, stringArrayThreshold: 0.75 }
// 中くらい(bot の本体): 文字列を base64 で隠す・細かく分ける・ダミーのコードを少し
const MEDIUM = { ...OPTIONS, stringArrayThreshold: 0.85, stringArrayEncoding: ['base64'], splitStrings: true, splitStringsChunkLength: 10, deadCodeInjection: true, deadCodeInjectionThreshold: 0.1, stringArrayWrappersCount: 2, stringArrayWrappersType: 'function' }
// 高め(スクリプトの仕組み・アドオン・プラグイン・コマンド・設定・サーバー本体): 処理の流れの組みかえも入れる
const HIGH = { ...MEDIUM, controlFlowFlattening: true, controlFlowFlatteningThreshold: 0.5, deadCodeInjectionThreshold: 0.2, splitStringsChunkLength: 6, numbersToExpressions: true, stringArrayCallsTransform: true }
// 管理画面(ブラウザで動く): 名前は変えずに、文字列を隠して処理の流れも少し組みかえる
const BROWSER = { ...MEDIUM, target: 'browser', renameGlobals: false, controlFlowFlattening: true, controlFlowFlatteningThreshold: 0.3 }
const HOT = /^mcserver\/src\/(generator|chunk|world|registry|mobs|player|inventory|raknet|nether-http|zip)\.js$|^mcserver\/src\/java\//
const levelFor = (rel, size) => (/^src\/web\/public\//.test(rel) ? BROWSER : HOT.test(rel) ? FAST : /^mcserver\//.test(rel) && size < 200 * 1024 ? HIGH : MEDIUM)

function list(d, out = []) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n)
    const rel = path.relative(dir, p).split(path.sep).join('/')
    if (/^(node_modules|test|tools|android|windows|linux|ios|termux|addon|servers|docs)(\/|$)/.test(rel)) continue
    const st = fs.statSync(p)
    if (st.isDirectory()) list(p, out)
    else if (/\.(js|html)$/.test(n) && !/\.min\.js$/.test(n) && (/^(src|mcserver)\//.test(rel) || /^(bot|web)\.js$/.test(rel))) out.push(p) // (jszip.min.js など、すでに縮めた第三者ライブラリは触らない)
  }
  return out
}

let n = 0, before = 0, after = 0
for (const f of list(dir)) {
  const src = fs.readFileSync(f, 'utf8')
  // 管理画面の HTML: 中の <script> だけを読みにくくする(画面のボタンから呼ぶ名前は変えない)
  if (/\.html$/.test(f)) {
    const html = src.replace(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g, (all, attrs, code) => {
      if (!code.trim() || /type=["']?(application\/json|text\/template)/.test(attrs)) return all
      const ob = JavaScriptObfuscator.obfuscate(code, { ...BROWSER, inputFileName: path.basename(f) }).getObfuscatedCode()
      return '<script' + attrs + '>' + ob + '</script>'
    })
    fs.writeFileSync(f, html)
    n++; before += src.length; after += html.length
    continue
  }
  const shebang = src.startsWith('#!') ? src.slice(0, src.indexOf('\n') + 1) : ''
  const rel = path.relative(dir, f).split(path.sep).join('/')
  const code = JavaScriptObfuscator.obfuscate(src.slice(shebang.length), { ...levelFor(rel, src.length), inputFileName: path.basename(f) }).getObfuscatedCode()
  fs.writeFileSync(f, shebang + code)
  n++; before += src.length; after += code.length
}
console.log('難読化: ' + n + ' ファイル(' + Math.round(before / 1024) + 'KB → ' + Math.round(after / 1024) + 'KB)')
