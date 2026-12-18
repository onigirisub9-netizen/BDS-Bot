// ============================================================
// /proc の読み方(Linux)。bdsPid()(src/web/server.js)が使う
// ============================================================

// /proc/<pid>/stat の状態が Z(ゾンビ)・X(終了中)か。
// 形: "123 (名前) S 1 ..."。名前に ( ) が入ることがあるので、最後の ) の後ろの 1 文字を見る
function isZombie(statText) {
  const text = String(statText)
  const close = text.lastIndexOf(')')
  if (close < 0) return false
  const state = text.slice(close + 2, close + 3)
  return state === 'Z' || state === 'X'
}

module.exports = { isZombie }
