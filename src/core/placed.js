// 人が置いた丸太を覚える(自然の木と見分けて、切らないように。survival.js の isTreeLog が使う)
// 苗木が育つときも丸太が現れるが、そのときは葉もまとめて現れるので、あとで葉の数で見分ける
function notePlaced(world, x, y, z, before, after) {
  const isLog = n => /_(log|stem)$/.test(n) && !n.startsWith('stripped_')
  const now = Date.now()
  if (!world.placedLogs) world.placedLogs = new Map()
  if (isLog(after) && !isLog(before)) world.placedLogs.set(`${x},${y},${z}`, now)
  else if (!isLog(after)) world.placedLogs.delete(`${x},${y},${z}`)
  if (/leaves/.test(after) && !/leaves/.test(before)) {
    world.leafUpdates = (world.leafUpdates || []).filter(l => now - l.at < 2000)
    world.leafUpdates.push({ x, y, z, at: now })
    // 葉が一度に3つ以上現れた: そばの、今しがた現れた丸太は、苗木が育った木(人が置いたのではない)
    if (world.leafUpdates.length >= 3) {
      for (const [key, at] of world.placedLogs) {
        if (now - at > 2000) continue
        const [lx, , lz] = key.split(',').map(Number)
        if (world.leafUpdates.filter(l => Math.abs(l.x - lx) <= 4 && Math.abs(l.z - lz) <= 4).length >= 3) world.placedLogs.delete(key)
      }
    }
  }
}

module.exports = { notePlaced }
