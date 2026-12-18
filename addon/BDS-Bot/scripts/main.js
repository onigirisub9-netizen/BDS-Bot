// BDS Bot アドオン: ワールドの中に bot(SimulatedPlayer = 偽プレイヤー)を出して、チャットの「!bot ...」で動かす
// 通信でつながないので、ログイン(Microsoft アカウント)も版ごとの通信の形も要らない。
// 使うには、ワールドの「ベータ API」(Beta APIs)の実験を ON にする(@minecraft/server-gametest がベータのため)
// サーバーの黒い画面(コンソール)・コマンドブロックからは /scriptevent bdsbot:cmd <命令>(!bot の後ろと同じ)
import { world, system, GameMode, PlayerPermissionLevel } from '@minecraft/server'
import { spawnSimulatedPlayer, SimulatedPlayer } from '@minecraft/server-gametest'
import { parse, HELP, matches, toolKind, toolRank, weaponRank, FOODS } from './parse.js'

const MAX_PER_PLAYER = 3 // 1人が出せる bot の数
const MAX_TOTAL = 6 // ワールド全体(BDS が重くなるので多くしない)
const KEY = 'bdsbot:bots' // 出していた bot(名前・持ち主)。入り直したときに出し直す
const MEMBERS_KEY = 'bdsbot:members' // true なら OP でない人も bot を出せる
const REACH = 5 // ブロックに手が届く距離
const SCAN_R = 16 // 掘る物を探す広さ(横)
const SCAN_UP = 8 // (上下)

const bots = new Map() // 名前 → bot の状態
const removed = new Set() // 消した bot の名前(小文字。記録からも外す)
const low = s => String(s).toLowerCase()
// 名前で bot を探す(大文字・小文字は区別しない。記録・出し直しとも同じ決まりにする)
const findBot = name => [...bots.values()].find(b => low(b.name) === low(name))
const log = (...a) => console.warn('[BDS Bot]', ...a)

// ---------- 小さな道具 ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const center = l => ({ x: l.x + 0.5, y: l.y + 0.5, z: l.z + 0.5 })
const key = l => `${l.x},${l.y},${l.z}`
const now = () => system.currentTick
const alive = b => { try { return b.sim.isValid } catch { return false } }

function reply(to, msg) {
  if (to) { try { to.sendMessage(msg) } catch {} } else log(msg.replace(/§./g, ''))
}
function isOp(p) {
  if (!p) return true // コンソール・コマンドブロック
  try { return p.playerPermissionLevel === PlayerPermissionLevel.Operator } catch { return false }
}
// 持ち主(本物のプレイヤーを先に。同じ名前の bot がいても取り違えない)
function ownerOf(b) {
  const list = world.getPlayers({ name: b.owner })
  return list.find(p => !(p instanceof SimulatedPlayer)) || list.find(p => p.name !== b.name)
}
function healthOf(e) {
  try { return e.getComponent('minecraft:health')?.currentValue } catch { return undefined }
}
function save() {
  // 今いる bot を先に書く(記録が多すぎて切るときに、今いる bot が落ちないように)
  const list = []
  for (const b of bots.values()) {
    let at = null
    try { if (alive(b)) { const l = b.sim.location; at = { x: l.x, y: l.y, z: l.z, dim: b.sim.dimension.id } } } catch {}
    list.push({ name: b.name, owner: b.owner, at: at || b.at || null })
    if (at) b.at = at
  }
  // (出ていない bot の記録も残す: 出し直せなかった bot を、持ち主が来たときに出すため。古い記録は数を決めて捨てる)
  for (const s of saved()) if (!findBot(s.name) && !removed.has(low(s.name)) && !list.some(x => low(x.name) === low(s.name)) && list.length < MAX_TOTAL * 2) list.push(s)
  try { world.setDynamicProperty(KEY, JSON.stringify(list)) } catch (e) { log('保存できなかった', e) }
}
function saved() {
  try { const v = JSON.parse(world.getDynamicProperty(KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function stopAll(b) {
  try { b.sim.stopMoving() } catch {}
  try { b.sim.stopBreakingBlock() } catch {}
  b.mine = null
  b.defend = null
  b.navAt = -999
}
function setMode(b, mode, extra = {}) {
  stopAll(b)
  b.mode = mode
  Object.assign(b, extra)
}

// ---------- 持ち物 ----------
function container(b) {
  try { return b.sim.getComponent('minecraft:inventory')?.container } catch { return undefined }
}
// 一番よい物を手に持つ(持ち物の奥にあればホットバーの今の枠と入れかえる)
function equipBest(b, rank) {
  const inv = container(b)
  if (!inv) return
  let best = -1; let slot = -1
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i)
    const r = it ? rank(it.typeId) : -1
    if (r > best) { best = r; slot = i }
  }
  if (slot < 0) return
  if (slot < 9) { b.sim.selectedSlotIndex = slot; return }
  const sel = b.sim.selectedSlotIndex
  inv.swapItems(slot, sel, inv)
}
function inventorySummary(b) {
  const inv = container(b)
  if (!inv) return '(読めない)'
  const counts = new Map()
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i)
    if (it) counts.set(it.typeId, (counts.get(it.typeId) || 0) + it.amount)
  }
  if (!counts.size) return '空'
  return [...counts].sort((a, c) => c[1] - a[1]).slice(0, 8).map(([id, n]) => `${id.replace('minecraft:', '')}×${n}`).join(' ')
}

// ---------- 動き ----------
// 動く先を頼み直すのは少し間をあける(毎回頼むと道を探し直して進まない)
function navTo(b, target, every = 20) {
  if (now() - b.navAt < every) return
  b.navAt = now()
  try {
    if (target.typeId) b.sim.navigateToEntity(target)
    else b.sim.navigateToLocation(target)
  } catch (e) { try { b.sim.moveToLocation(target.location || target) } catch {} }
}
// 持ち主についていく。近ければ止まる。遠すぎる・別の世界なら瞬間移動
function follow(b, o, near = 3) {
  if (o.dimension.id !== b.sim.dimension.id || dist(o.location, b.sim.location) > 48) {
    try { b.sim.teleport(o.location, { dimension: o.dimension }) } catch {}
    b.navAt = -999
    // (瞬間移動できなかったら着いたことにしない)
    try { return o.dimension.id === b.sim.dimension.id ? dist(o.location, b.sim.location) : Infinity } catch { return Infinity }
  }
  const d = dist(o.location, b.sim.location)
  if (d > near) navTo(b, o, 10)
  else if (now() - b.navAt < 200) { try { b.sim.stopMoving() } catch {} b.navAt = -999 }
  return d
}

// ---------- 食べる ----------
function eat(b) {
  if (b.eatUntil) {
    if (now() >= b.eatUntil) { try { b.sim.stopUsingItem() } catch {} b.eatUntil = 0 }
    return true
  }
  if (now() - (b.hungerAt || 0) < 40) return false
  b.hungerAt = now()
  let hunger
  try { hunger = b.sim.getComponent('minecraft:player.hunger')?.currentValue } catch {}
  if (hunger === undefined || hunger > 14) return false
  const inv = container(b)
  if (!inv) return false
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i)
    if (!it || !FOODS.includes(it.typeId)) continue
    let slot = i
    try {
      // (持ち物の奥にある食べ物は、ホットバーの今の枠と入れかえてから食べる)
      if (slot >= 9) { const sel = b.sim.selectedSlotIndex; inv.swapItems(slot, sel, inv); slot = sel }
      if (b.sim.useItemInSlot(slot)) { b.eatUntil = now() + 40; b.hungryWarned = false; if (b.mine) b.mine.interrupted = true; return true }
    } catch {}
  }
  if (!b.hungryWarned) { b.hungryWarned = true; reply(ownerOf(b), `§6${b.name}: おなかがすきました(食べ物を持っていません)`) }
  return false
}

// ---------- 戦う ----------
function nearestMonster(b, around, r) {
  let best = null; let bd = Infinity
  for (const e of b.sim.dimension.getEntities({ location: around, maxDistance: r, families: ['monster'] })) {
    if (e.nameTag) continue // 名前の付いたモブ(誰かが飼っている・わざと置いた物)は狙わない
    if (e.typeId === 'minecraft:creeper') continue // 近づくと爆発して、人や建物を巻き込む
    const d = dist(e.location, b.sim.location)
    if (d < bd) { bd = d; best = e }
  }
  return best
}
function fight(b, mob) {
  const d = dist(mob.location, b.sim.location)
  if (d <= 3) {
    equipBest(b, weaponRank)
    try { b.sim.lookAtEntity(mob) } catch {}
    try { b.sim.attackEntity(mob) } catch {}
  } else navTo(b, mob, 8)
}

// ---------- 掘る ----------
function exposed(dim, l) {
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    try {
      const n = dim.getBlock({ x: l.x + dx, y: l.y + dy, z: l.z + dz })
      if (n && (n.isAir || n.isLiquid)) return true
    } catch {}
  }
  return false
}
// 近い順に探す(重くならないよう runJob で少しずつ)
function startSearch(b) {
  const m = b.mine
  m.searching = true
  const dim = b.sim.dimension
  const base = b.sim.location
  const bx = Math.floor(base.x); const by = Math.floor(base.y); const bz = Math.floor(base.z)
  system.runJob((function* () {
    let found = null; let fd = Infinity
    for (let r = 0; r <= SCAN_R && !found; r++) {
      for (let x = -r; x <= r; x++) {
        for (let z = -r; z <= r; z++) {
          if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue // この輪だけ
          for (let y = -SCAN_UP; y <= SCAN_UP; y++) {
            const l = { x: bx + x, y: by + y, z: bz + z }
            if (m.skip.has(key(l))) continue
            let block
            try { block = dim.getBlock(l) } catch { continue }
            if (!block || !matches(m.what, block.typeId) || !exposed(dim, l)) continue
            const d = dist(center(l), base)
            if (d < fd) { fd = d; found = l }
          }
          yield
        }
      }
    }
    if (b.mine !== m) return // その間に別の命令が来た
    m.searching = false
    if (!found) {
      reply(ownerOf(b), `§6${b.name}: 近くに${m.what.label}が見つかりません(${m.done}/${m.count} 個)`)
      finishMine(b)
      return
    }
    m.target = found
    m.dim = dim.id
    m.phase = 'go'
    m.since = now()
    m.best = Infinity
    b.navAt = -999
  })())
}
function finishMine(b) {
  const o = ownerOf(b)
  setMode(b, o ? 'follow' : 'idle')
}
function mineStep(b) {
  const m = b.mine
  if (m.searching) return
  // 狙う場所をやめる(拾っている途中なら、そこで終わりにして、数が足りていれば完了)
  const drop = () => {
    try { b.sim.stopBreakingBlock() } catch {}
    m.target = null
    m.phase = 'go'
  }
  // 別の世界に移った(呼ばれた・ポータル)ら、前の世界で見つけた場所は使わない
  if (m.target && m.dim !== b.sim.dimension.id) drop()
  if (m.done >= m.count && !m.target) { reply(ownerOf(b), `§a${b.name}: ${m.what.label}を ${m.done} 個 掘りました`); finishMine(b); return }
  if (!m.target) { startSearch(b); return }
  const dim = b.sim.dimension
  let block
  try { block = dim.getBlock(m.target) } catch {}
  if (!block) { drop(); return } // 読み込まれていない: 探し直す(数えない)
  const head = { x: b.sim.location.x, y: b.sim.location.y + 1.6, z: b.sim.location.z }
  const d = dist(head, center(m.target))
  const startBreak = () => {
    try { b.sim.stopMoving() } catch {}
    equipBest(b, id => toolRank(id, toolKind(block.typeId)))
    try { b.sim.lookAtBlock(m.target) } catch {}
    let ok = false
    try { ok = b.sim.breakBlock(m.target) } catch (e) { log(b.name, '掘れない', e) }
    m.broken = false
    m.interrupted = false
    return ok
  }
  if (m.phase === 'go') {
    if (!matches(m.what, block.typeId)) { drop(); return } // 誰かが先に掘った
    if (d <= REACH) {
      if (!startBreak()) { m.skip.add(key(m.target)); drop(); return }
      m.phase = 'break'
      m.since = now()
      return
    }
    // 近づけていない(道が無い・高すぎる)なら、そのブロックはあきらめる
    if (d < m.best - 0.5) { m.best = d; m.since = now() }
    if (now() - m.since > 100) { m.skip.add(key(m.target)); drop(); try { b.sim.stopMoving() } catch {} return }
    navTo(b, center(m.target), 30)
    return
  }
  if (m.phase === 'break') {
    // (bot が壊した(playerBreakBlock で確かめた)ときだけ数える。上から砂が落ちてきて同じ物で埋まっても数える)
    if (m.broken || !matches(m.what, block.typeId)) {
      try { b.sim.stopBreakingBlock() } catch {}
      if (!m.broken) { drop(); return } // ほかの人が壊した・別のブロックに変わった
      m.broken = false
      m.done++
      m.skip.clear() // 掘れたので、届かなかった所も届くかもしれない。探し直す
      m.phase = 'pickup'
      m.since = now()
      b.navAt = -999
      navTo(b, center(m.target), 0)
      return
    }
    // 押し戻された・食べていて止まった: 離れたら近づき直す。届くなら叩き直す
    if (d > REACH + 0.5) { try { b.sim.stopBreakingBlock() } catch {} m.phase = 'go'; m.since = now(); m.best = Infinity; return }
    // (食べた・殴られたで手が止まったときだけ叩き直す。いつも叩き直すと、硬いブロックの掘りかけが元に戻る)
    if (m.interrupted) {
      if (!startBreak()) { m.skip.add(key(m.target)); drop(); return }
      m.since = now()
    }
    if (now() - m.since > 300) { // 硬すぎる・道具が合わない
      m.skip.add(key(m.target)); drop()
    }
    return
  }
  if (m.phase === 'pickup') {
    // 落ちた物を拾う間、少し待つ(道を探して歩く。崖の向こうへまっすぐ歩いて落ちないように)
    if (now() - m.since < (m.done >= m.count ? 50 : 30)) return
    drop() // (数が足りていれば、次の回で完了を知らせる)
  }
}

// ---------- 毎回の動き ----------
function step(b) {
  if (!alive(b)) {
    // 外から消された(/kick など): 一覧から外す(記録は残すので、持ち主が来たら出し直す)
    stopAll(b)
    bots.delete(b.name)
    log(`${b.name} がいなくなりました`)
    return
  }
  const hp = healthOf(b.sim)
  if (hp !== undefined && hp <= 0) {
    // 死んでいる。リスポーンの頼みが届かなかった(/reload の途中で死んだなど)ときは、ここで起こす
    if (!b.deadAt) b.deadAt = now()
    else if (now() - b.deadAt > 60) { b.deadAt = now(); try { revive(b) } catch {} }
    return
  }
  b.deadAt = 0
  // 頭まで水(液体)に入ったら、泳いで上がる。2 秒たっても出られなければ水面へ動かす(持ち主がいないと、その場で溺れ続けるため)
  try {
    const p = b.sim.location
    const head = b.sim.dimension.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y + 1.6), z: Math.floor(p.z) })
    if (head && head.isLiquid) {
      b.sim.jump()
      b.wetAt ||= now()
      if (now() - b.wetAt > 40) {
        // 真上へ 1 ブロックずつ見て、液体が続いた先に 2 ブロックの空気があればそこ(水面)へ。
        // 途中に固いブロック(屋根・洞窟の天井)があれば動かさない(屋根の上や地上へ抜けないように)
        const d = b.sim.dimension, x = Math.floor(p.x), z = Math.floor(p.z)
        for (let y = head.y + 1; y <= head.y + 16; y++) {
          const k = d.getBlock({ x, y, z })
          if (!k) break
          if (k.isLiquid) continue
          const up = d.getBlock({ x, y: y + 1, z })
          if (k.isAir && up && up.isAir) b.sim.teleport({ x: x + 0.5, y, z: z + 0.5 })
          break
        }
        b.wetAt = 0
      }
    } else b.wetAt = 0
  } catch {}
  if (eat(b)) return
  // 殴ってきたモブ(持ち主を殴ったモブ)には、先にやり返す(「止まって」のときはしない)
  if (b.defend) {
    const e = b.defend.entity
    let ok = false
    try { ok = b.mode !== 'idle' && e.isValid && now() < b.defend.until && dist(e.location, b.sim.location) < 16 && e.dimension.id === b.sim.dimension.id } catch {}
    if (ok) {
      if (b.mine && b.mine.phase === 'break') { try { b.sim.stopBreakingBlock() } catch {} b.mine.interrupted = true }
      fight(b, e)
      return
    }
    b.defend = null
    b.navAt = -999
    try { b.sim.stopMoving() } catch {}
    if (b.mine && b.mine.phase === 'go') b.mine.target = null // 歩いていた途中なら探し直す(掘りかけ・拾いかけはそのまま続ける)
  }
  const o = ownerOf(b)
  const sameWorld = o && o.dimension.id === b.sim.dimension.id
  switch (b.mode) {
    case 'come':
      if (!o) { setMode(b, 'idle'); return }
      if (follow(b, o) <= 3) { setMode(b, 'idle'); reply(o, `§a${b.name}: 来ました`) }
      return
    case 'follow':
      if (o) follow(b, o)
      return
    case 'guard': {
      // (持ち主が別の世界にいるなら、まずついて行く。違う世界の同じ座標の敵を探さない)
      if (o && !sameWorld) { follow(b, o); return }
      const mob = nearestMonster(b, o ? o.location : b.sim.location, 12)
      if (mob) fight(b, mob)
      else if (o) follow(b, o)
      return
    }
    case 'mine':
      if (b.mine) mineStep(b)
      return
    case 'deliver': {
      if (!o) { setMode(b, 'idle'); return }
      // (持ち主が死んでいる間は渡さない。溶岩・敵の前に落として、なくしてしまう)
      const ohp = healthOf(o)
      if (ohp !== undefined && ohp <= 0) return
      if (follow(b, o, 2.5) > 2.5) return
      const inv = container(b)
      let n = 0
      if (inv) {
        for (let i = 0; i < inv.size; i++) {
          const it = inv.getItem(i)
          if (!it) continue
          // (先に持ち物から消して、出せなかったら戻す。両方に残る(増える)ことがないように)
          try { inv.setItem(i, undefined) } catch { continue }
          try { o.dimension.spawnItem(it, o.location); n += it.amount } catch { try { inv.setItem(i, it) } catch {} }
        }
      }
      reply(o, n ? `§a${b.name}: ${n} 個 渡しました` : `§6${b.name}: 何も持っていません`)
      setMode(b, 'follow')
      return
    }
  }
}

// ---------- 出す・消す ----------
// 起き上がらせる・出したときの着地。ワールドの出る場所がまだ決まっていない(本物のプレイヤーがまだ来ていない)と、
// 空の上(y=319 あたり)に出て、落ちて死ぬのをくり返す。最初に見たとき(2 tick 後)に上限近くにいるときだけ、
// ゆっくり落ちる効果をつけて、地面が読めたら地面の上へ動かす。ふつうに起き上がった・出したときは何もしない
function safeLanding(b, tries = 28) {
  let start, dim
  const land = (n, wait) => system.runTimeout(() => {
    try {
      if (!alive(b) || !b.sim.isValid) return
      const p = b.sim.location
      if (!start) {
        if (p.y < b.sim.dimension.heightRange.max - 16) return // (ふつうの高さ。何もしない)
        start = { x: p.x, z: p.z }; dim = b.sim.dimension.id
        try { b.sim.addEffect('slow_falling', 300, { showParticles: false }) } catch {}
      }
      if (b.sim.dimension.id !== dim || Math.hypot(p.x - start.x, p.z - start.z) > 3) return // (待つ間に動いたらやめる)
      let top
      try { top = b.sim.dimension.getTopmostBlock({ x: Math.floor(p.x), z: Math.floor(p.z) }) } catch {}
      if (!top) { if (n > 0) land(n - 1, 10); return } // (地面がまだ読めない。ゆっくり落ちながら待つ。効果が切れる 15 秒の前まで)
      if (p.y - (top.y + 1) > 3) b.sim.teleport({ x: Math.floor(p.x) + 0.5, y: top.y + 1, z: Math.floor(p.z) + 0.5 })
    } catch {}
  }, wait)
  land(tries, 2)
}
function revive(b) {
  b.sim.respawn()
  safeLanding(b)
}
function spawnBot(name, owner, where) {
  const sim = spawnSimulatedPlayer({ dimension: where.dimension, x: where.x, y: where.y, z: where.z }, name, GameMode.Survival)
  const b = { name, owner, sim, mode: 'follow', navAt: -999, mine: null }
  safeLanding(b) // (上限近くに出たときだけ直す)
  removed.delete(low(name))
  bots.set(name, b)
  save()
  return b
}
// 消す。持っている物を落とせなかったら消さずに false(消すと持ち物もなくなるため)
function removeBot(b) {
  stopAll(b)
  if (alive(b)) {
    const inv = container(b)
    let left = inv ? 0 : 1 // (持ち物を読めないなら、消さない)
    const out = (get, set) => {
      let it
      try { it = get() } catch { return }
      if (!it) return
      try { set(undefined) } catch { left++; return }
      try { b.sim.dimension.spawnItem(it, b.sim.location) } catch { try { set(it) } catch {} left++ }
    }
    if (inv) for (let i = 0; i < inv.size; i++) out(() => inv.getItem(i), v => inv.setItem(i, v))
    // 着ている防具・左手の物も落とす
    let eq
    try { eq = b.sim.getComponent('minecraft:equippable') } catch {}
    if (eq) for (const slot of ['Head', 'Chest', 'Legs', 'Feet', 'Offhand']) out(() => eq.getEquipment(slot), v => eq.setEquipment(slot, v))
    if (left) { setMode(b, 'idle'); return false }
  }
  try { b.sim.disconnect() } catch {}
  bots.delete(b.name)
  removed.add(low(b.name))
  save()
  removed.delete(low(b.name))
  return true
}
function nearbySpot(p) {
  const l = p.location
  return { dimension: p.dimension, x: l.x + 1, y: l.y, z: l.z + 1 }
}

// 来たことのある本物のプレイヤーの名前(その名前で bot を出させない: なりすまし・取り違えを防ぐ)
const SEEN_KEY = 'bdsbot:seen'
function seenNames() {
  try { const v = JSON.parse(world.getDynamicProperty(SEEN_KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function remember(name) {
  const list = seenNames().filter(n => n !== name)
  list.push(name)
  try { world.setDynamicProperty(SEEN_KEY, JSON.stringify(list.slice(-300))) } catch {}
}
const isSeen = name => { const l = String(name).toLowerCase(); return seenNames().some(n => n.toLowerCase() === l) }
// 記録から出し直してよいか(本物のプレイヤーの名前になっていたら出さず、記録も消す)
function restorable(s) {
  if (!isSeen(s.name)) return true
  removed.add(low(s.name)); save(); removed.delete(low(s.name))
  log(`${s.name} は本物のプレイヤーの名前なので、出し直しません`)
  return false
}
const isRealPlayer = p => p && p.typeId === 'minecraft:player' && !(p instanceof SimulatedPlayer)

// ---------- 命令 ----------
function targets(cmd, sender) {
  const who = sender ? sender.name : null
  if (cmd.target === 'all') return [...bots.values()].filter(b => !who || b.owner === who)
  const b = findBot(cmd.target)
  if (!b) return { error: `${cmd.target} という bot はいません(!bot list で一覧)` }
  if (who && b.owner !== who && !isOp(sender)) return { error: `${b.name} は ${b.owner} の bot です` }
  return [b]
}

function handle(cmd, sender) {
  if (cmd.error) { reply(sender, '§c' + cmd.error); return }
  switch (cmd.cmd) {
    case 'help': HELP.forEach(l => reply(sender, l)); return
    case 'list': {
      if (!bots.size) { reply(sender, 'bot はいません(!bot spawn 名前 で出せます)'); return }
      for (const b of bots.values()) reply(sender, `${b.name}(持ち主 ${b.owner}・${b.mode}${alive(b) ? '' : '・いない'})`)
      return
    }
    case 'members': {
      if (!isOp(sender)) { reply(sender, '§cOP だけが変えられます'); return }
      const on = /^(on|はい|1|true)$/i.test(cmd.args[0] || '')
      world.setDynamicProperty(MEMBERS_KEY, on)
      reply(sender, on ? 'OP でない人も bot を出せるようにしました' : 'bot を出せるのは OP だけにしました')
      return
    }
    case 'spawn': {
      const name = cmd.target
      if (!isOp(sender) && world.getDynamicProperty(MEMBERS_KEY) !== true) { reply(sender, '§cbot を出せるのは OP だけです(OP が !bot members on にすると誰でも出せます)'); return }
      const lower = name.toLowerCase()
      if ([...bots.keys()].some(n => n.toLowerCase() === lower) || world.getAllPlayers().some(p => p.name.toLowerCase() === lower) || isSeen(name)) { reply(sender, `§c${name} という名前の人がもういます(来たことのあるプレイヤーの名前は使えません)`); return }
      const pending = saved().find(s => s.name.toLowerCase() === lower)
      if (pending && (!sender || pending.owner !== sender.name) && !isOp(sender)) { reply(sender, `§c${name} は ${pending.owner} の bot の名前です`); return }
      if (bots.size >= MAX_TOTAL) { reply(sender, `§cbot は全部で ${MAX_TOTAL} 体までです(サーバーが重くなるので)`); return }
      const owner = sender ? sender.name : (cmd.args[3] || world.getAllPlayers().find(p => !bots.has(p.name))?.name || '(server)')
      if (sender && [...bots.values()].filter(b => b.owner === owner).length >= MAX_PER_PLAYER) { reply(sender, `§c1人 ${MAX_PER_PLAYER} 体までです`); return }
      let where
      // (コンソールから: spawn 名前 x y z。y を ~ にすると、その場所の地面の上)
      const xyz = cmd.args.slice(0, 3).map(Number)
      if (!sender && cmd.args.length >= 3 && cmd.args[1] === '~' && Number.isFinite(xyz[0]) && Number.isFinite(xyz[2])) {
        const dim = world.getDimension('overworld')
        const top = dim.getTopmostBlock({ x: xyz[0], z: xyz[2] })
        if (!top) { reply(sender, '§cその場所はまだ読み込まれていません(tickingarea add で読み込んでください)'); return }
        where = { dimension: dim, x: xyz[0] + 0.5, y: top.location.y + 1, z: xyz[2] + 0.5 }
      } else if (!sender && cmd.args.length >= 3 && xyz.every(Number.isFinite)) where = { dimension: world.getDimension('overworld'), x: xyz[0], y: xyz[1], z: xyz[2] }
      else {
        const near = sender || world.getPlayers({ name: owner })[0]
        if (!near) { reply(sender, '§c出す場所が分かりません(コンソールからは: spawn 名前 x y z [持ち主])'); return }
        where = nearbySpot(near)
      }
      try {
        spawnBot(name, owner, where)
        reply(sender, `§a${name} を出しました。「!bot ${name} 来て」などで動かせます(!bot help)`)
      } catch (e) {
        reply(sender, `§c出せませんでした: ${e}(ワールドの「ベータ API」が ON か確かめてください)`)
      }
      return
    }
    case 'remove': {
      // 出し直し待ちの記録(今はいない bot)も消せるようにする
      const records = saved().filter(s => !findBot(s.name) && (cmd.target === 'all' ? (!sender || s.owner === sender.name) : low(s.name) === low(cmd.target)))
      const allowed = records.filter(s => !sender || s.owner === sender.name || isOp(sender))
      if (allowed.length) {
        for (const s of allowed) removed.add(low(s.name))
        save()
        for (const s of allowed) removed.delete(low(s.name))
        reply(sender, `${allowed.map(s => s.name).join('・')} の記録を消しました(もう出てきません)`)
        if (cmd.target !== 'all') return
      }
      const list = targets(cmd, sender)
      if (list.error) { reply(sender, '§c' + list.error); return }
      if (!list.length) { if (!allowed.length) reply(sender, 'あなたの bot はいません'); return }
      const done = list.filter(removeBot)
      if (done.length) reply(sender, `${done.map(b => b.name).join('・')} を消しました(持ち物は足元に落としました)`)
      for (const b of list) if (!done.includes(b)) reply(sender, `§c${b.name} の持ち物を落とせなかったので、消していません`)
      return
    }
  }
  // ここからは bot ごとの命令
  const list = targets(cmd, sender)
  if (list.error) { reply(sender, '§c' + list.error); return }
  if (!list.length) { reply(sender, 'あなたの bot はいません(!bot spawn 名前 で出せます)'); return }
  for (const b of list) {
    if (!alive(b)) { reply(sender, `§c${b.name} はいません`); continue }
    const o = ownerOf(b)
    switch (cmd.cmd) {
      case 'come': setMode(b, 'come'); break
      case 'follow': setMode(b, 'follow'); break
      case 'stop': setMode(b, 'idle'); break
      case 'guard': setMode(b, 'guard'); break
      case 'mine':
        setMode(b, 'mine', { mine: { what: cmd.what, count: cmd.count, done: 0, target: null, phase: 'go', skip: new Set(), searching: false } })
        break
      case 'drop': setMode(b, 'deliver'); break
      case 'say': try { b.sim.chat(cmd.args.join(' ')) } catch {} continue
      case 'tp':
        if (o) {
          if (b.mode === 'mine' || b.mode === 'deliver') setMode(b, 'follow') // (前の場所で掘っていた続きはしない)
          try { b.sim.teleport(o.location, { dimension: o.dimension }) } catch {}
        }
        continue
      case 'owner': {
        const to = world.getPlayers({ name: cmd.args[0] }).find(isRealPlayer)
        if (!to) { reply(sender, `§c${cmd.args[0]} はいません(今いるプレイヤーにだけ渡せます)`); continue }
        if (!isOp(sender) && [...bots.values()].filter(x => x.owner === to.name).length >= MAX_PER_PLAYER) { reply(sender, `§c${to.name} はもう ${MAX_PER_PLAYER} 体持っています`); continue }
        setMode(b, 'idle')
        b.owner = to.name; save()
        reply(to, `§a${b.name} があなたの bot になりました(!bot help)`)
      }
        reply(sender, `${b.name} の持ち主を ${b.owner} にしました`)
        continue
      case 'status': {
        let hp = '?'; let food = '?'
        try { hp = Math.round(b.sim.getComponent('minecraft:health').currentValue) } catch {}
        try { food = Math.round(b.sim.getComponent('minecraft:player.hunger').currentValue) } catch {}
        const l = b.sim.location
        reply(sender, `${b.name}: 体力 ${hp}/20・空腹 ${food}/20・${b.mode}・(${Math.floor(l.x)}, ${Math.floor(l.y)}, ${Math.floor(l.z)})${b.mine ? `・${b.mine.what.label} ${b.mine.done}/${b.mine.count}` : ''}`)
        reply(sender, `  持ち物: ${inventorySummary(b)}`)
        continue
      }
    }
    reply(sender, `§7${b.name}: ${{ come: '行きます', follow: 'ついて行きます', stop: '止まります', guard: 'そばで守ります', mine: `${cmd.what?.label}を ${cmd.count} 個 掘ります`, drop: '持ち物を渡しに行きます' }[cmd.cmd]}`)
  }
}

// ---------- イベント ----------
world.beforeEvents.chatSend.subscribe(ev => {
  // (bot 自身の発言は命令として読まない: 「!bot アリス 言って !bot ...」で命令を通させない)
  if (ev.sender instanceof SimulatedPlayer) return
  const cmd = parse(ev.message)
  if (!cmd) return
  ev.cancel = true // 「!bot ...」は皆には流さない
  const sender = ev.sender
  system.run(() => { reply(sender, '§7> ' + ev.message); handle(cmd, sender) })
})

// /scriptevent bdsbot:cmd <命令>: コンソール・コマンドブロックは管理者として、プレイヤー(execute as など)はその人として扱う
system.afterEvents.scriptEventReceive.subscribe(ev => {
  if (ev.id !== 'bdsbot:cmd') return
  let sender = null
  if (ev.sourceType === 'Server' || ev.sourceType === 'Block') sender = null
  else if (ev.sourceType === 'Entity' && isRealPlayer(ev.sourceEntity)) sender = ev.sourceEntity
  else if (ev.sourceType === 'NPCDialogue' && isRealPlayer(ev.initiator)) sender = ev.initiator
  else return // (bot・モブ・誰が出したか分からないもの)
  handle(parse('!bot ' + ev.message) || { error: '読めません' }, sender)
})

world.afterEvents.entityDie.subscribe(ev => {
  let deadId
  try { deadId = ev.deadEntity.id } catch { return }
  for (const b of bots.values()) {
    try {
      if (b.sim.id !== deadId) continue
      stopAll(b)
      b.eatUntil = 0
      reply(ownerOf(b), `§c${b.name} がやられました。2秒後に起き上がります`)
      if (b.mode === 'mine') b.mode = 'follow'
      system.runTimeout(() => { try { if (alive(b)) revive(b) } catch (e) { log(b.name, 'リスポーンできない', e) } }, 40)
    } catch {}
  }
})

// bot が自分でブロックを壊したか(掘った数は、これで確かめてから数える)
world.afterEvents.playerBreakBlock.subscribe(ev => {
  try {
    const b = bots.get(ev.player.name)
    const m = b && b.sim.id === ev.player.id ? b.mine : null
    if (!m || !m.target || m.phase !== 'break' || m.dim !== ev.dimension.id) return
    if (m.target.x !== ev.block.x || m.target.y !== ev.block.y || m.target.z !== ev.block.z) return
    // (壊す前のブロックが、頼まれた物だったときだけ)
    if (matches(m.what, ev.brokenBlockPermutation.type.id)) m.broken = true
  } catch {}
})

// 殴られたら(持ち主が殴られたら)やり返す。相手がプレイヤーなら何もしない(人とのけんかはしない)
function isMob(e) {
  try { return e && e.isValid && e.typeId !== 'minecraft:player' && e.typeId !== 'minecraft:creeper' && e.matches({ families: ['monster'] }) } catch { return false }
}
world.afterEvents.entityHurt.subscribe(ev => {
  const attacker = ev.damageSource?.damagingEntity
  if (!isMob(attacker)) return
  let hurtId, hurtName, hurtIsPlayer
  try { hurtId = ev.hurtEntity.id; hurtIsPlayer = ev.hurtEntity.typeId === 'minecraft:player'; hurtName = hurtIsPlayer ? ev.hurtEntity.name : null } catch { return }
  for (const b of bots.values()) {
    try {
      if (b.mode === 'idle' || b.defend) continue // 「止まって」のときはやり返さない
      const self = b.sim.id === hurtId
      const forOwner = !self && hurtIsPlayer && hurtName === b.owner && (b.mode === 'follow' || b.mode === 'guard')
      if (self || forOwner) b.defend = { entity: attacker, until: now() + 200 }
    } catch {}
  }
})

world.afterEvents.playerSpawn.subscribe(ev => {
  const p = ev.player
  if (!ev.initialSpawn || p instanceof SimulatedPlayer) return
  remember(p.name)
  // 本物のプレイヤーと同じ名前の bot がいたら消す(なりすましにしない)
  const same = findBot(p.name)
  if (same) {
    if (removeBot(same)) reply(p, `§6同じ名前の bot(${same.name})がいたので消しました`)
    else { setMode(same, 'idle'); log(`${same.name} はプレイヤーと同じ名前ですが、持ち物を落とせず消せませんでした`) }
  }
  const clash = saved().filter(s => s.name.toLowerCase() === p.name.toLowerCase()).map(s => s.name)
  if (clash.length) { clash.forEach(n => removed.add(low(n))); save(); clash.forEach(n => removed.delete(low(n))) }
  // 持ち主が入ってきたら、前に出していた bot を出し直す(サーバーを止めると bot は消えるため)
  if (!saved().some(s => s.owner === p.name && !findBot(s.name))) return
  system.runTimeout(() => {
    if (!p.isValid) return
    // (待つ間に消された記録は出さない。出す直前に読み直す)
    for (const s of saved().filter(x => x.owner === p.name && !findBot(x.name))) {
      if (bots.size >= MAX_TOTAL || world.getPlayers({ name: s.name }).length || !restorable(s)) continue
      try { spawnBot(s.name, s.owner, nearbySpot(p)); reply(p, `§a${s.name} が戻ってきました`) } catch (e) { log(s.name, '出し直せない', e) }
    }
  }, 60)
})

world.afterEvents.playerLeave.subscribe(ev => {
  for (const b of bots.values()) if (b.owner === ev.playerName && b.mode !== 'idle') setMode(b, 'idle')
})

// /reload のあと: もう出ている bot を拾い直す
let ready = false
function init() {
  if (ready) return
  ready = true
  const list = saved()
  for (const p of world.getAllPlayers()) {
    if (isRealPlayer(p)) remember(p.name)
    const s = list.find(x => x.name === p.name)
    if (s && p instanceof SimulatedPlayer) bots.set(p.name, { name: p.name, owner: s.owner, sim: p, mode: 'follow', navAt: -999, mine: null })
  }
  // サーバーを起動し直したとき: 前にいた場所に出し直す(出せなければ、持ち主が来たときにそのそばに出す)
  system.runTimeout(() => {
    for (const s of saved()) {
      if (findBot(s.name) || !s.at || bots.size >= MAX_TOTAL || world.getPlayers({ name: s.name }).length || !restorable(s)) continue
      try {
        spawnBot(s.name, s.owner, { dimension: world.getDimension(s.at.dim || 'overworld'), x: s.at.x, y: s.at.y, z: s.at.z })
        log(`${s.name} を前の場所に出し直しました`)
      } catch (e) { log(`${s.name} は持ち主が来たら出し直します(${e})`) }
    }
  }, 100)
  system.runInterval(save, 200) // 居場所を時々書いておく
  log(`動き出しました(bot ${bots.size} 体)。チャットで !bot help`)
  system.runInterval(() => {
    for (const b of [...bots.values()]) {
      try { step(b) } catch (e) { log(b.name, 'エラー', e) }
    }
  }, 4)
}
world.afterEvents.worldLoad.subscribe(init)
system.runTimeout(() => { try { init() } catch (e) { log('起動できない', e) } }, 20)
