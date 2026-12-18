// ============================================================
// チーム(仲間どうしで様子を伝え合って、物を融通しあう)
//
// 仲間の bot は同じフォルダで動くので、team/名前.json に自分の様子を書き、
// ほかの人のファイルを読んで、みんなの様子を知る(5秒ごと)。
//   - 様子: 役割・場所・体力・今の作業・主な持ち物の数
//   - 足りない物: しばらく(40秒)集めようとしても足りない物(丸石・木材・鉄・石炭・食べ物など)
//   - 届けている所: 誰に何を届けに行っているか(ほかの人が同じ物を届けに行かないように)
//     2人が同時に決めてしまったら、先に決めた人(同じなら名前順)だけが行く
//   - 渡したあとは、投げた物を相手が拾うところ(take_item_entity)を見て「本当に届いたか」を確かめる
//     見えなかったときは、相手のファイルの持ち物が、渡した数以上に増えたかで確かめる
//
// 仲間の「足りない物」を、自分が余るほど持っていて、届けられる人の中で
// 一番近ければ、その人の所まで歩いて行って渡す。
// 30秒以上書き換えられていないファイルの人は、いない(止まっている)とみなす。
// ============================================================

const fs = require('fs')
const path = require('path')
const { FOODS } = require('./inventory')

const DIR = process.env.TEAM_DIR || require('../paths').root('team')
const INTERVAL = 5000 // 書く・読む間隔
const STALE = 30000 // これより古いファイルの人はいない
const WANT_AFTER = 40000 // この間ずっと足りなければ、仲間に頼む
const MAX_DISTANCE = 256 // これより遠い仲間には届けに行かない
const DELIVERY_TIME = 600000 // 届けに行くのをあきらめるまで(長くても)
const NO_PROGRESS = 90000 // この間ずっと相手に近づけなければ、あきらめる
const COOLDOWN = 120000 // 同じ人の同じ物を、続けて届けない
const CONFIRM_TIME = 30000 // 渡してから、相手が受け取ったのを確かめるまで待つ時間

const isLog = name => /_(log|stem)$/.test(name) && !name.startsWith('stripped_')

// 融通しあう物。units: その物が何個分になるか(原木1本 = 板材4枚)
// keep: 自分のために残しておく数。min: これより少ししか足りないなら頼まない(自分で集めた方が早い)
const RESOURCES = {
  stone: { min: 8, label: '丸石', keep: 32, units: name => (['cobblestone', 'cobbled_deepslate', 'blackstone'].includes(name) ? 1 : 0) },
  planks: { min: 8, label: '木材', keep: 24, units: name => (name.endsWith('_planks') ? 1 : isLog(name) ? 4 : 0) },
  iron: { min: 2, label: '鉄', keep: 6, units: name => (name === 'iron_ingot' || name === 'raw_iron' ? 1 : 0) },
  coal: { min: 4, label: '石炭', keep: 8, units: name => (name === 'coal' || name === 'charcoal' ? 1 : 0) },
  diamond: { min: 1, label: 'ダイヤ', keep: 5, units: name => (name === 'diamond' ? 1 : 0) },
  wool: { min: 1, label: '羊毛', keep: 3, units: name => (name.endsWith('_wool') ? 1 : 0) },
  food: { min: 3, label: '食べ物', keep: 10, units: name => (name in FOODS ? 1 : 0) }
}

class Team {
  constructor(bot, members) {
    this.bot = bot
    this.members = members // 仲間の名前
    this.wants = new Map() // 資源 -> { since, last, amount }
    this.mates = new Map() // 名前 -> 最後に読んだ様子
    this.delivery = null // { to, resource, amount, since }
    this.recent = new Map() // "名前:資源" -> この時刻までは届けない
    this.incomingUntil = new Map() // 資源 -> 仲間が届けに来ている(この時刻まで)
    this.nextUpdate = 0
    try { fs.mkdirSync(DIR, { recursive: true }) } catch (_) {}
  }

  get name() { return this.bot.username }
  get inventory() { return this.bot.inventory }

  // ==========================================================
  // 足りない物を覚える(survival が集めようとするたびに呼ぶ)
  // ==========================================================

  noteWant(resource, amount) {
    if (!RESOURCES[resource]) return
    const now = Date.now()
    const want = this.wants.get(resource)
    if (want && now - want.last < 15000) {
      want.last = now
      want.amount = amount
    } else {
      this.wants.set(resource, { since: now, last: now, amount })
    }
  }

  // 仲間に頼む物(しばらくずっと足りない物)
  needs() {
    const now = Date.now()
    const list = []
    for (const [resource, want] of this.wants) {
      if (now - want.last > 15000) { this.wants.delete(resource); continue }
      const have = this.count(resource)
      if (have >= want.amount) { this.wants.delete(resource); continue }
      if (now - want.since >= WANT_AFTER && want.amount - have >= RESOURCES[resource].min) list.push({ resource, amount: want.amount - have })
    }
    return list
  }

  // 持っている数(資源の単位で)
  count(resource) {
    const { units } = RESOURCES[resource]
    const inv = this.inventory
    return inv.slots.reduce((sum, item) => sum + (item && item.count ? units(inv.name(item) || '') * item.count : 0), 0)
  }

  // ほかの人にあげられる数
  spare(resource) {
    if (this.wants.has(resource)) return 0
    return Math.max(0, this.count(resource) - RESOURCES[resource].keep)
  }

  // ==========================================================
  // 様子を書く・読む
  // ==========================================================

  tick() {
    const now = Date.now()
    // 取りかかる場所が変わったら、仲間が同じ所に来ないよう、5秒を待たずに書く(1秒に1回まで)
    const w = this.workTarget()
    const k = w ? `${w.x},${w.y},${w.z}` : ''
    if (k !== this.workKey) {
      this.workKey = k
      this.workSince = now
      this.workDirty = true
    }
    if (this.workDirty && now - (this.lastWrite || 0) >= 1000 && this.bot.spawned) this.write()
    if (now < this.nextUpdate || !this.bot.spawned) return
    this.nextUpdate = now + INTERVAL
    // テスト用: TEAM_TEST_NEED=food:6 で、いつもその物が欲しいことにする
    if (process.env.TEAM_TEST_NEED) {
      const [resource, amount] = process.env.TEAM_TEST_NEED.split(':')
      if (this.count(resource) < Number(amount)) this.noteWant(resource, Number(amount))
    }
    this.read()
    this.updateDelivery()
    this.write()
  }

  write() {
    this.lastWrite = Date.now()
    this.workDirty = false
    const file = path.join(DIR, `${this.name}.json`)
    try {
      // 書きかけを読まれないよう、別名で書いてから置き換える
      fs.writeFileSync(file + '.tmp', JSON.stringify(this.status()))
      fs.renameSync(file + '.tmp', file)
    } catch (err) {
      if (!this.writeError) console.log('⚠️ チームのファイルを書けない:', err.message)
      this.writeError = true
    }
  }

  status() {
    const bot = this.bot
    const items = {}
    for (const resource of Object.keys(RESOURCES)) items[resource] = this.count(resource)
    const p = bot.pos
    return {
      name: this.name,
      // ゲームでの名前(Microsoft アカウントの bot は Xbox の名前になり、bot の名前と違う)
      game: bot.client?.profile?.name || null,
      role: bot.survival?.work?.role || '',
      time: Date.now(),
      dimension: bot.dimension || 0,
      pos: { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 },
      health: bot.health,
      task: bot.survival?.status?.() || bot.mode || '',
      home: bot.survival?.home || null,
      items,
      // 道具(つるはし・剣など)の名前
      tools: [...new Set(this.inventory.slots.map(item => item && this.inventory.name(item)).filter(name => /_(pickaxe|sword|axe|shovel|hoe)$/.test(name || '')))],
      needs: this.needs(),
      // 今取りかかっている場所(切っている木・掘っている鉱石など)。仲間は同じ所に来ない
      work: this.workTarget() && { ...this.workTarget(), since: this.workSince || 0 },
      // 使っているメモリ(MB)。長く動かしたときに増え続けていないかを見る
      mem: Math.round(process.memoryUsage().rss / 1048576),
      chunks: this.bot.world?.columns?.size ?? 0,
      delivery: this.delivery ? { to: this.delivery.to, resource: this.delivery.resource, amount: this.delivery.amount, since: this.delivery.since, state: this.delivery.state } : null
    }
  }

  read() {
    const now = Date.now()
    this.lastRead = now
    this.mates.clear()
    const games = new Map() // ゲームでの名前 -> 仲間の名前
    for (const name of this.members) {
      if (name === this.name) continue
      try {
        const mate = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))
        if (now - mate.time >= STALE) continue
        this.mates.set(name, mate)
        if (mate.name === name && typeof mate.game === 'string' && mate.game && mate.game !== name) games.set(mate.game, name)
        if (mate.delivery && mate.delivery.to === this.name) {
          this.incomingUntil.set(mate.delivery.resource, now + 20000)
          this.giver = { name, until: now + 20000 }
        }
      } catch (_) {}
    }
    this.syncGameNames(games)
  }

  // 仲間の Xbox の名前も、狙わない・やり返さない相手にする(LAN・フレンドのワールドでは、仲間がゲームでは
  // GainedKey4964 のような名前で見え、知らない人だと思って殴り合い、やり返し合っていた)。
  // ここで足した名前だけを覚えておき、仲間がいなくなった(ファイルが古い)・名前が変わったら外す
  syncGameNames(games) {
    const ignore = this.bot.ignore
    if (!ignore) return
    this.addedGames ||= new Set()
    for (const game of this.addedGames) {
      if (games.has(game)) continue
      ignore.delete(game)
      this.addedGames.delete(game)
    }
    for (const [game, name] of games) {
      if (ignore.has(game)) continue
      ignore.add(game)
      this.addedGames.add(game)
      console.log(`🤝 仲間 ${name} のゲームでの名前: ${game}(狙わない)`)
    }
  }

  workTarget() {
    const skills = this.bot.survival?.skills
    const p = skills?.dig?.pos || skills?.lastTarget
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null
  }

  // その場所のすぐ近く(r ブロック)で、仲間が作業しているか(同じ木・同じ鉱石を取り合わない)
  // 2人が同時に同じ所を選んだときは、先に選んだ方(同じなら名前順)が続け、もう1人がよける
  claimedByMate(p, r = 3) {
    const now = Date.now()
    // 5秒ごとの読み込みを待たずに、仲間の今の作業場所を読み直す(1秒に1回まで)
    if (now - (this.lastRead || 0) >= 1000) this.read()
    const dim = this.bot.dimension || 0
    const near = (w, q) => Math.abs(w.x - q.x) <= r && Math.abs(w.y - q.y) <= r + 3 && Math.abs(w.z - q.z) <= r
    const mine = this.workTarget()
    for (const mate of this.mates.values()) {
      const w = mate.work
      if (!w || (mate.dimension || 0) !== dim || !near(w, p)) continue
      if (mine && near(mine, w) && this.workSince && (this.workSince < (w.since || 0) || (this.workSince === (w.since || 0) && this.name < mate.name))) continue
      return mate.name
    }
    return null
  }

  // 仲間の今いる場所(わからなければ null)
  positionOf(name) {
    const mate = this.mates.get(name)
    return mate && (mate.dimension || 0) === (this.bot.dimension || 0) ? mate.pos : null
  }

  // 仲間が自分に届けに来ているか(その物なら、自分で掘った物でなくても拾う)
  // (渡し終わると相手のファイルから消えるので、見てから20秒は覚えておく)
  incoming(itemName) {
    const now = Date.now()
    for (const [resource, until] of this.incomingUntil) {
      if (until > now && RESOURCES[resource].units(itemName)) return true
    }
    return false
  }

  // 届けに来ている仲間がいれば、その名前(止まって待つため。歩き回ると追いつけない)
  // (届ける側は90秒近づけなければあきらめるので、ずっと待つことはない)
  giverComing() {
    const g = this.giver
    if (!g || g.until < Date.now() || !this.positionOf(g.name)) return null
    return g.name
  }

  // ==========================================================
  // 届けに行く
  // ==========================================================

  updateDelivery() {
    const bot = this.bot
    const now = Date.now()

    if (this.delivery) {
      const d = this.delivery
      const end = (why, cooldown = COOLDOWN) => {
        console.log(`🤝 ${d.to} への${RESOURCES[d.resource].label}: ${why}`)
        if (bot.giveTask && bot.giveTask.team) bot.giveTask = null
        this.recent.set(`${d.to}:${d.resource}`, now + cooldown)
        this.delivery = null
      }
      const mate = this.mates.get(d.to)

      // 渡したあと: 相手の持ち物が増えたか(相手のファイルで)確かめる
      if (d.state === 'handing' || d.state === 'handed') {
        // 自分の持ち物(サーバーから届いた数)が減っておらず、投げた物も見えなければ、投げられていない
        if (d.state === 'handed' && now - d.handedAt > 3000 && this.count(d.resource) >= d.mineBefore && !d.thrownAll.size) return end('⚠️ 投げられなかった', 20000)
        // 渡した数: 自分の持ち物が減った数と、投げたのを見た数の多い方
        const thrownTotal = [...d.thrownAll.values()].reduce((a, b) => a + b, 0)
        const given = Math.max(1, d.mineBefore - this.count(d.resource), thrownTotal)
        // 届ける約束の数(30個なら30個)。投げられたのが1個だけなら、1個拾われても「届いた」にしない
        const promised = d.amount
        // 投げた物を相手が全部拾うのを見た(一番確か)。一部だけ拾ったときは、まだ届いたことにしない
        if (d.state === 'handed' && d.picked >= promised) return end(`✅ 届いた(${d.to} が拾った: ${d.picked}/${promised}個)`)
        // 投げた分は全部拾われたが、約束の数に足りない(持ち物が足りなかった・投げられなかった分がある)
        // → 足りない分は、少ししてからまた届ける
        if (d.state === 'handed' && d.picked > 0 && d.picked >= given) return end(`⚠️ 一部だけ届いた(${d.picked}/${promised}個)。残りはまた届ける`, 5000)
        // 見えなかったとき: 相手の持ち物が、渡した数以上に増えたか
        // (自分で集めた分で増えたのを、届いたと間違えないように、1個増えただけでは届いたことにしない)
        const fresh = mate && mate.time > d.handedAt + 1000
        const have = mate?.items?.[d.resource] ?? 0
        if (fresh && d.state === 'handed' && have >= d.before + promised) return end(`✅ 届いた(${d.before} → ${have})`)
        // 拾ってもらえなかった: 少ししたら、また頼まれれば届けに行く
        if (now - d.handedAt > CONFIRM_TIME) {
          if (d.pickedByOther) return end(`⚠️ ${d.pickedByOther} が拾ってしまった`, 20000)
          if (d.picked > 0 || have > d.before) return end(`⚠️ 一部だけ届いた(${Math.max(d.picked, have - d.before)}/${promised}個)。残りはまた届ける`, 5000)
          if (mate && !(mate.needs || []).some(n => n.resource === d.resource)) return end('届いたかは分からないが、もう足りている')
          return end('⚠️ 受け取ったか確かめられなかった', 20000)
        }
        return
      }

      // 2人が同時に届けに行くと決めてしまった: 先に決めた人(同じなら名前順)だけが行く
      for (const other of this.mates.values()) {
        const od = other.delivery
        if (!od || od.to !== d.to || od.resource !== d.resource) continue
        if ((od.since || 0) < d.since || ((od.since || 0) === d.since && other.name < this.name)) return end(`${other.name} が届けるので、やめる`, COOLDOWN)
      }

      // 相手に近づけているか(相手も動くので、90秒ずっと近づけなければあきらめる)
      if (mate) {
        const far = Math.hypot(mate.pos.x - bot.pos.x, mate.pos.z - bot.pos.z)
        if (far < d.best - 2) { d.best = far; d.bestAt = now }
      }
      const task = bot.giveTask
      // 夜になったら地上を出歩かない(朝になってまだ欲しければ、また届ける)
      const night = bot.survival?.isNight?.() && !bot.survival?.isUnderground?.() && (bot.dimension || 0) === 0
      if (night && d.state === 'going') return end('夜になったので、朝にする', 30000)
      const why = !task ? 'やめた' : !task.team ? 'ほかの用事' : now - d.since > DELIVERY_TIME ? '時間切れ' : now - d.bestAt > NO_PROGRESS ? `${d.to} に近づけない` : !mate ? `${d.to} がいない` : null
      if (why) end(why)
      return
    }

    // ほかのことを頼まれている・戦っている・死んでいる間は行かない
    if (bot.giveTask || bot.comeTo || bot.followName || bot.target || bot.dead) return
    if ((bot.health || 20) < 12) return
    // 夜・穴にこもっている間は出歩かない
    if (bot.survival?.shelter || bot.survival?.isNight?.()) return

    const myPos = bot.pos
    const myDim = bot.dimension || 0
    for (const [name, mate] of this.mates) {
      if ((mate.dimension || 0) !== myDim) continue
      for (const need of mate.needs || []) {
        if ((this.recent.get(`${name}:${need.resource}`) || 0) > now) continue
        // もう誰かが届けに行っている
        if ([...this.mates.values()].some(m => m.delivery && m.delivery.to === name && m.delivery.resource === need.resource)) continue
        const amount = Math.min(need.amount, 64)
        const enough = s => s >= Math.min(amount, 8)
        if (!enough(this.spare(need.resource))) continue
        // 届けられる人の中で、自分が一番近いか(同じ距離なら名前順)
        const dist = p => Math.hypot(p.x - mate.pos.x, p.z - mate.pos.z)
        const mine = dist(myPos)
        if (mine > MAX_DISTANCE) continue
        const closer = [...this.mates.values()].some(other => {
          if (other.name === name || other.delivery || (other.dimension || 0) !== myDim) return false
          const spare = (other.items?.[need.resource] || 0) - RESOURCES[need.resource].keep
          if (!enough(spare) || (other.needs || []).some(n => n.resource === need.resource)) return false
          const d = dist(other.pos)
          return d < mine || (d === mine && other.name < this.name)
        })
        if (closer) continue
        this.startDelivery(name, need.resource, Math.min(amount, this.spare(need.resource)))
        return
      }
    }
  }

  startDelivery(to, resource, amount) {
    const { label, units } = RESOURCES[resource]
    // 渡す物(単位で amount 分)。板材より原木の方が多ければ原木で渡す
    const inv = this.inventory
    const counts = {}
    for (const item of inv.slots) {
      const name = item && inv.name(item)
      if (name && units(name) && item.count) counts[name] = (counts[name] || 0) + item.count
    }
    const items = []
    let left = amount
    for (const [name, count] of Object.entries(counts).sort((a, b) => units(b[0]) * b[1] - units(a[0]) * a[1])) {
      if (left <= 0) break
      const n = Math.min(count, Math.ceil(left / units(name)))
      items.push({ match: name, count: n })
      left -= n * units(name)
    }
    if (!items.length) return
    console.log(`🤝 ${to} に${label}を届ける(${items.map(i => `${i.match} x${i.count}`).join(', ')})`)
    this.bot.say(`${to} さん、${label}を持っていきます`)
    this.delivery = { to, resource, amount, since: Date.now(), state: 'going', best: Infinity, bestAt: Date.now() }
    // team: 仲間の欲しい物を届ける仕事(届け終わったら delivery を消す) / board: 見えなくても team/ の場所へ向かう
    // (あきらめる時刻は、近づけているかを見て updateDelivery が決める)
    this.bot.giveTask = { name: to, items, label, after: 0, until: Date.now() + DELIVERY_TIME, team: true, board: true }
    // ほかの仲間が同じ物を届けに行かないよう、すぐ書く
    this.write()
  }

  // 投げ始めた(bot.js から)。このときの相手の持ち物の数を覚えて、あとで増えたか比べる
  handing() {
    const d = this.delivery
    if (!d) return
    d.state = 'handing'
    d.handedAt = Date.now()
    d.before = this.mates.get(d.to)?.items?.[d.resource] ?? 0
    d.mineBefore = this.count(d.resource)
    d.thrown = new Map() // 投げたアイテムの id -> 数(まだ拾われていない物)
    d.thrownAll = new Map() // 投げたアイテム全部
    d.taken = new Map() // 拾われた知らせが来たアイテムの id -> 拾った人(消えるまで数えない)
    d.picked = 0
    d.pickedByOther = null
  }

  // 投げた直後にすぐそばに出たアイテム(届ける物なら、投げた物として覚える)
  noteThrown(id, itemName, count) {
    const d = this.delivery
    if (!d || !d.thrown || Date.now() - d.handedAt > 5000) return
    if (itemName && RESOURCES[d.resource].units(itemName)) {
      d.thrown.set(id, count * RESOURCES[d.resource].units(itemName))
      d.thrownAll.set(id, count * RESOURCES[d.resource].units(itemName))
    }
  }

  // 誰かがアイテムを拾った
  // (持ち物がいっぱいで一部だけ拾ったときは、アイテムが残る。消えたときに全部拾ったと数える)
  notePickup(id, takerName) {
    const d = this.delivery
    if (!d || !d.thrown || !d.thrown.has(id)) return
    d.taken.set(id, takerName || '誰か')
  }

  // アイテムが消えた(拾われた・燃えた・時間で消えた)
  noteGone(id) {
    const d = this.delivery
    if (!d || !d.thrown || !d.thrown.has(id)) return
    const taker = d.taken.get(id)
    if (taker === d.to) d.picked += d.thrown.get(id)
    else if (taker && taker !== this.name) d.pickedByOther = taker
    d.thrown.delete(id)
  }

  // 投げ終わった
  handed() {
    const d = this.delivery
    if (!d || d.state !== 'handing') return
    d.state = 'handed'
    d.handedAt = Date.now()
  }

  // ==========================================================
  // みんなの様子(!チーム)
  // ==========================================================

  summary() {
    this.read()
    const lines = [this.status(), ...this.mates.values()].map(m => {
      const dims = ['', '(ネザー)', '(エンド)']
      const items = Object.entries(m.items || {}).filter(([, n]) => n > 0).map(([r, n]) => `${RESOURCES[r]?.label || r}${n}`).join(' ')
      const needs = (m.needs || []).map(n => `${RESOURCES[n.resource]?.label || n.resource}${n.amount}`).join(' ')
      const delivery = m.delivery ? ` → ${m.delivery.to}に${RESOURCES[m.delivery.resource]?.label}` : ''
      return `${m.name}: ${m.task}${dims[m.dimension] || ''} 体力${Math.round(m.health ?? 0)}${needs ? ` 欲しい:${needs}` : ''}${delivery} [${items}]`
    })
    return lines
  }
}

module.exports = { Team, RESOURCES }
