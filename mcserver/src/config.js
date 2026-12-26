// サーバーの設定の既定値(管理画面からも読むので、重い部品を読み込まない別のファイルにしておく)
const DEFAULTS = {
  kind: 'mcserver', // サーバーの種類: mcserver(自作・JavaScript)/ nukkit(自作 Nukkit・Java)/ nukkit-mot(自作 Nukkit-MOT・Java)/ pmmp(自作 PMMP・PHP)
  name: 'BDS Bot サーバー', // サーバーの名前(一覧に出る)
  world: 'world', // ワールドのフォルダの名前
  port: 19132, // RakNet のポート
  raknet: true,
  lan: true, // 同じ Wi-Fi のフレンドタブに出す(NetherNet)
  java: true, // Java 版(26.1)の人も入れる
  javaPort: 25565, // Java 版のポート
  javaOnlineMode: false, // true: Java の正規のアカウント(Mojang)を確かめる。false: 確かめない(アカウントなしの bot も入れる)
  plugins: true, // plugins フォルダのプラグインを読む
  maxPlayers: 10,
  gamemode: 'survival', // survival / creative / adventure
  difficulty: 'normal', // peaceful / easy / normal / hard
  version: 'auto', // 統合版の版: auto(1.26.60〜1.26.70 のどれでも入れる。人ごとにその版の形で話す)/ 1.26.70 だけ / 1.26.60 だけ(1.26.60〜1.26.66)
  minVersion: '', // 入れる統合版の下限(空 = 既定の 1.21.42。auto のときだけ効く。例 '1.21.50')
  worldType: 'normal', // normal / flat
  seed: null,
  viewDistance: 8, // チャンク
  onlineMode: false, // true: Xbox にログインした人だけ。false: アカウントなしの bot も入れる
  ops: [], // OP の名前(コマンドを使える)。Xbox で本人と確かめられた人だけ OP になる
  offlineOps: false, // true: アカウントなしで入った人も、名前が合えば OP にする(名前はだれでも名乗れるので、自分だけの所で使う)
  whitelist: [], // 空なら誰でも入れる
  pvp: true,
  mobs: true, // モブ(動物・敵)を自然に出す
  keepInventory: false,
  // サーバーの世話(管理画面から動かしているとき。src/web/mcserver-care.js)
  autoBackup: true, // 動いている間、1日に1回ワールドのバックアップを取る
  backupKeep: 3, // 自動のバックアップを残す数(自分で作った物は消さない)
  autoRestart: true, // 落ちたら自動で起動し直す(10分に3回まで)
  // 動きの見張り(BDS の server.properties と同じ: correct-player-movement・player-movement-score-threshold・
  //  player-movement-distance-threshold・player-movement-duration-threshold-in-ms)
  correctPlayerMovement: true,
  playerMovementScoreThreshold: 20,
  playerMovementDistanceThreshold: 0.3,
  playerMovementDurationThresholdMs: 500,
  motd: ''
}

// 保存してある設定の形を確かめる。おかしければ、その理由の文(なければ null)
// (壊れた設定を既定で補って動かす・保存すると、許可リストや「Xbox だけ」が外れてしまう)
function checkConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return '設定がオブジェクトでない'
  if ('kind' in c && !['mcserver', 'nukkit', 'nukkit-mot', 'pmmp'].includes(c.kind)) return 'kind がおかしい'
  const types = { java: 'boolean', javaPort: 'number', javaOnlineMode: 'boolean', plugins: 'boolean', name: 'string', world: 'string', port: 'number', raknet: 'boolean', lan: 'boolean', maxPlayers: 'number', gamemode: 'string', difficulty: 'string', version: 'string', minVersion: 'string', worldType: 'string', viewDistance: 'number', onlineMode: 'boolean', offlineOps: 'boolean', pvp: 'boolean', mobs: 'boolean', keepInventory: 'boolean', correctPlayerMovement: 'boolean', playerMovementScoreThreshold: 'number', playerMovementDistanceThreshold: 'number', playerMovementDurationThresholdMs: 'number', daylightCycle: 'boolean', motd: 'string', autoBackup: 'boolean', backupKeep: 'number', autoRestart: 'boolean' }
  for (const [k, t] of Object.entries(types)) if (k in c && typeof c[k] !== t) return k + ' の型がおかしい'
  if ('seed' in c && c.seed !== null && !Number.isInteger(c.seed)) return 'seed の型がおかしい'
  const range = { port: [1024, 65535], javaPort: [1024, 65535], maxPlayers: [1, 100], viewDistance: [2, 16], backupKeep: [1, 30] }
  for (const [k, [lo, hi]] of Object.entries(range)) if (k in c && (!Number.isInteger(c[k]) || c[k] < lo || c[k] > hi)) return k + ' は ' + lo + '〜' + hi + ' の整数にしてください'
  for (const k of ['ops', 'whitelist']) if (k in c && (!Array.isArray(c[k]) || c[k].some(x => typeof x !== 'string'))) return k + ' の形がおかしい'
  return null
}

module.exports = { DEFAULTS, checkConfig }
