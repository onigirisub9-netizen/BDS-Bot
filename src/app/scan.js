// ============================================================
// まわりにいる・あるものの一覧(!cmd scan)
//
// bot が知っているもの(サーバーが送ってきた範囲。ふつうは数百ブロック)のうち、
// 半径の中にいるプレイヤー・mob と、チェストなどの入れ物・スポナーを、近い順に文にする。
// ============================================================

const { L } = require('../i18n/lang')

const DEFAULT_RADIUS = 100000
const MAX_RADIUS = 1000000

// 探すブロック(入れ物とスポナー)
const CONTAINER = /(^|_)(chest|barrel|shulker_box|hopper|dispenser|dropper)$|^(mob_spawner|trial_spawner|vault|decorated_pot|chiseled_bookshelf)$/
const isContainer = name => CONTAINER.test(String(name).replace(/^minecraft:/, ''))

// mob として数えないもの(飛んでいる物・経験値・乗り物・飾りなど)
const NOT_MOB = /(arrow|xp_orb|experience_orb|xp_bottle|snowball|egg|ender_pearl|eye_of_ender|fireball|wither_skull|shulker_bullet|dragon_fireball|llama_spit|trident|splash_potion|lingering_potion|wind_charge|firework|fishing_hook|minecart|boat|chest_raft|raft|armor_stand|painting|leash_knot|item_frame|falling_block|tnt|ender_crystal|end_crystal|lightning_bolt|area_effect_cloud|evocation_fang|ominous_item_spawner|item|text_display|block_display|interaction|marker)$/
const isMob = name => !NOT_MOB.test(String(name).replace(/^minecraft:/, ''))

const KINDS = { player: 'プレイヤー', mob: 'mob', chest: 'チェストなど', item: 'アイテム', entity: 'エンティティ', particle: 'パーティクル' }

// 「!cmd scan 50000 player chat」の 50000 player chat の部分を読む
function parseScanArgs(text) {
  const args = String(text || '').trim().split(/\s+/).filter(Boolean)
  let radius = DEFAULT_RADIUS
  const kinds = new Set()
  let chat = false
  for (const a of args) {
    const n = Number(a.replace(/[,_]/g, ''))
    if (Number.isFinite(n) && /^\d/.test(a)) radius = Math.min(MAX_RADIUS, Math.max(1, Math.round(n)))
    else if (/^(players?|プレイヤー|人|玩家|플레이어)$/i.test(a)) kinds.add('player')
    else if (/^(mobs?|モブ|敵|動物|生物|怪物|몹|몬스터)$/i.test(a)) kinds.add('mob')
    else if (/^(chests?|チェスト|箱|入れ物|箱子|상자)$/i.test(a)) kinds.add('chest')
    else if (/^(items?|アイテム|物品|아이템)$/i.test(a)) kinds.add('item')
    else if (/^(entit(y|ies)|エンティティ|实体|엔티티)$/i.test(a)) kinds.add('entity')
    else if (/^(particles?|パーティクル|粒子|파티클)$/i.test(a)) kinds.add('particle')
    else if (/^(chat|チャット|say|聊天|채팅)$/i.test(a)) chat = true
  }
  if (!kinds.size) for (const k of Object.keys(KINDS)) kinds.add(k)
  return { radius, kinds, chat }
}

const fmt = p => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

// 一覧の文(1行ずつ)。entities: bot.entities の値、blocks: world.scanBlocks の結果
function summarize({ center, radius, kinds, entities, blocks, particles = [], loadedRadius, isSelf = () => false, maxItems = 30 }) {
  const lines = []
  const inRange = e => e.pos && Math.hypot(e.pos.x - center.x, e.pos.z - center.z) <= radius
  const players = kinds.has('player') ? entities.filter(e => e.type === 'player' && !isSelf(e.name) && inRange(e)).sort((a, b) => dist(a.pos, center) - dist(b.pos, center)) : []
  const mobs = kinds.has('mob') ? entities.filter(e => e.type === 'mob' && isMob(e.name) && inRange(e)) : []
  const chests = kinds.has('chest') ? blocks : []
  const counts = []
  if (kinds.has('player')) counts.push(L('scan.players', { n: players.length }))
  if (kinds.has('mob')) counts.push(L('scan.mobs', { n: mobs.length }))
  if (kinds.has('chest')) counts.push(L('scan.chests', { n: chests.length }))
  const items = kinds.has('item') ? entities.filter(e => e.type === 'item' && inRange(e)) : []
  const others = kinds.has('entity') ? entities.filter(e => e.type === 'mob' && !isMob(e.name) && inRange(e)) : []
  const parts = kinds.has('particle') ? particles.filter(q => inRange(q)) : []
  if (kinds.has('item')) counts.push(L('scan.items', { n: items.length }))
  if (kinds.has('entity')) counts.push(L('scan.entities', { n: others.length }))
  if (kinds.has('particle')) counts.push(L('scan.particles', { n: parts.length }))
  lines.push(`🔍 ${L('scan.head', { radius: radius.toLocaleString('en-US'), seen: loadedRadius, counts: counts.join('・') })}`)
  for (const p of players.slice(0, maxItems)) lines.push(`🔍 👤 ${p.name} ${fmt(p.pos)}(${Math.round(dist(p.pos, center))}m)`)
  if (players.length > maxItems) lines.push(`🔍 👤 ${L('scan.morePlayers', { n: players.length - maxItems })}`)
  // mob は種類ごとにまとめる(いちばん近い1匹の場所)
  const byName = new Map()
  for (const m of mobs) {
    const d = dist(m.pos, center)
    const g = byName.get(m.name) || { name: m.name, count: 0, nearest: null, d: Infinity }
    g.count++
    if (d < g.d) Object.assign(g, { nearest: m.pos, d })
    byName.set(m.name, g)
  }
  const groups = [...byName.values()].sort((a, b) => a.d - b.d)
  for (const g of groups.slice(0, maxItems)) lines.push(`🔍 🐾 ${g.name} ×${g.count} ${L('scan.nearestOf', { pos: fmt(g.nearest), d: Math.round(g.d) })}`)
  if (groups.length > maxItems) lines.push(`🔍 🐾 ${L('scan.moreKinds', { n: groups.length - maxItems })}`)
  for (const c of chests.slice(0, maxItems)) lines.push(`🔍 📦 ${c.name} ${fmt(c)}(${Math.round(c.d ?? dist(c, center))}m)`)
  if (chests.length > maxItems) lines.push(`🔍 📦 ${L('scan.moreChests', { n: chests.length - maxItems })}`)
  // アイテム・エンティティ・パーティクルは、名前ごとにまとめる(いちばん近い場所)
  for (const [icon, list] of [['💎', items], ['🎯', others], ['✨', parts]]) {
    const groups = new Map()
    for (const q of list) {
      const d = dist(q.pos, center)
      const g = groups.get(q.name) || { name: q.name, count: 0, nearest: null, d: Infinity }
      g.count++
      if (d < g.d) Object.assign(g, { nearest: q.pos, d })
      groups.set(q.name, g)
    }
    const sorted = [...groups.values()].sort((a, b) => a.d - b.d)
    for (const g of sorted.slice(0, maxItems)) lines.push(`🔍 ${icon} ${g.name} ×${g.count} ${L('scan.nearestOf', { pos: fmt(g.nearest), d: Math.round(g.d) })}`)
  }
  return lines
}

// 種類ごとに、いちばん近い1件といちばん遠い1件(ゲームのチャットに1行ずつ別に言う用)
// item: 落ちているアイテム、entity: mob ではない物(矢・トロッコ・ボートなど)、particle: 届いたパーティクル(particles: [{ name, pos }])
function extremes({ center, radius, kinds, entities, blocks, particles = [], isSelf = () => false }) {
  const inRange = e => e.pos && Math.hypot(e.pos.x - center.x, e.pos.z - center.z) <= radius
  const groups = []
  if (kinds.has('player')) groups.push([L('scan.kind.player'), entities.filter(e => e.type === 'player' && !isSelf(e.name) && inRange(e)).map(e => ({ name: e.name, ...e.pos }))])
  if (kinds.has('mob')) groups.push([L('scan.kind.mob'), entities.filter(e => e.type === 'mob' && isMob(e.name) && inRange(e)).map(e => ({ name: e.name, ...e.pos }))])
  if (kinds.has('chest')) groups.push([L('scan.kind.chest'), blocks.map(b => ({ name: b.name, x: b.x, y: b.y, z: b.z }))])
  if (kinds.has('item')) groups.push([L('scan.kind.item'), entities.filter(e => e.type === 'item' && inRange(e)).map(e => ({ name: e.name, ...e.pos }))])
  if (kinds.has('entity')) groups.push([L('scan.kind.entity'), entities.filter(e => e.type === 'mob' && !isMob(e.name) && inRange(e)).map(e => ({ name: e.name, ...e.pos }))])
  if (kinds.has('particle')) groups.push([L('scan.kind.particle'), particles.filter(q => inRange(q)).map(q => ({ name: q.name, ...q.pos }))])
  const lines = []
  for (const [label, list] of groups) {
    if (!list.length) { lines.push(`${label}: ${L('none')}`); continue }
    const sorted = list.map(p => ({ ...p, d: dist(p, center) })).sort((a, b) => a.d - b.d)
    const line = (which, p) => `${which} ${label}: ${p.name} ${fmt(p)}(${Math.round(p.d)}m)`
    lines.push(line(L('scan.nearest'), sorted[0]))
    lines.push(line(L('scan.farthest'), sorted[sorted.length - 1]))
  }
  return lines
}

module.exports = { parseScanArgs, summarize, extremes, isContainer, isMob, DEFAULT_RADIUS, MAX_RADIUS }
