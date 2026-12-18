// ============================================================
// セレクタ(@a @p @r @s @e と、その [ ] の条件)とプレイヤー名を、bot が知っている相手に変える
//
//   @a すべてのプレイヤー   @p いちばん近いプレイヤー   @r ランダムなプレイヤー1人   @s 自分   @e すべての相手(mob も)
//   [ ] の条件: name=名前(!名前 で除く) type=種類(minecraft: は省略可。!種類 で除く) r= / distance=..半径 / 最小.. / 最小..最大
//              c= / limit=数  x= y= z=(どこから測るか。~ は bot の位置から)
//   それ以外: プレイヤー名(空白を含む名前は "…" でくくる)
//
// bot に見えている(位置が届いている)相手は entity で返す。見えていないがオンラインのプレイヤーは { name } だけで返す
// (/tell など、位置がいらないコマンド用。onlyVisible なら返さない)
// ============================================================

const plain = s => String(s || '').replace(/^minecraft:/, '').toLowerCase()
const nameKey = s => String(s || '').replace(/^[.*]/, '').replace(/_/g, ' ').toLowerCase()

function parseArgs(text) {
  const out = []
  for (const part of String(text || '').split(',')) {
    const m = /^\s*([a-z_]+)\s*=\s*(!?)\s*(.*?)\s*$/i.exec(part)
    if (m) out.push({ key: m[1].toLowerCase(), not: m[2] === '!', value: m[3].replace(/^"|"$/g, '') })
  }
  return out
}

// "5" / "..5" / "2.." / "2..5" → [最小, 最大]
function range(text) {
  text = String(text)
  const at = text.indexOf('..')
  const num = t => (t === '' ? null : Number(t))
  if (at < 0) return Number.isFinite(num(text)) ? [0, num(text)] : null
  const lo = num(text.slice(0, at)) ?? 0
  const hi = num(text.slice(at + 2)) ?? Infinity
  return Number.isNaN(lo) || Number.isNaN(hi) ? null : [lo, hi]
}

// 書き方として正しいか(コマンドの引数の型を調べるとき)
function isSelector(text) {
  return /^@[aeprs](\[.*\])?$/.test(String(text)) || /^[^@\s{}][^\s{}]*$/.test(String(text)) || /^"[^"]+"$/.test(String(text))
}

// bot: { pos, entities, online, username }。players: プレイヤーだけ(selector-player)
function resolve(bot, text, { players = false, onlyVisible = false } = {}) {
  text = String(text || '').trim().replace(/^"|"$/g, '')
  const m = /^@([aeprs])(?:\[(.*)\])?$/.exec(text)
  const all = [...bot.entities.values()].filter(e => !e.deadAt || Date.now() - e.deadAt > 3000)
  const self = { name: bot.username, pos: bot.pos, type: 'player', self: true }
  if (!m) {
    const key = nameKey(text)
    const seen = all.find(e => e.type === 'player' && nameKey(e.name) === key)
    if (seen) return [seen]
    if (nameKey(bot.username) === key) return [self]
    const online = [...(bot.online || [])].find(n => nameKey(n) === key)
    return online && !onlyVisible ? [{ name: online, type: 'player' }] : []
  }
  const kind = m[1]
  const args = parseArgs(m[2])
  const get = k => args.filter(a => a.key === k)
  // どこから測るか
  const origin = { ...bot.pos }
  for (const axis of ['x', 'y', 'z']) {
    const a = get(axis)[0]
    if (a) origin[axis] = a.value.startsWith('~') ? bot.pos[axis] + (Number(a.value.slice(1)) || 0) : Number(a.value)
  }
  const dist = e => (e.pos ? Math.hypot(e.pos.x - origin.x, e.pos.y - origin.y, e.pos.z - origin.z) : Infinity)

  let list
  if (kind === 's') list = [self]
  else if (kind === 'e') list = [...all, self]
  else {
    list = all.filter(e => e.type === 'player')
    // 見えていないがオンラインの人(@a・@r。位置の条件がないときだけ)
    const needsPos = args.some(a => ['r', 'rm', 'distance', 'x', 'y', 'z'].includes(a.key)) || kind === 'p'
    if (!onlyVisible && !needsPos) {
      for (const n of bot.online || []) if (!list.some(e => nameKey(e.name) === nameKey(n)) && nameKey(n) !== nameKey(bot.username)) list.push({ name: n, type: 'player' })
    }
  }
  if (players) list = list.filter(e => e.type === 'player')

  for (const a of get('name')) list = list.filter(e => (nameKey(e.name) === nameKey(a.value)) !== a.not)
  for (const a of get('type')) {
    const want = plain(a.value)
    list = list.filter(e => ((e.type === 'player' ? 'player' : plain(e.name)) === want) !== a.not)
  }
  for (const a of [...get('r'), ...get('distance')]) {
    const r = range(a.value)
    if (r) list = list.filter(e => dist(e) >= r[0] && dist(e) <= r[1])
  }
  for (const a of get('rm')) list = list.filter(e => dist(e) >= Number(a.value))

  list.sort((a, b) => dist(a) - dist(b))
  const limitArg = get('limit')[0] || get('c')[0]
  let limit = limitArg ? Math.abs(parseInt(limitArg.value)) || 1 : Infinity
  if (kind === 'p') limit = Math.min(limit, 1)
  if (kind === 'r') {
    list = list.sort(() => Math.random() - 0.5)
    limit = Math.min(limit, limitArg ? limit : 1)
  }
  return list.slice(0, limit)
}

// その相手がセレクタに合うか(戦っている間、新しく見えた相手も含めるため、毎回調べる)
function matches(bot, text, entity) {
  return resolve(bot, text, { onlyVisible: true }).some(e => e === entity || (e.id && e.id === entity.id))
}

module.exports = { resolve, matches, isSelector, range }
