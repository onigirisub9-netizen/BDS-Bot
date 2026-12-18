// ============================================================
// Bedrock Crystal PvP (CPvP) コントローラ
//
// 本物のクライアント(bedrock-protocol)として動作し、アドオンではなく
// 実際のプレイヤー操作(ホットバー切替・視点合わせ・黒曜石設置・エンドクリスタル
// 設置/起爆・サラウンド・トーテム即持ち替え・防爆位置取り)を行う。
// ============================================================

const {
  armorStats,
  estimateCrystalDamage,
  entityOverlapsBlock,
  findPlaceSupport,
  evaluateCrystalSpots
} = require('./combat')

// 相手の防具がまだ分からないとき(mob_armor_equipment が届く前)の仮の値
const DEFAULT_ENEMY_ARMOR = { defense: 14, toughness: 2, epf: 4 }

function distance3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function horizontalDistance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

function yawTo(from, to) {
  return -Math.atan2(to.x - from.x, to.z - from.z) * 180 / Math.PI
}

class Cpvp {
  constructor(bot) {
    this.bot = bot
    this.enabled = process.env.CPVP === '1'
    this.surroundEnabled = process.env.CPVP_SURROUND !== '0'
    this.lastActionTick = -100
    this.placedObsidian = new Map() // "x,y,z" -> tick
    this.placedCrystal = new Map() // "x,y,z" -> tick
    this.crystalGap = 0
    this.lastSurroundTick = -100
    this.surroundGapTicks = 0
    this.lastHotbarTick = -100
    this.survivalWas = null // !cpvp on/off で、入れる前のサバイバル設定を覚えておく(commands.js)
  }

  isActive() {
    return this.enabled || process.env.CPVP === '1'
  }

  selfEntity() {
    const b = this.bot
    return { pos: b.pos, width: 0.6, height: 1.8 }
  }

  selfArmor() {
    const inv = this.bot.inventory
    return armorStats(
      inv.armor,
      it => inv.name(it),
      it => inv.itemTags(it).ench || []
    )
  }

  // 相手の実際の防具(mob_armor_equipment で届いていれば)。まだ分からなければ仮の値
  enemyArmor(target) {
    return target?.armor || DEFAULT_ENEMY_ARMOR
  }

  hasTotemOffhand() {
    const inv = this.bot.inventory
    return inv.name(inv.offhand) === 'totem_of_undying'
  }

  // サラウンド・CPvP 用のホットバー準備(クリスタル・黒曜石・金リンゴ・トーテム)
  prepareHotbar() {
    const inv = this.bot.inventory
    if (inv.isBusy() || this.bot.ticks - this.lastHotbarTick < 4) return false
    this.lastHotbarTick = this.bot.ticks
    if (inv.prepareHotbar()) return true
    // 金リンゴもホットバーになければ入れておく
    for (const [name, preferred] of [['enchanted_golden_apple', 3], ['golden_apple', 2]]) {
      const slot = inv.find(name)
      if (slot >= 9 && (inv.badSlots.get(preferred) || 0) < Date.now()) {
        inv.swapSlots(slot, preferred)
        return true
      }
    }
    return false
  }

  // 足元にクリスタルが置かれた時の防御(間に黒曜石を置く / 離れる)
  defendAgainstCrystal() {
    const bot = this.bot
    const inv = bot.inventory
    const skills = bot.survival.skills
    const self = this.selfEntity()
    const armor = this.selfArmor()
    const hasTotem = this.hasTotemOffhand()

    let worst = null
    let worstDmg = 0
    for (const e of bot.entities.values()) {
      if (e.name !== 'ender_crystal') continue
      if (distance3(e.pos, bot.pos) > 6.5) continue
      const dmg = estimateCrystalDamage(bot.world, e.pos, self, { armor })
      if (dmg > worstDmg) {
        worstDmg = dmg
        worst = e
      }
    }
    if (!worst) return false

    const dangerous = (!hasTotem && worstDmg >= bot.health - 2) || worstDmg >= Math.max(10, bot.health * 0.65)
    if (!dangerous) return false

    // 自分とクリスタルの間の足元マスに黒曜石を置いてダメージを遮る
    if (inv.count('obsidian') > 0 && !inv.isBusy()) {
      const fx = Math.floor(bot.pos.x)
      const fy = Math.floor(bot.pos.y + 0.01)
      const fz = Math.floor(bot.pos.z)
      const dx = Math.sign(Math.round(worst.pos.x - (fx + 0.5)))
      const dz = Math.sign(Math.round(worst.pos.z - (fz + 0.5)))
      const blockCells = []
      if (dx !== 0) blockCells.push({ x: fx + dx, y: fy, z: fz })
      if (dz !== 0) blockCells.push({ x: fx, y: fy, z: fz + dz })
      for (const cell of blockCells) {
        const cur = bot.world.getBlock(cell.x, cell.y, cell.z)
        if (!cur || (cur.name && cur.name !== 'air' && !/water|lava/.test(cur.name))) continue
        if (entityOverlapsBlock(self, cell)) continue
        const support = findPlaceSupport(bot.world, bot.eyePos(), cell, 4.5)
        if (!support) continue
        if (this.placeFast(cell, 'obsidian', support)) return true
      }
    }

    // 置けない・間に合わないならクリスタルから離れる
    bot.moveToward(yawTo(worst.pos, bot.pos), { sprint: bot.hunger > 6 })
    return true
  }

  // 足元の四方を黒曜石で囲う(サラウンド)。何か操作したら true
  surroundStep() {
    if (!this.surroundEnabled || !this.isActive()) return false
    const bot = this.bot
    const inv = bot.inventory
    if (!bot.body.onGround || bot.body.inWater || inv.count('obsidian') === 0) return false
    // (crystalGap と同じ理由で、人っぽいときは 0.15秒ちょうどにしない。5〜8 tick でばらつかせる)
    const surroundGap = bot.humanPvp() ? (this.surroundGapTicks ||= 5 + Math.floor(Math.random() * 4)) : 1
    if (this.bot.ticks - this.lastSurroundTick < surroundGap) return false

    const fx = Math.floor(bot.pos.x)
    const fy = Math.floor(bot.pos.y + 0.01)
    const fz = Math.floor(bot.pos.z)
    const self = this.selfEntity()
    const eye = bot.eyePos()

    const missing = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cell = { x: fx + dx, y: fy, z: fz + dz }
      const b = bot.world.getBlock(cell.x, cell.y, cell.z)
      if (!b || (b.boxes && b.boxes.length > 0)) continue
      missing.push(cell)
    }
    if (missing.length === 0) return false

    // 自分の当たり判定が隣マスにはみ出していたら、ブロック中央へ少し寄る
    const center = { x: fx + 0.5, z: fz + 0.5 }
    const overlap = missing.some(c => entityOverlapsBlock(self, c))
    if (overlap && horizontalDistance(bot.pos, center) > 0.14) {
      bot.moveToward(yawTo(bot.pos, { x: center.x, y: bot.pos.y, z: center.z }), { sprint: false })
      return true
    }

    const nowTick = bot.ticks
    for (const cell of missing) {
      if (entityOverlapsBlock(self, cell)) continue
      const key = `${cell.x},${cell.y},${cell.z}`
      if (nowTick - (this.placedObsidian.get(key) || -100) < 4) continue
      const support = findPlaceSupport(bot.world, eye, cell, 4.5)
      if (!support) continue
      if (this.placeFast(cell, 'obsidian', support)) {
        this.lastSurroundTick = nowTick
        this.surroundGapTicks = 0
        return true
      }
    }
    return false
  }

  // 非ブロッキングで高速に黒曜石を置く(skills.job で 1.5 秒止めない)
  placeFast(cell, itemName, support) {
    const bot = this.bot
    const inv = bot.inventory
    const skills = bot.survival.skills
    const key = `${cell.x},${cell.y},${cell.z}`
    if (bot.ticks - (this.placedObsidian.get(key) || -100) < 3) return false

    const slot = inv.find(itemName)
    if (slot < 0) return false
    if (!inv.hold(slot)) return true // ホットバーへ持ち替え中
    if (!skills.aimAt(support.point)) return true // 視点合わせ中

    skills.clickBlock(support.pos, support.face, support.clickPos)
    this.placedObsidian.set(key, bot.ticks)
    if (this.placedObsidian.size > 200) this.placedObsidian.clear()
    if (process.env.DEBUG) console.log(`⬛ [CPvP] 黒曜石を設置 (${cell.x}, ${cell.y}, ${cell.z})`)
    return true
  }

  // メインのクリスタル PvP ステップ。何か行動したら true
  step(target) {
    const bot = this.bot
    const inv = bot.inventory
    const skills = bot.survival.skills
    const hasCrystalItem = inv.count('end_crystal') > 0
    const nearCrystal = bot.nearestEntity(e => e.name === 'ender_crystal', 6.5)

    if (!hasCrystalItem && !nearCrystal) return false

    const skip = why => {
      if (process.env.DEBUG && bot.ticks - (this.whyTick || 0) >= 40) {
        this.whyTick = bot.ticks
        console.log(`[debug] [CPvP] 待機: ${why}`)
      }
      return false
    }

    const hasTotem = this.hasTotemOffhand()
    if (bot.health <= 8 && !hasTotem) return skip(`体力 ${bot.health.toFixed(0)} (トーテムなし)`)

    const dist = distance3(target.pos, bot.pos)
    if (dist > 7.5) return skip(`距離 ${dist.toFixed(1)}`)

    // クリスタル爆発から身を守る
    if (this.defendAgainstCrystal()) return true

    // 人っぽいモード(公開サーバー)と高速モード(ローカル/CPVP)で間隔を調整
    // (0.15秒ちょうど(3 tick)は自動クリスタルに見えるので、5〜8 tick(0.25〜0.4秒)でばらつかせる)
    const human = bot.humanPvp()
    const gap = human ? (this.crystalGap ||= 5 + Math.floor(Math.random() * 4)) : 1
    if (bot.ticks - this.lastActionTick < gap) {
      // 待っている間に距離を保つ。何もしていないので false(剣を振る隙を殺さない。
      // ここを true にしていたら、相手との間隔を保つだけの tick でも bot.js の近接攻撃(下の d<2.2)まで
      // 届かず、クリスタル同士が間合いを取り続けて何十秒も当て合わなかった(duel.js の実戦テストで確認))
      this.maintainSpacing(target, dist)
      return false
    }

    const eye = bot.eyePos()
    const self = this.selfEntity()
    const selfArmor = this.selfArmor()
    const maxSelf = Number(process.env.CPVP_MAX_SELF || (hasTotem ? 11 : Math.min(8, Math.max(2, bot.health - 3))))
    const minDmg = Number(process.env.CPVP_MIN_DMG || (target.pos && dist < 4 ? 3.5 : 4.5))

    // 1. 相手の近くにある既存クリスタルを即座に起爆する
    let bestCrystal = null
    let bestCrystalScore = -Infinity
    for (const e of bot.entities.values()) {
      if (e.name !== 'ender_crystal') continue
      const cEyeDist = distance3({ x: e.pos.x, y: e.pos.y + 1.0, z: e.pos.z }, eye)
      if (cEyeDist > 5.0) continue
      const enemyDmg = estimateCrystalDamage(bot.world, e.pos, target, { armor: this.enemyArmor(target) })
      if (enemyDmg < minDmg) continue
      const selfDmg = estimateCrystalDamage(bot.world, e.pos, self, { armor: selfArmor })
      if (!hasTotem && selfDmg >= bot.health - 1.5) continue
      if (selfDmg > maxSelf && enemyDmg < 18) continue
      const score = enemyDmg - selfDmg * 1.15
      if (score > bestCrystalScore) {
        bestCrystalScore = score
        bestCrystal = e
      }
    }

    if (bestCrystal) {
      const aimPoint = { x: bestCrystal.pos.x, y: bestCrystal.pos.y + 1.0, z: bestCrystal.pos.z }
      if (!skills.aimAt(aimPoint)) {
        this.maintainSpacing(target, dist)
        return true
      }
      if (human && !bot.lookRayHits({ ...bestCrystal, width: 2, height: 2 }, 6)) {
        this.maintainSpacing(target, dist)
        return true
      }
      bot.swingArm()
      bot.sendAttack(bestCrystal)
      this.lastActionTick = bot.ticks
      this.crystalGap = 0
      console.log(`💥 クリスタルを起爆 → ${target.name}`)
      return true
    }

    if (!hasCrystalItem) return false

    // 2. クリスタルを置く(既存の黒曜石/岩盤) or 3. 黒曜石を置いて足場を作る
    const choice = evaluateCrystalSpots(bot.world, [self, ...bot.entities.values()], self, eye, target, {
      reach: 4.5,
      minDamage: minDmg,
      maxSelfDamage: maxSelf,
      selfArmor,
      enemyArmor: this.enemyArmor(target),
      hasObsidian: inv.count('obsidian') > 0,
      hasCrystal: true,
      canSuicide: false,
      selfHealth: bot.health
    })

    if (choice?.kind === 'crystal') {
      const base = choice.base
      const cKey = `${base.x},${base.y},${base.z}`
      if (bot.ticks - (this.placedCrystal.get(cKey) || -100) < 3) {
        // 直前に同じ場所へ置いたのを数える間だけで、何もしていないので false(剣を振る隙を殺さない)
        this.maintainSpacing(target, dist)
        return false
      }
      const slot = inv.find('end_crystal')
      if (!inv.hold(slot)) return true
      const point = { x: base.x + 0.5, y: base.y + 1.0, z: base.z + 0.5 }
      if (!skills.aimAt(point)) {
        this.maintainSpacing(target, dist)
        return true
      }
      skills.clickBlock(base, 1, { x: 0.5, y: 1, z: 0.5 })
      this.placedCrystal.set(cKey, bot.ticks)
      if (this.placedCrystal.size > 200) this.placedCrystal.clear()
      this.lastActionTick = bot.ticks
      this.crystalGap = 0
      console.log(`🔮 クリスタル設置 (${base.x}, ${base.y + 1}, ${base.z}) 予想ダメ=${choice.enemyDmg.toFixed(1)}/自傷=${choice.selfDmg.toFixed(1)}`)
      return true
    }

    if (choice?.kind === 'obsidian') {
      if (this.placeFast(choice.base, 'obsidian', choice.support)) {
        this.lastActionTick = bot.ticks
        this.crystalGap = 0
        this.maintainSpacing(target, dist)
        return true
      }
    }

    // 置ける場所がなく、サラウンドが欠けていれば足元を固める
    if (this.surroundStep()) return true

    return skip('有効な設置位置なし')
  }

  maintainSpacing(target, dist) {
    const bot = this.bot
    if (dist < 2.2) {
      bot.moveToward(yawTo(target.pos, bot.pos), { sprint: false })
    } else if (dist > 4.6) {
      bot.moveToward(yawTo(bot.pos, target.pos), { sprint: bot.hunger > 6 })
    }
  }
}

module.exports = { Cpvp }
