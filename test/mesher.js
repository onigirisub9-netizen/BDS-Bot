// レンダリング(メッシュ作り)の核を、C++ のテスト(test/mesher.cpp)でまとめて確かめる。
// C++ コンパイラ(c++/g++/clang++)があるときだけ動く。無ければ飛ばす(落とさない)。
//   node test/mesher.js
const { execFileSync, spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

function findCompiler() {
  for (const cc of ['c++', 'g++', 'clang++']) {
    try { if (spawnSync(cc, ['--version']).status === 0) return cc } catch (_) {}
  }
  return null
}

const cc = findCompiler()
if (!cc) {
  console.log('⏭️  レンダリング: C++ コンパイラが無いので飛ばす')
  process.exit(0)
}

const src = path.join(__dirname, 'mesher.cpp')
const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-')), 'meshtest')
try {
  execFileSync(cc, ['-std=c++17', '-O2', src, '-o', bin], { stdio: ['ignore', 'ignore', 'inherit'] })
  const out = execFileSync(bin, { encoding: 'utf8' })
  process.stdout.write(out)
  if (/NG /.test(out) || !/レンダリング OK/.test(out)) { console.error('❌ レンダリングのテストに失敗'); process.exit(1) }
} finally {
  try { fs.rmSync(path.dirname(bin), { recursive: true, force: true }) } catch (_) {}
}
