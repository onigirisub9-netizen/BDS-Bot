// iPad・iPhone(IPA)の node の入り口(アプリの NodeRunner.m が、この node_start で動かす)
// アプリの中(バンドル)は書き込めないので、bot が書くファイルは「書類」(Documents)に置く。「ファイル」アプリから見える
// 1つのアプリに node は1つだけなので、bot は同じ node の中のスレッド(worker)で動かす
const dataDir = process.argv[2]
process.env.BOT_DATA_DIR = dataDir
process.env.BOT_WORKERS = '1'
// ソケット(視点の通り道)の場所を短くするため、書類のフォルダで動く(paths.js)
process.chdir(dataDir)
require('./web.js')
