// ============================================================
// 管理画面の URL から来る bot 名の検査(パストラバーサルを防ぐ)
//
// URL の /api/bots/<名前>/… の <名前> は、利用者が自由に書ける。%2F(/)や ..%2F を入れると、
// bot のフォルダの外(データのいちばん上など)を指すことができ、そこで消す・書く操作が起きてしまう。
// だから、bot 名を使う前に必ずここを通す:
//   - 形は英数字と _ だけ・1〜16 文字(bot を作るときと同じ決まり)
//   - %エンコードが壊れている(decodeURIComponent が投げる)ものは 400 にする(サーバーを落とさない)
// ============================================================

const path = require('path')

const NAME_RE = /^[A-Za-z0-9_]{1,16}$/

// URL の区切り 1 つ(%エンコードのまま)を bot 名にする。だめなら null
function botNameFromSegment(segment) {
  if (typeof segment !== 'string') return null
  let name
  try { name = decodeURIComponent(segment) } catch (_) { return null }
  return NAME_RE.test(name) ? name : null
}

// base の中の rel の場所。base の外に出るもの・base そのものは null(念のため二重に確かめる)
// (startsWith(root + '/') だと、base が / のとき '//' と比べてしまい、中なのに null になる)
function insideDir(base, ...rel) {
  const root = path.resolve(base)
  const full = path.resolve(root, ...rel)
  const r = path.relative(root, full)
  if (!r || path.isAbsolute(r) || r.split(path.sep)[0] === '..') return null
  return full
}

module.exports = { NAME_RE, botNameFromSegment, insideDir }
