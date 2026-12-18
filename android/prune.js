// APK に入れる node_modules を小さくする: node android/prune.js <node_modules のコピー>
// - minecraft-data: Java 版のデータと、対応しない古い統合版(1.21.0 より前)のデータを消す
// - 使わないネイティブ部品(raknet-node・raknet-native のほかの OS 用)や型定義・説明などを消す
const fs = require('fs')
const path = require('path')

// 開発だけで使う部品(難読化の道具など)は入れない: npm が「本番で使う」と言う物だけ残す(node_modules の直下)
if (require('fs').lstatSync(process.argv[2]).isSymbolicLink() || require('fs').realpathSync(process.argv[2]) === require('path').join(require('fs').realpathSync(require('path').join(__dirname, '..')), 'node_modules')) {
  console.error('❌ prune.js: 渡されたのは元の node_modules(かそのリンク)です。写した物を渡してください')
  process.exit(1)
}
;(function dropDevOnly(nm) {
  let keep
  try {
    const out = require('child_process').execSync('npm ls --omit=dev --all --parseable', { cwd: require('path').join(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })
    keep = new Set(out.split('\n').map(l => l.split(/[\\/]node_modules[\\/]/)[1]).filter(Boolean).map(p => p.split(/[\\/]/).slice(0, p.startsWith('@') ? 2 : 1).join('/')))
  } catch (e) { const s = String(e.stdout || ''); if (!s) return; keep = new Set(s.split('\n').map(l => l.split(/[\\/]node_modules[\\/]/)[1]).filter(Boolean).map(p => p.split(/[\\/]/).slice(0, p.startsWith('@') ? 2 : 1).join('/'))) }
  if (!keep || keep.size < 5) return
  let n = 0
  for (const name of require('fs').readdirSync(nm)) {
    if (name.startsWith('.')) continue
    const subs = name.startsWith('@') ? require('fs').readdirSync(require('path').join(nm, name)).map(s => name + '/' + s) : [name]
    for (const p of subs) if (!keep.has(p)) { require('fs').rmSync(require('path').join(nm, p), { recursive: true, force: true }); n++ }
  }
  // (中身が全部外れた @名前 のフォルダも消す)
  for (const name of require('fs').readdirSync(nm)) if (name.startsWith('@') && require('fs').readdirSync(require('path').join(nm, name)).length === 0) require('fs').rmdirSync(require('path').join(nm, name))
  if (n) console.log('  開発用の部品を外した: ' + n + ' 個')
})(process.argv[2])

const { OLDEST: minVersion } = require('../src/core/version')

const NM = path.resolve(process.argv[2])
const rm = p => fs.rmSync(p, { recursive: true, force: true })

const MD = path.join(NM, 'minecraft-data')
const DATA = path.join(MD, 'minecraft-data/data')
const src = fs.readFileSync(path.join(MD, 'data.js'), 'utf8')
const bedrock = src.slice(src.indexOf("'bedrock': {"))
const cmp = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0)
  return 0
}
// 対応する版が使うフォルダ(古い版や Java 版のフォルダを共有していることがある)
const keep = new Set(['bedrock/common', 'pc/common'])
const re = /\n {4}'([0-9.]+)': \{([\s\S]*?)\n {4}\}/g
let m
while ((m = re.exec(bedrock))) {
  if (cmp(m[1], minVersion) < 0) continue
  for (const r of m[2].matchAll(/data\/((?:bedrock|pc)\/[^/]+)\//g)) keep.add(r[1])
}
// 自作サーバー(mcserver)の Java 版の受け口が使う版(mcserver/src/java/mappings.js の JAVA_VERSION)
{
  const pcSrc = src.slice(src.indexOf("'pc': {"), src.indexOf("'bedrock': {") > src.indexOf("'pc': {") ? src.indexOf("'bedrock': {") : undefined)
  // (JAVA_VERSIONS = ['26.3', '26.1'] の全部。26.3 は data/protocol/pc_26.3 にあり、足りない物は 26.1 を使うので、26.1 も残す)
  const mapSrc = fs.readFileSync(path.join(__dirname, '..', 'mcserver', 'src', 'java', 'mappings.js'), 'utf8')
  const javaVersions = new Set(((mapSrc.match(/JAVA_VERSIONS = \[([^\]]+)\]/) || [])[1] || (mapSrc.match(/JAVA_VERSION = '([^']+)'/) || [])[1] || '').match(/[0-9][0-9.]*/g) || [])
  const pcRe = /\n {4}'([^']+)': \{([\s\S]*?)\n {4}\}/g
  let pm
  while ((pm = pcRe.exec(pcSrc))) {
    if (!javaVersions.has(pm[1])) continue
    for (const r of pm[2].matchAll(/data\/((?:bedrock|pc)\/[^/]+)\//g)) keep.add(r[1])
  }
}
for (const edition of ['bedrock', 'pc']) {
  for (const d of fs.readdirSync(path.join(DATA, edition))) if (!keep.has(`${edition}/${d}`)) rm(path.join(DATA, edition, d))
}
for (const d of ['doc', 'test', 'example.js', 'bin']) rm(path.join(MD, d))

for (const d of ['raknet-node', 'typescript']) rm(path.join(NM, d))
// raknet-native(本物の RakNet): 読み込む JS は残し、元のプログラム・ほかの OS の部品は消す。
// Android は native/prebuilds の自前の部品を使う。Windows 版は PRUNE_KEEP_RAKNET=win32 で Windows の部品を残す
{
  const RN = path.join(NM, 'raknet-native')
  for (const d of ['raknet', 'src', 'test', 'CMakeLists.txt']) rm(path.join(RN, d))
  const keep = process.env.PRUNE_KEEP_RAKNET
  try { for (const d of fs.readdirSync(path.join(RN, 'prebuilds'))) if (!keep || !d.startsWith(keep)) rm(path.join(RN, 'prebuilds', d)) } catch (_) {}
}

;(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (/^(\.github|docs?|examples?|__tests__|coverage)$/.test(e.name)) rm(p)
      else walk(p)
    } else if (/\.(d\.ts|map|md|markdown|ts)$/i.test(e.name) && !/^README/i.test(e.name) || /\.d\.ts$/.test(e.name)) {
      rm(p)
    }
  }
})(NM)
console.log('残した統合版データ:', [...keep].sort().join(' '))