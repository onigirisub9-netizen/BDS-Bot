// 持ち主(コマンドを聞く相手・狙わない相手)の既定値
//   リポジトリには書かず、手元の owners.txt(git に入れない。1行に1人、または , 区切り)か、環境変数 OWNER・IGNORE で決める
//   アプリ(APK など)では管理画面の設定で書く
const fs = require('fs')
const path = require('path')
function defaultOwners() {
  for (const f of [path.join(__dirname, '..', '..', 'owners.txt'), require('../paths').root('owners.txt')]) {
    try { return fs.readFileSync(f, 'utf8').split(/[\n,]/).map(s => s.trim()).filter(s => s && !s.startsWith('#')).join(',') } catch (_) {}
  }
  return ''
}
module.exports = { defaultOwners }
