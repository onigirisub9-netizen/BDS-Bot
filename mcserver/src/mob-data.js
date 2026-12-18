'use strict'
// ============================================================
// 全部のモブの決まり(Java 版の値に合わせる)
//   health: 体力・speed: 移動の速さ(Java の movement_speed)・damage: 殴る強さ(ノーマル)
//   kind: 考え方の型(mob-ai.js)
//     animal(動物: ぶらぶら・逃げる・食べ物について来る・子どもを作る)
//     melee(近づいて殴る敵)・ranged(遠くから撃つ敵)・creeper・spider・slime(はねる)
//     neutral(殴られたら反撃。ふだんはおとなしい)・golem(敵のモブを狙う)
//     flyer(空を飛ぶ)・swimmer(水の中を泳ぐ)・villager(村人)
//   follow: 相手を見つける距離(Java の follow_range)・foods: 好きな食べ物(ついて来る・子どもを作る)
//   burns: 昼の日なたで燃える・spawn: 自然に出る所(grass / night / water / cave / never)と重み
//   width/height: 当たり判定(統合版の大きさ)
// ============================================================
const SEEDS = ['wheat_seeds', 'melon_seeds', 'pumpkin_seeds', 'beetroot_seeds', 'torchflower_seeds', 'pitcher_pod']
const MOBS = {
  // ---- 動物 ----
  pig: { name: 'ブタ', kind: 'animal', health: 10, speed: 0.25, panic: 1.25, foods: ['carrot', 'potato', 'beetroot'], tempt: 1.2, drops: [['porkchop', 1, 3]], width: 0.9, height: 0.9, spawn: ['grass', 10] },
  cow: { name: 'ウシ', kind: 'animal', health: 10, speed: 0.2, panic: 2.0, foods: ['wheat'], tempt: 1.25, drops: [['beef', 1, 3], ['leather', 0, 2]], width: 0.9, height: 1.4, spawn: ['grass', 8] },
  mooshroom: { name: 'ムーシュルーム', kind: 'animal', health: 10, speed: 0.2, panic: 2.0, foods: ['wheat'], tempt: 1.25, drops: [['beef', 1, 3], ['leather', 0, 2]], width: 0.9, height: 1.4, spawn: ['grass', 1] },
  sheep: { name: 'ヒツジ', kind: 'animal', health: 8, speed: 0.23, panic: 1.25, foods: ['wheat'], tempt: 1.1, eatsGrass: true, drops: [['mutton', 1, 2], ['white_wool', 1, 1]], width: 0.9, height: 1.3, spawn: ['grass', 12] },
  chicken: { name: 'ニワトリ', kind: 'animal', health: 4, speed: 0.25, panic: 1.4, foods: SEEDS, tempt: 1.0, eggs: true, slowFall: true, drops: [['chicken', 1, 1], ['feather', 0, 2]], width: 0.4, height: 0.7, spawn: ['grass', 10] },
  rabbit: { name: 'ウサギ', kind: 'animal', health: 3, speed: 0.3, panic: 2.2, foods: ['carrot', 'golden_carrot', 'dandelion'], tempt: 1.0, hops: true, drops: [['rabbit', 0, 1], ['rabbit_hide', 0, 1]], width: 0.4, height: 0.5, spawn: ['grass', 4] },
  horse: { name: 'ウマ', kind: 'animal', health: 22, speed: 0.225, panic: 1.2, foods: ['golden_carrot', 'golden_apple'], drops: [['leather', 0, 2]], width: 1.3965, height: 1.6, spawn: ['grass', 2] },
  donkey: { name: 'ロバ', kind: 'animal', health: 22, speed: 0.175, panic: 1.2, foods: ['golden_carrot', 'golden_apple'], drops: [['leather', 0, 2]], width: 1.3965, height: 1.6, spawn: ['grass', 1] },
  mule: { name: 'ラバ', kind: 'animal', health: 22, speed: 0.175, panic: 1.2, drops: [['leather', 0, 2]], width: 1.3965, height: 1.6 },
  skeleton_horse: { name: 'スケルトンホース', kind: 'animal', health: 15, speed: 0.2, panic: 1.2, drops: [['bone', 0, 2]], width: 1.3965, height: 1.6 },
  zombie_horse: { name: 'ゾンビホース', kind: 'animal', health: 15, speed: 0.2, panic: 1.2, drops: [['rotten_flesh', 0, 2]], width: 1.3965, height: 1.6 },
  llama: { name: 'ラマ', kind: 'neutral', health: 22, speed: 0.175, panic: 1.2, foods: ['hay_block'], ranged: { proj: 'llama_spit', damage: 1, interval: 40, range: 8 }, drops: [['leather', 0, 2]], width: 0.9, height: 1.87, spawn: ['grass', 1] },
  trader_llama: { name: 'ラマ(商人)', kind: 'neutral', health: 22, speed: 0.175, foods: ['hay_block'], ranged: { proj: 'llama_spit', damage: 1, interval: 40, range: 8 }, drops: [['leather', 0, 2]], width: 0.9, height: 1.87 },
  camel: { name: 'ラクダ', kind: 'animal', health: 32, speed: 0.09, panic: 4.0, foods: ['cactus'], width: 1.7, height: 2.375, spawn: ['grass', 1] },
  camel_husk: { name: 'ハスクのラクダ', kind: 'animal', health: 32, speed: 0.09, width: 1.7, height: 2.375 },
  goat: { name: 'ヤギ', kind: 'animal', health: 10, speed: 0.2, panic: 2.0, foods: ['wheat'], tempt: 1.25, width: 0.9, height: 1.3, spawn: ['grass', 2] },
  fox: { name: 'キツネ', kind: 'animal', health: 10, speed: 0.3, panic: 2.2, foods: ['sweet_berries', 'glow_berries'], prey: ['chicken', 'rabbit', 'cod', 'salmon', 'tropicalfish'], damage: 2, leap: 0.4, width: 0.6, height: 0.7, spawn: ['grass', 2] },
  wolf: { name: 'オオカミ', kind: 'neutral', health: 8, speed: 0.3, foods: ['beef', 'cooked_beef', 'porkchop', 'cooked_porkchop', 'chicken', 'cooked_chicken', 'mutton', 'cooked_mutton', 'rabbit', 'cooked_rabbit', 'rotten_flesh'], prey: ['sheep', 'rabbit', 'fox', 'skeleton', 'stray', 'wither_skeleton', 'bogged'], damage: 4, leap: 0.4, width: 0.6, height: 0.85, spawn: ['grass', 2] },
  cat: { name: 'ネコ', kind: 'animal', health: 10, speed: 0.3, panic: 1.33, foods: ['cod', 'salmon'], tempt: 0.6, prey: ['rabbit', 'chicken'], damage: 3, leap: 0.3, width: 0.6, height: 0.7, spawn: ['grass', 1] },
  ocelot: { name: 'ヤマネコ', kind: 'animal', health: 10, speed: 0.3, panic: 1.33, foods: ['cod', 'salmon'], tempt: 0.6, prey: ['chicken'], damage: 3, leap: 0.3, avoid: ['player'], width: 0.6, height: 0.7, spawn: ['grass', 1] },
  panda: { name: 'パンダ', kind: 'neutral', health: 20, speed: 0.15, foods: ['bamboo'], damage: 6, width: 1.3, height: 1.25, spawn: ['grass', 1] },
  polar_bear: { name: 'シロクマ', kind: 'neutral', health: 30, speed: 0.25, damage: 6, drops: [['cod', 0, 2]], width: 1.4, height: 1.4, spawn: ['grass', 1] },
  armadillo: { name: 'アルマジロ', kind: 'animal', health: 12, speed: 0.14, panic: 2.0, foods: ['spider_eye'], width: 0.7, height: 0.65, spawn: ['grass', 1] },
  sniffer: { name: 'スニッファー', kind: 'animal', health: 14, speed: 0.1, panic: 2.0, foods: ['torchflower_seeds'], width: 1.9, height: 1.75 },
  frog: { name: 'カエル', kind: 'animal', health: 10, speed: 1.0 / 10, panic: 1.25, foods: ['slime_ball'], prey: ['slime', 'magma_cube'], damage: 0, width: 0.5, height: 0.5, spawn: ['grass', 1] },
  turtle: { name: 'カメ', kind: 'animal', health: 30, speed: 0.1, panic: 1.2, foods: ['seagrass'], swims: true, width: 1.2, height: 0.4, spawn: ['grass', 1] },
  strider: { name: 'ストライダー', kind: 'animal', health: 20, speed: 0.175, panic: 1.65, foods: ['warped_fungus'], drops: [['string', 2, 5]], width: 0.9, height: 1.7 },
  sulfur_cube: { name: '硫黄キューブ', kind: 'animal', health: 8, speed: 0.2, hops: true, width: 0.6, height: 0.6 },
  villager_v2: { name: '村人', kind: 'villager', health: 20, speed: 0.25, avoid: ['zombie', 'husk', 'drowned', 'zombie_villager_v2', 'vindicator', 'pillager', 'evocation_illager', 'vex', 'ravager'], width: 0.6, height: 1.9 },
  wandering_trader: { name: '行商人', kind: 'villager', health: 20, speed: 0.25, avoid: ['zombie', 'husk', 'drowned', 'zombie_villager_v2', 'vindicator', 'pillager', 'evocation_illager', 'vex', 'ravager'], width: 0.6, height: 1.9 },
  iron_golem: { name: 'アイアンゴーレム', kind: 'golem', health: 100, speed: 0.25, damage: 15, knock: 1.0, drops: [['iron_ingot', 3, 5], ['poppy', 0, 2]], width: 1.4, height: 2.9 },
  snow_golem: { name: 'スノーゴーレム', kind: 'golem', health: 4, speed: 0.2, ranged: { proj: 'snowball', damage: 0, interval: 20, range: 10 }, drops: [['snowball', 0, 15]], width: 0.7, height: 1.9 },
  copper_golem: { name: '銅ゴーレム', kind: 'animal', health: 12, speed: 0.2, panic: 1.5, width: 0.49, height: 0.98 },
  // ---- 水の中 ----
  cod: { name: 'タラ', kind: 'swimmer', health: 3, speed: 1.0, fish: true, drops: [['cod', 1, 1]], width: 0.5, height: 0.3, spawn: ['water', 15] },
  salmon: { name: 'サケ', kind: 'swimmer', health: 3, speed: 1.0, fish: true, drops: [['salmon', 1, 1]], width: 0.7, height: 0.4, spawn: ['water', 5] },
  tropicalfish: { name: '熱帯魚', kind: 'swimmer', health: 3, speed: 1.0, fish: true, drops: [['tropical_fish', 1, 1]], width: 0.5, height: 0.4, spawn: ['water', 5] },
  pufferfish: { name: 'フグ', kind: 'swimmer', health: 3, speed: 1.0, fish: true, touch: 2, drops: [['pufferfish', 1, 1]], width: 0.7, height: 0.7, spawn: ['water', 2] },
  squid: { name: 'イカ', kind: 'swimmer', health: 10, speed: 0.7, drops: [['ink_sac', 1, 3]], width: 0.95, height: 0.95, spawn: ['water', 8] },
  glow_squid: { name: 'ヒカリイカ', kind: 'swimmer', health: 10, speed: 0.7, drops: [['glow_ink_sac', 1, 3]], width: 0.95, height: 0.95, spawn: ['water', 2] },
  dolphin: { name: 'イルカ', kind: 'swimmer', health: 10, speed: 1.2, neutral: true, damage: 3, drops: [['cod', 0, 1]], width: 0.9, height: 0.6, spawn: ['water', 2] },
  axolotl: { name: 'ウーパールーパー', kind: 'swimmer', health: 14, speed: 1.0, walks: true, foods: ['tropical_fish_bucket'], prey: ['cod', 'salmon', 'tropicalfish', 'pufferfish', 'squid', 'glow_squid', 'drowned', 'guardian'], damage: 2, width: 0.75, height: 0.42, spawn: ['water', 1] },
  tadpole: { name: 'オタマジャクシ', kind: 'swimmer', health: 6, speed: 1.0, fish: true, width: 0.4, height: 0.3 },
  nautilus: { name: 'オウムガイ', kind: 'swimmer', health: 15, speed: 1.0, width: 0.95, height: 0.875, spawn: ['water', 1] },
  zombie_nautilus: { name: 'ゾンビオウムガイ', kind: 'swimmer', hostile: true, health: 15, speed: 1.0, damage: 3, width: 0.95, height: 0.875 },
  guardian: { name: 'ガーディアン', kind: 'swimmer', hostile: true, health: 30, speed: 0.5, laser: 6, drops: [['prismarine_shard', 0, 2]], width: 0.85, height: 0.85 },
  elder_guardian: { name: 'エルダーガーディアン', kind: 'swimmer', hostile: true, health: 80, speed: 0.3, laser: 8, drops: [['prismarine_shard', 0, 2], ['wet_sponge', 1, 1]], width: 1.9975, height: 1.9975 },
  drowned: { name: 'ドラウンド', kind: 'melee', health: 20, speed: 0.23, damage: 3, follow: 35, swims: true, burns: true, drops: [['rotten_flesh', 0, 2]], width: 0.6, height: 1.95, spawn: ['water_hostile', 5] },
  // ---- 空 ----
  bat: { name: 'コウモリ', kind: 'flyer', health: 6, speed: 0.1, bat: true, width: 0.5, height: 0.9, spawn: ['cave', 10] },
  parrot: { name: 'オウム', kind: 'flyer', health: 6, speed: 0.4, foods: SEEDS, flySpeed: 0.4, width: 0.5, height: 0.9, spawn: ['grass', 1] },
  bee: { name: 'ミツバチ', kind: 'flyer', health: 10, speed: 0.3, neutral: true, damage: 2, foods: ['dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'cornflower', 'lily_of_the_valley', 'oxeye_daisy'], width: 0.55, height: 0.5, spawn: ['grass', 1] },
  allay: { name: 'アレイ', kind: 'flyer', health: 20, speed: 0.1, width: 0.35, height: 0.6 },
  happy_ghast: { name: 'ハッピーガスト', kind: 'flyer', health: 20, speed: 0.05, big: true, width: 4, height: 4 },
  phantom: { name: 'ファントム', kind: 'flyer', hostile: true, health: 20, speed: 0.6, damage: 6, swoop: true, burns: true, drops: [['phantom_membrane', 0, 1]], width: 0.9, height: 0.5 },
  ghast: { name: 'ガスト', kind: 'flyer', hostile: true, health: 10, speed: 0.05, ranged: { proj: 'fireball', damage: 6, explode: 1, interval: 60, range: 64 }, follow: 100, drops: [['ghast_tear', 0, 1], ['gunpowder', 0, 2]], width: 4, height: 4 },
  blaze: { name: 'ブレイズ', kind: 'flyer', hostile: true, health: 20, speed: 0.23, hover: true, ranged: { proj: 'small_fireball', damage: 5, interval: 100, burst: 3, range: 48 }, follow: 48, drops: [['blaze_rod', 0, 1]], width: 0.6, height: 1.8 },
  vex: { name: 'ヴェックス', kind: 'flyer', hostile: true, health: 14, speed: 0.4, damage: 9, noclip: true, width: 0.4, height: 0.8 },
  wither: { name: 'ウィザー', kind: 'flyer', hostile: true, boss: true, health: 300, speed: 0.6, hover: true, ranged: { proj: 'wither_skull', damage: 8, explode: 1, interval: 40, range: 40 }, drops: [['nether_star', 1, 1]], width: 0.9, height: 3.5 },
  ender_dragon: { name: 'エンダードラゴン', kind: 'flyer', hostile: true, boss: true, health: 200, speed: 0.6, damage: 10, swoop: true, width: 16, height: 8 },
  // ---- 敵(近づいて殴る) ----
  zombie: { name: 'ゾンビ', kind: 'melee', health: 20, speed: 0.23, damage: 3, follow: 35, burns: true, attacksVillagers: true, drops: [['rotten_flesh', 0, 2]], width: 0.6, height: 1.9, spawn: ['night', 95] },
  husk: { name: 'ハスク', kind: 'melee', health: 20, speed: 0.23, damage: 3, follow: 35, attacksVillagers: true, drops: [['rotten_flesh', 0, 2]], width: 0.6, height: 1.9, spawn: ['night', 5] },
  zombie_villager_v2: { name: '村人ゾンビ', kind: 'melee', health: 20, speed: 0.23, damage: 3, follow: 35, burns: true, attacksVillagers: true, drops: [['rotten_flesh', 0, 2]], width: 0.6, height: 1.9, spawn: ['night', 5] },
  zombie_pigman: { name: 'ゾンビピグリン', kind: 'neutral', group: true, health: 20, speed: 0.23, damage: 5, follow: 35, drops: [['rotten_flesh', 0, 1], ['gold_nugget', 0, 1]], width: 0.6, height: 1.95 },
  wither_skeleton: { name: 'ウィザースケルトン', kind: 'melee', health: 20, speed: 0.25, damage: 8, drops: [['coal', 0, 1], ['bone', 0, 2]], width: 0.7, height: 2.4 },
  endermite: { name: 'エンダーマイト', kind: 'melee', health: 8, speed: 0.25, damage: 2, width: 0.4, height: 0.3 },
  silverfish: { name: 'シルバーフィッシュ', kind: 'melee', health: 8, speed: 0.25, damage: 1, width: 0.4, height: 0.3 },
  vindicator: { name: 'ヴィンディケーター', kind: 'melee', health: 24, speed: 0.35, damage: 13, attacksVillagers: true, drops: [['emerald', 0, 1]], width: 0.6, height: 1.9 },
  ravager: { name: 'ラヴェジャー', kind: 'melee', health: 100, speed: 0.3, damage: 12, knock: 1.5, attacksVillagers: true, drops: [['saddle', 1, 1]], width: 1.95, height: 2.2 },
  hoglin: { name: 'ホグリン', kind: 'melee', health: 40, speed: 0.3, damage: 6, knock: 1.0, drops: [['porkchop', 2, 4], ['leather', 0, 1]], width: 1.3965, height: 1.4 },
  zoglin: { name: 'ゾグリン', kind: 'melee', health: 40, speed: 0.25, damage: 6, knock: 1.0, drops: [['rotten_flesh', 1, 3]], width: 1.3965, height: 1.4 },
  piglin: { name: 'ピグリン', kind: 'neutral', health: 16, speed: 0.35, damage: 5, width: 0.6, height: 1.95 },
  piglin_brute: { name: 'ピグリンブルート', kind: 'melee', health: 50, speed: 0.35, damage: 13, width: 0.6, height: 1.95 },
  warden: { name: 'ウォーデン', kind: 'melee', health: 500, speed: 0.3, damage: 30, knock: 1.5, follow: 24, drops: [['sculk_catalyst', 1, 1]], width: 0.9, height: 2.9 },
  creaking: { name: 'クリーキング', kind: 'melee', health: 1, speed: 0.4, damage: 3, freezesWhenSeen: true, width: 0.9, height: 2.7 },
  enderman: { name: 'エンダーマン', kind: 'neutral', health: 40, speed: 0.3, damage: 7, follow: 64, teleports: true, drops: [['ender_pearl', 0, 1]], width: 0.6, height: 2.9, spawn: ['night', 10] },
  // ---- 敵(遠くから撃つ) ----
  skeleton: { name: 'スケルトン', kind: 'ranged', health: 20, speed: 0.25, bow: true, burns: true, avoid: ['wolf'], drops: [['bone', 0, 2], ['arrow', 0, 2]], width: 0.6, height: 1.99, spawn: ['night', 100] },
  stray: { name: 'ストレイ', kind: 'ranged', health: 20, speed: 0.25, bow: true, burns: true, avoid: ['wolf'], drops: [['bone', 0, 2], ['arrow', 0, 2]], width: 0.6, height: 1.99, spawn: ['night', 5] },
  bogged: { name: 'ボグド', kind: 'ranged', health: 16, speed: 0.25, bow: true, burns: true, avoid: ['wolf'], drops: [['bone', 0, 2], ['arrow', 0, 2]], width: 0.6, height: 1.99, spawn: ['night', 2] },
  parched: { name: 'パーチド', kind: 'ranged', health: 16, speed: 0.25, bow: true, avoid: ['wolf'], drops: [['bone', 0, 2], ['arrow', 0, 2]], width: 0.6, height: 1.99 },
  pillager: { name: 'ピリジャー', kind: 'ranged', health: 24, speed: 0.35, ranged: { proj: 'arrow', damage: 4, interval: 40, range: 8 }, attacksVillagers: true, drops: [['arrow', 0, 2]], width: 0.6, height: 1.9 },
  witch: { name: 'ウィッチ', kind: 'ranged', health: 26, speed: 0.25, ranged: { proj: 'splash_potion', damage: 6, interval: 60, range: 10 }, drops: [['glass_bottle', 0, 2], ['redstone', 0, 2], ['sugar', 0, 2]], width: 0.6, height: 1.9, spawn: ['night', 5] },
  evocation_illager: { name: 'エヴォーカー', kind: 'ranged', health: 24, speed: 0.5, ranged: { proj: 'evocation_fang', damage: 6, interval: 100, range: 12 }, attacksVillagers: true, drops: [['totem_of_undying', 1, 1], ['emerald', 0, 1]], width: 0.6, height: 1.9 },
  breeze: { name: 'ブリーズ', kind: 'ranged', health: 30, speed: 0.63, hops: true, ranged: { proj: 'breeze_wind_charge_projectile', damage: 1, interval: 40, range: 16 }, drops: [['breeze_rod', 1, 2]], width: 0.6, height: 1.77 },
  shulker: { name: 'シュルカー', kind: 'ranged', health: 30, speed: 0, still: true, ranged: { proj: 'shulker_bullet', damage: 4, interval: 60, range: 16 }, drops: [['shulker_shell', 0, 1]], width: 1, height: 1 },
  // ---- そのほか ----
  creeper: { name: 'クリーパー', kind: 'creeper', health: 20, speed: 0.25, avoid: ['cat', 'ocelot'], drops: [['gunpowder', 0, 2]], width: 0.6, height: 1.7, spawn: ['night', 100] },
  spider: { name: 'クモ', kind: 'spider', health: 16, speed: 0.3, damage: 2, leap: 0.4, climbs: true, drops: [['string', 0, 2], ['spider_eye', 0, 1]], width: 1.4, height: 0.9, spawn: ['night', 100] },
  cave_spider: { name: '洞窟グモ', kind: 'spider', health: 12, speed: 0.3, damage: 2, leap: 0.4, climbs: true, drops: [['string', 0, 2], ['spider_eye', 0, 1]], width: 0.7, height: 0.5 },
  slime: { name: 'スライム', kind: 'slime', health: 16, speed: 0.2, damage: 4, split: true, drops: [['slime_ball', 0, 2]], width: 2.08, height: 2.08, spawn: ['night', 3] },
  magma_cube: { name: 'マグマキューブ', kind: 'slime', health: 16, speed: 0.2, damage: 6, split: true, drops: [['magma_cream', 0, 1]], width: 2.08, height: 2.08 }
}
// (Java 版の名前がちがうもの)
const JAVA_NAME = { villager_v2: 'villager', zombie_villager_v2: 'zombie_villager', zombie_pigman: 'zombified_piglin', evocation_illager: 'evoker', tropicalfish: 'tropical_fish' }

module.exports = { MOBS, JAVA_NAME, SEEDS }
