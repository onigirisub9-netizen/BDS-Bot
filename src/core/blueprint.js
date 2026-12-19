// ============================================================
// 設計図どおりに建てる
//
// blueprints/名前.json を読む。書き方:
//   {
//     "name": "見張り台",
//     "palette": { "#": "cobblestone", "P": "oak_planks" },   // 1文字 -> ブロック
//     "layers": [ ["###", "# #", "###"], ... ],              // 下の層から。行が z、文字が x
//     "offsets": { "5": [-1, -1] }                            // (省略可) 層ごとのずらし [x, z]
//   }
// 空白・「.」は何も置かない(空いたまま)。
// 下の層から順に、1ブロックずつ置く。もう正しいブロックがある所は飛ばす。
// ============================================================

const fs = require('fs')
const path = require('path')
const { distance3 } = require('./skills')

const DIR = require('../paths').blueprints()

class Blueprints {
  constructor(survival) {
    this.survival = survival
    this.job = null // { name, origin, blocks: [{x,y,z,name}], done }
  }

  get bot() { return this.survival.bot }
  get skills() { return this.survival.skills }
  get world() { return this.survival.world }
  get inventory() { return this.survival.inventory }

  list() {
    try {
      return fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
    } catch (_) {
      return []
    }
  }

  load(name) {
    const file = path.join(DIR, name.replace(/[^\w\-ぁ-んァ-ヶ一-龠]/g, '') + '.json')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const blocks = []
    data.layers.forEach((rows, y) => {
      const [ox, oz] = (data.offsets && data.offsets[y]) || [0, 0]
      rows.forEach((row, z) => {
        ;[...row].forEach((ch, x) => {
          if (ch === ' ' || ch === '.') return
          // "_" は「空気にする」(ふさいでいる自然のブロックを掘る)
          const block = ch === '_' ? 'air' : data.palette[ch]
          if (!block) throw new Error(`palette にない文字: ${ch}`)
          blocks.push({ dx: x + ox, dy: y, dz: z + oz, name: block })
        })
      })
    })
    return { title: data.name || name, blocks }
  }

  // origin(足元)を角にして建て始める
  start(name, origin) {
    const { title, blocks } = this.load(name)
    const o = { x: Math.floor(origin.x) + 1, y: Math.floor(origin.y), z: Math.floor(origin.z) + 1 }
    this.job = {
      title,
      blocks: blocks.map(b => ({ x: o.x + b.dx, y: o.y + b.dy, z: o.z + b.dz, name: b.name })),
      warned: 0
    }
    // 必要な材料
    const need = {}
    for (const b of this.job.blocks) if (b.name !== 'air') need[b.name] = (need[b.name] || 0) + 1
    return { title, count: blocks.length, need }
  }

  // 座標の決まったブロックの一覧から建て始める(!shape)
  startBlocks(title, blocks) {
    this.job = { title, blocks: blocks.map(b => ({ ...b })), warned: 0 }
    const need = {}
    for (const b of this.job.blocks) if (b.name !== 'air') need[b.name] = (need[b.name] || 0) + 1
    return { title, count: blocks.length, need }
  }

  // 置く物と持ち物のアイテム名の対応(ブロック名とアイテム名が違う物)
  itemFor(block) {
    if (block === 'torch') return name => name === 'torch'
    return name => name === block
  }

  step() {
    const job = this.job
    if (!job) return null
    const skills = this.skills
    const inv = this.inventory

    // 残り(まだ正しくない所)。下の層から
    const isRight = b => {
      const here = this.world.getBlock(b.x, b.y, b.z)
      if (b.name === 'air') return !here || here.boxes.length === 0
      return (here?.name || '') === b.name
    }
    const wrong = job.blocks.filter(b => !isRight(b))
    const remaining = wrong.filter(b => !skills.isUnreachable(b))
    if (wrong.length > 0 && remaining.length === 0) {
      // 置けない所しか残っていない: しばらく待って(後回しが解けたらまた試す)、2分たったらあきらめる
      if (!job.stuckSince && process.env.DEBUG) console.log('[debug] 置けない所: ' + wrong.map(b => `${b.name}@${b.x},${b.y},${b.z}(今:${this.world.getBlock(b.x, b.y, b.z)?.name})`).join(' '))
      job.stuckSince = job.stuckSince || Date.now()
      if (Date.now() - job.stuckSince > 120000) {
        this.bot.say(`「${job.title}」の ${wrong.length} か所が置けないので、やめます`)
        this.job = null
        job.failed = true
      }
      return null
    }
    job.stuckSince = 0
    if (wrong.length === 0) {
      console.log(`🏗️ 「${job.title}」が建った`)
      this.bot.say(job.title.startsWith('消す: ') ? `「${job.title.slice(4)}」を消し終わりました` : `「${job.title}」を建て終わりました`)
      this.job = null
      return null
    }
    // 下の段から。同じ段では、近くて今向いている方向に近い所から(人のように端から順に置く。
    // 近い順だけだと、前後左右に首を振り続けて、2秒で 500度以上回っていた)
    const bot = this.bot
    const cost = b => {
      const dx = b.x + 0.5 - bot.pos.x
      const dz = b.z + 0.5 - bot.pos.z
      const yaw = Math.atan2(-dx, dz) * 180 / Math.PI
      const turn = Math.abs(((yaw - (bot.yaw || 0)) % 360 + 540) % 360 - 180)
      return distance3(b, bot.pos) + turn / 45
    }
    remaining.sort((a, b) => a.y - b.y || cost(a) - cost(b))

    // 持っている材料で置ける所(一度決めたら、置き終わるまで変えない。動くたびに選び直すとうろうろする)
    const canPlace = b => b.name === 'air' || inv.count(this.itemFor(b.name)) > 0
    const keep = job.current && remaining.find(b => b.x === job.current.x && b.y === job.current.y && b.z === job.current.z && canPlace(b))
    const target = keep || remaining.find(canPlace)
    job.current = target || null
    if (!target) {
      // 材料が足りない
      if (!this.bot.isCreative?.() && Date.now() - job.warned > 60000) {
        const missing = {}
        for (const b of remaining) missing[b.name] = (missing[b.name] || 0) + 1
        this.bot.say(`「${job.title}」の材料が足りません: ` + Object.entries(missing).map(([n, c]) => `${n} x${c}`).join(', '))
        job.warned = Date.now()
      }
      // クリエイティブなら、クリエイティブの持ち物から出す
      if (this.bot.isCreative?.()) return this.survival.creativeSupplyStep([...new Set(remaining.map(b => b.name).filter(n => n !== 'air'))])
      // 丸石・板材なら自分で集める
      if (remaining.some(b => b.name === 'cobblestone')) return this.survival.gatherStoneStep()
      if (remaining.some(b => b.name.endsWith('_planks'))) return this.survival.obtain('planks', 16)
      return null
    }

    // 中のブロックが置く場所をふさいでいたらどける(自然の物だけ)
    const here = this.world.getBlock(target.x, target.y, target.z)
    if (here && here.boxes.length > 0) {
      // (force: !shape undo で、自分が建てた物を消すとき)
      if (!target.force && !skills.isNatural(target)) {
        skills.markUnreachable(target, 600000)
        return { label: `建築: ${job.title}`, run: () => {} }
      }
      return { label: `建築: ${job.title}(どける)`, run: () => { if (skills.mine(target) === false) skills.markUnreachable(target, 120000) } }
    }

    return {
      label: `建築: ${job.title}(残り ${remaining.length})`,
      run: () => {
        const center = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }
        if (distance3(this.bot.eyePos(), center) > 4.2) {
          if (skills.walkTo({ x: target.x, y: target.y, z: target.z }, 3) === false) skills.markUnreachable(target, 120000)
          return
        }
        const result = skills.placeAt(target, this.itemFor(target.name))
        if (result === false) skills.markUnreachable(target, 60000)
      }
    }
  }
}

module.exports = { Blueprints }
