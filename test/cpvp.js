// クリスタル PvP の計算とコントローラ(爆発ダメージ・遮蔽・設置候補・サラウンド・トータル起動)
//   node test/cpvp.js
const assert = require('assert')
const {
  armorStats,
  exposureToExplosion,
  estimateCrystalDamage,
  crystalCenter,
  canPlaceCrystalAt,
  evaluateCrystalSpots,
  findPlaceSupport
} = require('../src/core/combat')
const { Cpvp } = require('../src/core/cpvp')

function makeWorld(blocks = {}) {
  const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  return {
    getBlock(x, y, z) {
      const k = key(x, y, z)
      if (k in blocks) return blocks[k]
      if (Math.floor(y) <= 63) return { name: 'bedrock', boxes: [[0, 0, 0, 1, 1, 1]] }
      return { name: 'air', boxes: [] }
    },
    isSolid(x, y, z) {
      return this.getBlock(x, y, z).boxes.length > 0
    }
  }
}

// 1. 防具とエンチャント(防護 + 爆発耐性)による軽減
const naked = armorStats([], () => '', () => [])
assert.deepStrictEqual(naked, { defense: 0, toughness: 0, epf: 0 })

const blastNetherite = armorStats(
  [
    { network_id: 1, name: 'netherite_helmet' },
    { network_id: 2, name: 'netherite_chestplate' },
    { network_id: 3, name: 'netherite_leggings' },
    { network_id: 4, name: 'netherite_boots' }
  ],
  it => it.name,
  it => (it.name === 'netherite_leggings' ? [{ id: 3, lvl: 4 }] : [{ id: 0, lvl: 4 }])
)
assert.strictEqual(blastNetherite.defense, 20)
assert.strictEqual(blastNetherite.toughness, 12)
assert.strictEqual(blastNetherite.epf, 20) // 4+4+8+4 = 20

// 2. 露出率とダメージ: 間に黒曜石があると大きく減る(足元ブロック防御)
const openWorld = makeWorld()
const target = { pos: { x: 5.5, y: 64, z: 5.5 }, width: 0.6, height: 1.8 }
const crystalAtFeet = crystalCenter({ x: 4, y: 63, z: 5 }) // x=4.5, y=64, z=5.5 (真隣)

const openExp = exposureToExplosion(openWorld, crystalAtFeet, target)
assert.ok(openExp > 0.8, `遮蔽なし露出率は高いはず (${openExp})`)

const walledWorld = makeWorld({
  '4,64,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] }
})
// クリスタルが (3, 63, 5) の上にあり、間に (4, 64, 5) の黒曜石がある
const walledCrystal = crystalCenter({ x: 3, y: 63, z: 5 })
const openFarDmg = estimateCrystalDamage(openWorld, walledCrystal, target)
const walledFarDmg = estimateCrystalDamage(walledWorld, walledCrystal, target)
assert.ok(walledFarDmg < openFarDmg * 0.6, `黒曜石の壁でダメージが減るはず (${walledFarDmg} < ${openFarDmg})`)

// 防具ありは裸より大幅にダメージが減る
const dmgNaked = estimateCrystalDamage(openWorld, crystalAtFeet, target)
const dmgArmor = estimateCrystalDamage(openWorld, crystalAtFeet, target, { armor: blastNetherite })
assert.ok(dmgArmor < dmgNaked * 0.4, `ネザライト+爆発耐性で軽減されるはず (${dmgArmor} < ${dmgNaked})`)

// 3. クリスタル設置可能判定: 黒曜石/岩盤の上 + 上2マス空き + エンティティ重なりなし
const obbyWorld = makeWorld({
  '6,63,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] },
  '7,63,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] },
  '7,65,5': { name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]] } // +2マスが塞がっている
})
const eye = { x: 2.5, y: 65.62, z: 5.5 }
assert.ok(canPlaceCrystalAt(obbyWorld, [target], eye, { x: 6, y: 63, z: 5 }), '空いている黒曜石の上には置ける')
assert.ok(!canPlaceCrystalAt(obbyWorld, [target], eye, { x: 7, y: 63, z: 5 }), '+2マスが塞がっていると置けない')
// 相手が立っている真下 (5,63,5) には体の当たり判定が重なるので置けない
assert.ok(!canPlaceCrystalAt(obbyWorld, [target], eye, { x: 5, y: 63, z: 5 }), 'プレイヤーと重なる場所には置けない')

// 4. 設置候補の評価: 自分から遠く・相手に近い(相手の向こう側)の黒曜石を優先する。裸だと自傷で置かない
const self = { pos: { x: 2.5, y: 64, z: 5.5 }, width: 0.6, height: 1.8 }
const spotWorld = makeWorld({
  '4,63,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] }, // 自分にも近い
  '6,63,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] }  // 相手の向こう側(自分から遠い)
})
const lethalBlocked = evaluateCrystalSpots(spotWorld, [self, target], self, eye, target, {
  selfHealth: 10,
  maxSelfDamage: 8,
  selfArmor: naked
})
assert.strictEqual(lethalBlocked, null, '体力・防具が足りないときに自傷致死ダメージになる場所は置かないはず')

const best = evaluateCrystalSpots(spotWorld, [self, target], self, eye, target, {
  selfHealth: 20,
  maxSelfDamage: 12,
  selfArmor: blastNetherite
})
assert.ok(best && best.kind === 'crystal', 'クリスタル設置候補が見つかるはず')
assert.strictEqual(best.base.x, 6, '自分から遠い(自傷が少ない)側を選ぶはず')

// 5. 黒曜石がまだない所では、先に黒曜石を置く候補を返す(床があり2マス空いている場所)
const obbyPlaceWorld = {
  getBlock(x, y, z) {
    const fy = Math.floor(y)
    if (fy <= 63) return { name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]] }
    return { name: 'air', boxes: [] }
  },
  isSolid(x, y, z) { return this.getBlock(x, y, z).boxes.length > 0 }
}
const obbySpot = evaluateCrystalSpots(obbyPlaceWorld, [self, target], self, eye, target, {
  selfHealth: 20,
  maxSelfDamage: 12,
  selfArmor: blastNetherite,
  hasObsidian: true,
  hasCrystal: true
})
assert.ok(obbySpot && obbySpot.kind === 'obsidian', '黒曜石がないときは黒曜石設置候補を返すはず')
assert.ok(obbySpot.support && obbySpot.support.pos, '隣接支えブロック情報があるはず')

// 5b. 岩盤(bedrock)の床でも黒曜石を置ける(duel.js の闘技場の床は岩盤。"bed" を含むだけの判定だと
//     bedrock まで除いてしまい、置けなかった)
const bedrockFloorWorld = makeWorld({ '10,63,10': { name: 'bedrock', boxes: [[0, 0, 0, 1, 1, 1]] } })
const bedrockSupport = findPlaceSupport(bedrockFloorWorld, { x: 10.5, y: 65, z: 10.5 }, { x: 10, y: 64, z: 10 }, 4.5)
assert.ok(bedrockSupport, '岩盤の上にも黒曜石を置けるはず(bedrock が bed の判定に引っかからない)')

// 6. サラウンド + クリスタル起爆の連携(偽 bot でクリック・攻撃送信を確認)
const sent = { clicks: [], attacks: [] }
const fakeWorld = makeWorld({
  '6,63,5': { name: 'obsidian', boxes: [[0, 0, 0, 1, 1, 1]] }
})
const fakeEntities = new Map([
  ['2', { id: '2', type: 'player', name: 'Enemy', pos: { x: 5.5, y: 64, z: 5.5 }, width: 0.6, height: 1.8 }]
])
const fakeBot = {
  pos: { x: 2.5, y: 64, z: 5.5 },
  eyePos: () => ({ x: 2.5, y: 65.62, z: 5.5 }),
  yaw: -90, pitch: 0, sentYaw: -90, sentPitch: 0, wantYaw: -90, wantPitch: 0,
  body: { onGround: true, inWater: false },
  health: 20, hunger: 20, ticks: 20,
  world: fakeWorld,
  entities: fakeEntities,
  humanPvp: () => false,
  lookRayHits: () => true,
  swingArm: () => {},
  sendAttack: e => sent.attacks.push(e.id),
  moveToward: () => {},
  nearestEntity: (fn, r) => [...fakeEntities.values()].find(e => fn(e) && Math.hypot(e.pos.x - 2.5, e.pos.y - 64, e.pos.z - 5.5) <= r) || null,
  inventory: {
    armor: [
      { network_id: 1, name: 'netherite_helmet' },
      { network_id: 2, name: 'netherite_chestplate' },
      { network_id: 3, name: 'netherite_leggings' },
      { network_id: 4, name: 'netherite_boots' }
    ],
    offhand: { network_id: 1, name: 'totem_of_undying' },
    selected: 7,
    held: () => ({ network_id: 2, name: 'end_crystal' }),
    name: it => it?.name || '',
    itemTags: () => ({ ench: [{ id: 0, lvl: 4 }] }),
    count: n => (n === 'end_crystal' ? 16 : n === 'obsidian' ? 16 : 0),
    find: n => (n === 'end_crystal' ? 7 : n === 'obsidian' ? 6 : -1),
    hold: () => true,
    isBusy: () => false,
    prepareHotbar: () => false,
    badSlots: new Map()
  },
  survival: {
    skills: {
      aimAt: () => true,
      clickBlock: (pos, face) => sent.clicks.push({ pos, face })
    }
  }
}

const cpvp = new Cpvp(fakeBot)
cpvp.enabled = true
assert.strictEqual(cpvp.step(fakeEntities.get('2')), true)
assert.strictEqual(sent.clicks.length, 1, '黒曜石の上にクリスタルを設置したはず')
assert.deepStrictEqual(sent.clicks[0].pos, { x: 6, y: 63, z: 5 })

// クリスタル出現後は即起爆する
fakeEntities.set('99', { id: '99', type: 'mob', name: 'ender_crystal', pos: { x: 6.5, y: 64, z: 5.5 }, width: 2, height: 2 })
fakeBot.ticks = 25
assert.strictEqual(cpvp.step(fakeEntities.get('2')), true)
assert.deepStrictEqual(sent.attacks, ['99'], '出現したクリスタルを即起爆したはず')

// 7. 人っぽいモードの間隔待ち(gap)の tick は、何もしていないので false のはず
//    (true にすると、剣での近接攻撃(bot.js の d<2.2 の分岐)まで毎 tick 届かず、
//     お互い間合いを取り続けるだけで何十秒も当て合わなかった。duel.js の実戦テストで確認)
fakeEntities.delete('99')
fakeBot.humanPvp = () => true
cpvp.lastActionTick = fakeBot.ticks
fakeBot.ticks += 1
assert.strictEqual(cpvp.step(fakeEntities.get('2')), false, '間隔待ちの tick は近接攻撃を邪魔しないよう false のはず')

// 8. 相手の防具がまだ届いていなければ仮の値、mob_armor_equipment で届いていれば実際の値を使う
assert.deepStrictEqual(cpvp.enemyArmor(fakeEntities.get('2')), { defense: 14, toughness: 2, epf: 4 }, '届いていなければ仮の値のはず')
fakeEntities.get('2').armor = { defense: 20, toughness: 12, epf: 20 }
assert.deepStrictEqual(cpvp.enemyArmor(fakeEntities.get('2')), { defense: 20, toughness: 12, epf: 20 }, '届いていれば実際の値を使うはず')

console.log('✅ クリスタル PvP (CPvP) OK')
