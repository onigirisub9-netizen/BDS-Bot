// ============================================================
// 場所の決まり(プログラムは src/ の中、bot が書くファイルはいちばん上のフォルダ)
//
// ROOT: いちばん上のフォルダ(BOT_DATA_DIR で変えられる)。bot.conf・bots.json・ログ(<名前>.log)・記録(state-*.json・team/・auth/)、
//       アプリ用の設定(<名前>.inbox・autocmd-*.json など)、ui-lang はここに置く(前の版と同じ場所)
// ============================================================

const path = require('path')

const ROOT = path.join(__dirname, '..')
// bot が書くファイルの場所(テストでは一時フォルダにする: BOT_DATA_DIR)
const DATA_ROOT = process.env.BOT_DATA_DIR || ROOT

module.exports = {
  ROOT,
  DATA_ROOT,
  // bot が書くファイル(ログ・記録・設定)
  root: (...parts) => path.join(DATA_ROOT, ...parts),
  // 一緒に配るデータ(ブロックの番号表・設計図)
  data: (...parts) => path.join(ROOT, 'data', ...parts),
  blueprints: (...parts) => path.join(ROOT, 'blueprints', ...parts),
  // 管理画面と bot の通り道(<名前>.sock)。Windows ではファイルのソケットが使えないので、名前付きパイプにする
  ipc: name => process.platform === 'win32'
    ? `\\\\.\\pipe\\bdsbot-${Buffer.from(path.join(DATA_ROOT, name)).toString('hex').slice(-40)}`
    : unixSocket(name)
}

// ソケットの場所は 104 文字まで(iOS・macOS)。アプリの入れ物の中は長いので、その場所にいるときは名前だけにする
function unixSocket(name) {
  const full = path.join(DATA_ROOT, name)
  return full.length > 100 && process.cwd() === path.resolve(DATA_ROOT) ? name : full
}
