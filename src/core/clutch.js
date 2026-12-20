// ============================================================
// 水バケツ着地: 高い所から落ちたとき、地面に着く直前に水を置いて助かり、水をすくい直す
// ============================================================

const PLACE_REACH = 5 // 目から地面までがこれより近づいたら置く
const MIN_DAMAGE = 4 // これより小さい傷なら、水は使わない(体力が少ないときは別)

class Clutch {
  constructor(bot) {
    this.bot = bot
    this.water = null // 置いた水 { x, y, z, at }
    this.tries = 0
  }

  // 体の真下の、最初にぶつかる所。{ y: 上の面, block: 座標, soft: 落ちても痛くない }。分からなければ null
  landing(pos = this.bot.pos) {
    const world = this.bot.world
    const r = 0.3
    let best = null
    for (const [dx, dz] of [[0, 0], [r, r], [r, -r], [-r, r], [-r, -r]]) {
      const x = Math.floor(pos.x + dx)
      const z = Math.floor(pos.z + dz)
      if (!world.isLoaded(x, z)) return null
      for (let y = Math.floor(pos.y); y > pos.y - 120 && y >= -64; y--) {
        const b = world.getBlock(x, y, z)
        if (!b) return null
        const soft = /water|slime|hay_block|web|ladder|vine|scaffolding|powder_snow|honey|sweet_berry/.test(b.name)
        if (!soft && !b.boxes.length) continue
        const top = b.boxes.length ? y + Math.max(...b.boxes.map(q => q[4] ?? 1)) : y + 1
        if (top > pos.y + 0.01) continue
        if (!best || top > best.y) best = { y: top, block: { x, y, z }, soft, center: dx === 0 && dz === 0 }
        break
      }
    }
    return best
  }

  // 1 tick。何かしている間は true(ほかのことを考えない)
  step() {
    const bot = this.bot
    const inv = bot.inventory
    if (this.water) return this.pickUp()
    const body = bot.body
    if (body.onGround || body.inWater || body.gliding || bot.flying || body.vel.y > -0.4) return false
    if (bot.dimension === 1 || bot.isCreative?.()) return false // ネザーでは水が消える
    const slot = inv.find('water_bucket')
    if (slot < 0) return false
    // 横に流れていることがあるので、着くころの場所の真下を見る(前は今の真下に置いて、隣のマスに落ちて傷ついた)
    const near = this.landing()
    if (!near) return false
    const ticks = Math.min(20, Math.max(0, (bot.pos.y - near.y) / -body.vel.y))
    const drift = (1 - 0.91 ** ticks) / 0.09
    const spot = { x: bot.pos.x + body.vel.x * drift, y: bot.pos.y, z: bot.pos.z + body.vel.z * drift }
    const land = this.landing(spot)
    if (!land || land.soft) return false
    const damage = (body.fallDistance || 0) + (bot.pos.y - land.y) - 3
    if (damage < MIN_DAMAGE && damage < bot.health - 1) return false

    if (!this.falling) { this.falling = true; console.log(`🪣 落ちている(あと ${(bot.pos.y - land.y).toFixed(0)} ブロック)。水バケツで着地する`) }
    // 横に動かず、真下を向いて、バケツを持つ
    bot.controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
    bot.path = null
    bot.wantPitch = 90
    if (inv.isBusy() && inv.selected !== slot) return true
    if (!inv.hold(slot)) return true

    if (bot.eyePos().y - land.y > PLACE_REACH || bot.sentPitch < 75) return true
    const at = { x: land.block.x, y: Math.floor(land.y + 0.001), z: land.block.z }
    const frac = v => Math.min(0.99, Math.max(0.01, v))
    bot.survival.skills.clickBlock(land.block, 1, { x: frac(spot.x - land.block.x), y: land.y - land.block.y, z: frac(spot.z - land.block.z) })
    // 返事を待つと間に合わないので、置けたものとして動く(置けていなければ、サーバーが元のブロックを送ってくる)
    const hash = bot.world.defaultHashes.get('water')
    if (hash !== undefined) bot.world.setBlock(at.x, at.y, at.z, hash)
    this.water = { ...at, at: bot.ticks }
    this.tries = 0
    console.log('🪣 水を置いた')
    return true
  }

  // 着いたら、置いた水をすくう(3 秒でやめる)
  pickUp() {
    const bot = this.bot
    const inv = bot.inventory
    const w = this.water
    const done = why => { this.water = null; this.falling = false; console.log(`🪣 ${why}`); return false }
    const age = bot.ticks - w.at
    if (age < 8) { bot.wantPitch = 90; return true }
    if (inv.count('water_bucket') > 0 && !/water/.test(bot.world.getBlock(w.x, w.y, w.z)?.name || '')) return done('水をすくって戻した')
    if (age > 60 || bot.dead) return done(inv.count('water_bucket') > 0 ? '着地した' : '水をすくえなかった')
    const slot = inv.find('bucket')
    if (slot < 0) return true
    if (!inv.hold(slot)) return true
    if (!bot.survival.skills.aimAt({ x: w.x + 0.5, y: w.y + 0.3, z: w.z + 0.5 }) && age < 20) return true
    if (bot.ticks - (this.lastTry || -100) < 6) return true
    this.lastTry = bot.ticks
    if (this.tries++ % 2 === 0) bot.survival.skills.clickBlock({ x: w.x, y: w.y, z: w.z }, 1)
    else inv.useHeldItem(bot.eyePos())
    return true
  }
}

module.exports = { Clutch }
