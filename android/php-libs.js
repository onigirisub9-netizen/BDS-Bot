// Termux の PHP を APK に入れる形にする: node android/php-libs.js <広げた .deb の root> <出力の lib フォルダ>
//   php 本体 -> libphp.so、使うライブラリ -> libphp_<名前>.so(Android の lib フォルダは lib*.so しか入れられない)
//   ライブラリは、広げた .deb の中か、Termux に入っている物から探す。Android にある物(libc など)はそのまま
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const [root, out] = process.argv.slice(2)
const T = process.env.TERMUX_PREFIX || '/data/data/com.termux/files/usr'
const SYSTEM = new Set(['libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libandroid.so', 'libz.so', 'libEGL.so', 'libGLESv2.so'])
// node と同じ物は、APK の中の node 用の名前を使う(android/build.sh の NAMES と合わせる)
const ICU = process.env.NODE_ICU || ''
const SSL = process.env.NODE_SSL || '3'
const NODE_LIBS = { 'libc++_shared.so': 'libc++_shared.so', 'libz.so.1': 'libnode_z.so', ['libcrypto.so.' + SSL]: 'libnode_crypto.so', ['libssl.so.' + SSL]: 'libnode_ssl.so',
  'libsqlite3.so': 'libnode_sqlite3.so', 'libffi.so': 'libnode_ffi.so',
  ['libicuuc.so.' + ICU]: 'libnode_icuuc.so', ['libicui18n.so.' + ICU]: 'libnode_icui18n.so', ['libicudata.so.' + ICU]: 'libnode_icudata.so' }
const SHARED = new Set(Object.keys(NODE_LIBS))
const needed = f => execFileSync('readelf', ['-d', f], { encoding: 'utf8' }).split('\n').map(l => /\(NEEDED\).*\[(.+)\]/.exec(l)).filter(Boolean).map(m => m[1])
const find = lib => [path.join(root, T, 'lib', lib), path.join(T, 'lib', lib)].find(p => fs.existsSync(p))
const newName = lib => SHARED.has(lib) ? NODE_LIBS[lib] : 'libphp_' + lib.replace(/^lib/, '').replace(/\.so.*$/, '').replace(/[^A-Za-z0-9_]/g, '_') + '.so'

fs.mkdirSync(out, { recursive: true })
const map = new Map()
const todo = [['php', path.join(root, T, 'bin', 'php')]]
while (todo.length) {
  const [lib, src] = todo.pop()
  if (map.has(lib)) continue
  const dst = lib === 'php' ? 'libphp.so' : newName(lib)
  map.set(lib, dst)
  if (!SHARED.has(lib)) fs.copyFileSync(fs.realpathSync(src), path.join(out, dst))
  if (SHARED.has(lib)) continue // (node の物の中身は node 側で直してある)
  for (const n of needed(src)) {
    if (SYSTEM.has(n) || map.has(n)) continue
    const p = find(n)
    if (!p) throw new Error('見つからない: ' + n)
    todo.push([n, p])
  }
}
for (const [lib, dst] of map) {
  if (SHARED.has(lib)) continue
  const f = path.join(out, dst)
  fs.chmodSync(f, 0o755)
  const args = ['--remove-rpath']
  if (lib !== 'php') args.push('--set-soname', dst)
  for (const n of needed(f)) if (map.has(n) && map.get(n) !== n) args.push('--replace-needed', n, map.get(n))
  execFileSync('patchelf', [...args, f])
}
console.log([...map.values()].join(' '))
