'use strict'
// 空腹と食べること(統合版の人・Java 版の人どちらにも使う)
//   food(満腹度 0〜20)・saturation(隠れ満腹度)・exhaustion(疲れ。4 たまると満腹度が 1 へる)
//   満腹度 18 以上で体力が少しずつ戻る。0 だと少しずつ減る(難しさで下限が変わる)
//   食べ物の数値は minecraft-data の foods(Java の値。統合版も同じ)
let FOODS = null
function foods() {
  if (FOODS) return FOODS
  FOODS = new Map()
  try {
    const d = require('minecraft-data')('1.21.11') || require('minecraft-data')('26.1')
    for (const f of d.foodsArray) FOODS.set(f.name, { food: f.foodPoints, sat: f.saturation > 20 ? f.saturation / 10 : f.saturation })
  } catch (_) {}
  // (統合版だけの名前)
  if (FOODS.has('cooked_beef')) FOODS.set('steak', FOODS.get('cooked_beef'))
  if (FOODS.has('golden_apple')) FOODS.set('appleenchanted', FOODS.get('enchanted_golden_apple') || FOODS.get('golden_apple'))
  return FOODS
}
// 満腹でも食べられる物
const ALWAYS = new Set(['golden_apple', 'enchanted_golden_apple', 'appleenchanted', 'chorus_fruit', 'honey_bottle', 'suspicious_stew'])
// 食べたあとに入れ物が残る物
const LEFTOVER = { mushroom_stew: 'bowl', rabbit_stew: 'bowl', beetroot_soup: 'bowl', suspicious_stew: 'bowl', honey_bottle: 'glass_bottle' }
// 食べるのにかかる tick(Java の人用。ふつうは 32)
const EAT_TICKS = { dried_kelp: 16 }

function init(p, saved) {
  p.food = saved?.food ?? 20
  p.saturation = saved?.saturation ?? 5
  p.exhaustion = 0
  p.foodTick = 0
}

function isFood(name) { return foods().has(name) }
function canEat(p, name) {
  const f = foods().get(name)
  if (!f) return false
  return p.gamemode === 'creative' || p.food < 20 || ALWAYS.has(name)
}

function exhaust(p, amount) {
  if (!p.alive || p.gamemode === 'creative' || p.gamemode === 'spectator') return
  p.exhaustion = (p.exhaustion || 0) + amount
}

// 毎 tick
function tick(p, game) {
  if (!p.alive || p.food === undefined || p.gamemode === 'creative' || p.gamemode === 'spectator') return
  const before = p.food + ',' + p.saturation
  const diff = game.config.difficulty
  p.foodTick = (p.foodTick || 0) + 1
  if (diff === 'peaceful') {
    if (p.foodTick % 20 === 0 && p.food < 20) p.food++
  } else {
    // (時間でも少しずつ疲れる。1 分で満腹度が 0.5 くらい減る速さ)
    exhaust(p, 0.0017)
    while (p.exhaustion >= 4) {
      p.exhaustion -= 4
      if (p.saturation > 0) p.saturation = Math.max(0, p.saturation - 1)
      else p.food = Math.max(0, p.food - 1)
    }
  }
  // 体力が戻る(満腹度 18 以上で 4 秒に 1)・減る(0 で 4 秒に 1)
  if (p.foodTick % 80 === 0) {
    if (p.food >= 18 && p.health < 20) {
      p.health = Math.min(20, p.health + 1)
      exhaust(p, 6)
      p.sendHealthOnly?.()
    } else if (p.food <= 0) {
      const floor = diff === 'hard' ? 0 : diff === 'normal' ? 1 : 10
      if (p.health > floor) p.damage?.(1, 'は飢え死にした')
    }
  }
  if (p.food + ',' + p.saturation !== before) p.sendFood?.()
}

// 手に持っている食べ物を食べる。食べたら true
function eatHeld(p) {
  const inv = p.inventory
  const item = inv?.held()
  if (!item || !p.alive) return false
  const f = foods().get(item.name)
  if (!f || !canEat(p, item.name)) { p.sendInventory?.(); return false }
  p.food = Math.min(20, p.food + f.food)
  p.saturation = Math.min(p.food, p.saturation + f.sat)
  if (p.gamemode !== 'creative') {
    item.count--
    const left = LEFTOVER[item.name]
    if (item.count <= 0) inv.inv[inv.selected] = left ? require('./inventory').makeItem(inv.r, left, 1) || null : null
    else if (left) p.game.dropItem?.(require('./inventory').makeItem(inv.r, left, 1), p.pos)
  }
  p.sendInventory?.()
  p.sendFood?.()
  p.game.plugins?.fire?.('eat', p, item.name)
  return true
}

module.exports = { init, tick, exhaust, eatHeld, isFood, canEat, EAT_TICKS }
