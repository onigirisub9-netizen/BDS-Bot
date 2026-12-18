#!/usr/bin/env node
// 配布物に、動かすのに要らない物(ソース・試験・道具・説明のメモ)を入れない: node tools/strip-app.js <配布物の app のフォルダ>
//   その場で消す。ソースはこの端末の外に出さない決まりなので、配布物には動かすのに要る物だけを残す
//   PHP(自作 PMMP)はそのまま動かす作りなので、コメントと空白を消す(php があれば)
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
const { execFileSync } = require('child_process')

const dir = path.resolve(process.argv[2] || '.')
const rm = p => fs.rmSync(path.join(dir, p), { recursive: true, force: true })
const exists = p => fs.existsSync(path.join(dir, p))

for (const p of ['test', 'tools', 'docs', 'termux', 'ios', 'addon', 'linux', 'windows', 'android', '.github', 'ARCHITECTURE.md', 'CHANGELOG.md', 'ROADMAP.md', 'cpvp.js', 'supply-watch.sh', 'servers/README.md',
  'servers/nukkit/src', 'servers/nukkit/test', 'servers/nukkit/build.sh', 'servers/nukkit/README.md', 'servers/nukkit/example-plugin',
  'servers/pmmp/test', 'servers/pmmp/README.md', 'servers/pmmp/example-plugin', 'mcserver/README.md', 'state-backup']) rm(p)
// C++ のソースは外して、作った部品(prebuilds)だけ残す
if (exists('native')) for (const n of fs.readdirSync(path.join(dir, 'native'))) if (n !== 'prebuilds') rm('native/' + n)
// 自作 Nukkit: jar 以外(作るときの途中の物)を外す
if (exists('servers/nukkit/build')) for (const n of fs.readdirSync(path.join(dir, 'servers/nukkit/build'))) if (!/\.jar$/.test(n)) rm('servers/nukkit/build/' + n)
// PHP: コメントと空白を消す
let php = 0
const hasPhp = (() => { try { execFileSync('php', ['-v'], { stdio: 'ignore' }); return true } catch (_) { return false } })()
const walk = d => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.php$/.test(e.name) && hasPhp) {
      const out = execFileSync('php', ['-n', '-w', p], { maxBuffer: 64 << 20 })
      if (out.length) { fs.writeFileSync(p, out); php++ }
    } else if (/\.(md|markdown)$/i.test(e.name) && !/^(README\.md|LICENSE|THIRD_PARTY_NOTICES\.md)$/.test(e.name) && !p.includes('node_modules')) fs.rmSync(p)
  }
}
if (exists('servers/pmmp')) walk(path.join(dir, 'servers/pmmp'))
console.log('配布物から要らない物を外しました' + (php ? '(PHP ' + php + ' ファイルのコメントと空白も消しました)' : hasPhp ? '' : '(php が無いので PHP はそのまま)'))
