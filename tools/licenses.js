#!/usr/bin/env node
// 配布物に入れる部品(node_modules の本番で使う物)のライセンスを1つのファイルにまとめる
//   node tools/licenses.js <出力ファイル>   (出力しないで、ライセンスの種類ごとの数だけ見る: node tools/licenses.js)
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const ROOT = path.join(__dirname, '..')
let out = ''
try { out = execSync('npm ls --omit=dev --all --parseable', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }) } catch (e) { out = String(e.stdout || '') }
const dirs = [...new Set(out.split('\n').filter(l => l.includes('node_modules')))]
const pkgs = []
for (const d of dirs) {
  let pj
  try { pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')) } catch (_) { continue }
  const lic = typeof pj.license === 'string' ? pj.license : (pj.license && pj.license.type) || (Array.isArray(pj.licenses) ? pj.licenses.map(l => l.type || l).join(' OR ') : 'UNKNOWN')
  const file = fs.readdirSync(d).find(n => /^(licen[sc]e|copying)(\.|$)/i.test(n))
  pkgs.push({ name: pj.name, version: pj.version, license: lic, text: file ? fs.readFileSync(path.join(d, file), 'utf8') : '' })
}
pkgs.sort((a, b) => a.name.localeCompare(b.name))
const counts = {}
for (const p of pkgs) counts[p.license] = (counts[p.license] || 0) + 1
if (!process.argv[2]) { console.log(pkgs.length + ' 個'); console.log(counts); for (const p of pkgs) if (!/^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|BlueOak-1\.0\.0|CC0-1\.0|Unlicense|Python-2\.0|\(MIT OR CC0-1\.0\)|MIT-0)$/.test(p.license)) console.log('  確かめる: ' + p.name + ' ' + p.license); process.exit(0) }
const body = pkgs.map(p => '='.repeat(70) + '\n' + p.name + ' ' + p.version + ' (' + p.license + ')\n' + '='.repeat(70) + '\n' + (p.text.trim() || '(ライセンスの文はパッケージに入っていません。ライセンス: ' + p.license + ')') + '\n').join('\n')
fs.writeFileSync(process.argv[2], 'BDS Bot が配布物に入れている node の部品のライセンス(' + pkgs.length + ' 個)\n\n' + body)
console.log('ライセンスの一覧: ' + pkgs.length + ' 個 → ' + process.argv[2])
