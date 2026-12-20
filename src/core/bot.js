// ============================================================
// Bedrock PvP Bot (公式BDS版)
//
// プレイヤーのように動いて戦う bot。~/bedrock-bot を公式BDS向けにしたもの。
// BDS は ~/bds/start.sh で起動(box64 で x86 版を動かしている)。
//
// 環境変数:
//   BOT_NAME=名前   botの名前(既定 BDSBot)
//   IGNORE=a,b      狙わないプレイヤー(既定は owners.txt に書いた持ち主)
//   OWNER=a,b       チャットのコマンドを聞く相手(既定: IGNORE と同じ人。空にすると誰でも)
//   DEBUG=1         5秒ごとに位置・状態を表示
//   SURVIVAL=0      自分でサバイバルしない(PvP専用にする)
//   TARGET_PLAYERS=0 / TARGET_ANIMALS=0  プレイヤー・動物を狙わない
//   KIT_NPC=kit KIT_PICK=sword  着いたら近くの名札が kit のキャラクターを右クリックして、sword のキットを選ぶ
//   FFA=1           キットを選んだら、スポーンから下の FFA の場所へ飛び降りて、持ち主以外のプレイヤーと戦う
//
// サバイバル中(既定)は、木を切って道具を作り、石を掘り、狩りをする。
// その間は、殴ってきたプレイヤーと近くの敵Mob、食料が必要なときの動物だけを狙う。
//  - ワールドのブロックを読んで、当たり判定つきで歩く
//  - A* で経路を探して、壁を回り込み・段差を登り・穴を避ける
//  - 周りのプレイヤーとMobを優先度つきで狙う
//  - 移動先を予測して狙う、Wタップ、クリティカル、横移動
//  - 一番強い武器・防具を装備、体力が減ったら食べる・逃げる
//  - 落ちているアイテムを拾う、暇なときはうろうろする
//  - チャットコマンドで操作できる
//  - 切断されたら自動で再接続
//
// 前のシンプル版は bot-simple.js
// ============================================================

const { createClient, discoverNethernet, findFriendWorld, friendJoinFailed, probeNetherHttp, netherHttpCached } = require('./bedrock-client')
const { serverFor, decodeCommands } = require('./servers')
const { formButtons, formContent, cleanText } = require('./forms')
const { parseDataStore, parseShowScreen, parseCloseScreen, encodeClosed: encodeDduiClosed, encodeNpcRequest, DduiState, toForm: toDduiForm } = require('./ddui')
const { notePlaced } = require('./placed')
const { loginData, skinFile, skinPacket } = require('./skin')
const { World } = require('./world')
const { Pathfinder } = require('./pathfinder')
const physics = require('./physics')
const { Inventory, FOODS } = require('./inventory')
const { Cpvp } = require('./cpvp')
const { Survival } = require('./survival')
const { Clutch } = require('./clutch')
const { Commands } = require('./commands')
const { Todo } = require('./todo')
const selector = require('./selector')
const { Chatter } = require('./chatter')
const { detectLang, detectIntent, phrase } = require('./chat-lang')
const { Team } = require('./team')
const { detectVersion, newerProtocol, compare: compareVersions } = require('./version')
const { createApp } = require('../app')
const { L } = require('../i18n/lang')

// ============================================================
// 設定
// ============================================================

// 接続先(環境変数 HOST / PORT で変えられる)
// (サーバーから「別のサーバーへ移って」(transfer)と言われたら変わる)
let HOST = process.env.HOST || '127.0.0.1'
let PORT = Number(process.env.PORT || 19132)
// 最初に頼まれたアドレス(移動しても、ログインのときはこの名前を伝える)
const FIRST_HOST = HOST
const FIRST_PORT = PORT
const SERVER = serverFor(process.env.SERVER, FIRST_HOST)
if (SERVER?.packTwoStep && process.env.PACK_TWO_STEP == null) process.env.PACK_TWO_STEP = '1'
const USERNAME = process.env.BOT_NAME || 'BDSBot'
// ライブラリ(ログインの prismarine-auth など)の警告は、エラーの1行目だけにする(何十行もの経路が何度も流れて、ログが読めなくなっていた)
{
  const warn = console.warn
  console.warn = (...args) => warn(...args.map(a => (a instanceof Error ? `${a.message}`.split('\n')[0].slice(0, 300) : a)))
}

// 思いがけないエラーで bot ごと落ちないようにする(前は、どこかで投げられたエラー1つで node が止まり、アプリでは「止まった」になった)。
// どこで起きたかをログに残して続ける。1分に20回を超えたら、壊れた状態で動き続けないように止める(アプリ・管理画面が起動し直す)
{
  const crashes = []
  const onCrash = kind => err => {
    const now = Date.now()
    crashes.push(now)
    while (crashes.length && now - crashes[0] > 60000) crashes.shift()
    const where = String(err?.stack || '').split('\n').slice(1, 4).map(l => l.trim().replace(/^at /, '').replace(/\(?\/.*\/(src\/[^)]*)\)?/, '($1)')).join(' ← ')
    console.log(`❌ 思いがけないエラー(${kind}): ${err?.message || err}${where ? ` [${where}]` : ''}`)
    if (crashes.length > 20) {
      console.log('❌ エラーが続くので、bot を止めます(起動し直してください)')
      process.exit(1)
    }
  }
  process.on('uncaughtException', onCrash('例外'))
  process.on('unhandledRejection', onCrash('約束'))
}
// つなぎ方: raknet(BDS など) / nethernet(スマホなどで開いた LAN のワールド) / friend(Xbox のフレンドが開いているワールド)
const TRANSPORT = process.env.TRANSPORT || 'raknet'
// friend のとき: 入るフレンドの名前かワールド名の一部(空ならどれでも)
const FRIEND = process.env.FRIEND || ''
// スキン: custom(skins/<名前>.png か SKIN_FILE の好きなスキン。なければ classic) / classic(自前の 64x64) / default(bedrock-protocol 標準)。
// スキンで弾かれたら自動で切り替える
let SKIN = process.env.SKIN || 'custom'
// ログイン: offline(アカウントなし) / microsoft(bot ごとの Microsoft アカウント)
const AUTH = process.env.AUTH || 'offline'
// Microsoft アカウントで入ると、ゲーム内の名前はゲーマータグになる(入ってから分かる)
let LOGIN_NAME = null
// ほかの bot やプレイヤーに、15秒のうちに REVENGE_HITS 回殴られたら、PvP モードでその相手と戦う(RETALIATE=0 で止める)
const RETALIATE = process.env.RETALIATE !== '0'
const REVENGE_HITS = Number(process.env.REVENGE_HITS || 1) // 何回殴られたらやり返すか(1 = 一発でも)
// 使うバージョン(起動時にサーバーに聞いて決める。MC_VERSION で固定もできる)
const DEFAULT_VERSION = '1.26.70' // (2026-12-08 に出た正式版。形は src/core/protocol-ext.js で足している)
let VERSION = DEFAULT_VERSION
// 名乗るプロトコル番号(null なら VERSION の番号)。データの無い新しい版のサーバーに入るときだけ使う(version.js の newerProtocol)
let PROTOCOL = null
// 家・LAN のサーバーが RakNet に答えず、NetherNet の入口(/v1/join)に答えた(1.26.66 からの BDS は NetherNet だけ)
let HOME_NETHER = false
const LEGACY_BLOCK_ACTIONS = () => (process.env.LEGACY_DIG ? process.env.LEGACY_DIG === '1' : compareVersions(VERSION, '1.26.40') < 0)

// 狙う相手(優先度: プレイヤー > 敵Mob > 動物)
const TARGET_PLAYERS = process.env.TARGET_PLAYERS !== '0' // TARGET_PLAYERS=0: プレイヤーは狙わない(殴られても)
const TARGET_HOSTILE_MOBS = true
const TARGET_ANIMALS = process.env.TARGET_ANIMALS !== '0'

// 狙わないプレイヤー名(チャットの !ignore でも追加できる)
// 仲間の bot(お互いに攻撃しない)
// (環境変数 TEAM=a,b で変えられる。テスト用)
const TEAM = process.env.TEAM ? process.env.TEAM.split(',').map(s => s.trim()).filter(Boolean) : ['Mikan', 'Yuzu', 'Momo', 'Sakura', 'Kaede', 'Hinata', 'Sora']
const DEFAULT_OWNERS = require('./owners').defaultOwners()
const IGNORE_PLAYERS = [...(process.env.IGNORE || DEFAULT_OWNERS).split(',').map(s => s.trim()).filter(Boolean), ...TEAM]

// チャットコマンドを受け付ける人(環境変数 OWNER=a,b)
// OWNER が無ければ、狙わないプレイヤー(IGNORE)・owners.txt と同じ人。どこにも書いていなければ、誰の命令も聞かない(画面からだけ動かす)
// OWNER="" か OWNER="*" と書いたときだけ、誰の命令でも聞く
const OWNER_ANYONE = process.env.OWNER === '' || process.env.OWNER === '*'
const OWNERS = OWNER_ANYONE ? [] : (process.env.OWNER ?? (process.env.IGNORE || DEFAULT_OWNERS)).split(',').map(s => s.trim()).filter(Boolean)
const plainName = name => String(name || '').replace(/^[.*]/, '')
const ownerKey = name => plainName(name).replace(/_/g, ' ').toLowerCase()
const isOwner = name => (OWNERS.length === 0 && OWNER_ANYONE) || OWNERS.includes(name) || OWNERS.some(o => ownerKey(o) === ownerKey(name))
// !let own / !let ally で決めた持ち主・仲間(<名前>.let.json)。管理画面の OWNER・TEAM より後に決めたものなので、こちらを使う
const ROSTER_FILE = require('../paths').root(String(process.env.BOT_NAME || 'BDSBot').toLowerCase() + '.let.json')
try {
  const roster = JSON.parse(require('fs').readFileSync(ROSTER_FILE, 'utf8'))
  if (Array.isArray(roster.own)) OWNERS.splice(0, OWNERS.length, ...roster.own)
  if (Array.isArray(roster.ally)) TEAM.splice(0, TEAM.length, ...roster.ally)
  IGNORE_PLAYERS.push(...OWNERS, ...TEAM)
} catch (_) {}
// 参加・退出の挨拶の間隔(秒、持ち主以外の全体。0 で持ち主にだけ。同じ人には5分に1回まで)
const GREET_INTERVAL = Number(process.env.GREET_INTERVAL ?? 8)
// 家(手元の BDS)以外のサーバーでは口数を減らす(PUBLIC_QUIET=0 でいつもどおり)。
// 静かなとき: 持ち主への返事と、名前を呼ばれたときの返事だけ。それも PUBLIC_CHAT_INTERVAL 秒(ふつう30秒)に1回、同じ文は10分に1回まで
const PUBLIC_QUIET = process.env.PUBLIC_QUIET !== '0'
const PUBLIC_CHAT_INTERVAL = Number(process.env.PUBLIC_CHAT_INTERVAL ?? 30)

const SEARCH_RANGE = 24
const REACH_BLOCKS = 4.5 // ブロックに手が届く距離(目から。手で動かすとき)
const CHARGED_ITEMS = /^(bow|crossbow|trident|shield|spyglass|goat_horn)$/ // 右クリックを押しているあいだ構える物
// 誘い(duel・招待・対戦)の言葉。チャット・画面・メニュー・通知のどれで届いても 📨 でログに出す
const TELL_COMMANDS = (process.env.TELL_COMMAND ? [process.env.TELL_COMMAND] : []).concat(['/tell', '/msg', '/w'])
const TPA_YES = /許可|承認|受け入れ|accept|allow|yes|はい/i
const INVITE_WORDS = /duel|決闘|対戦|招待|invite|challenge|申し込|リクエスト|request/i
// 向きを変える量を、マウスの刻みの倍数にする(0 はそのまま 0)
const ROT_STEP = Number(process.env.ROT_STEP ?? 0.15)
function quantizeTurn(delta) {
  if (!delta || !ROT_STEP) return delta
  return Math.round(delta / ROT_STEP) * ROT_STEP
}
const ATTACK_REACH = Number(process.env.ATTACK_REACH || 3.0)
const INVULNERABLE_WAIT = Number(process.env.INVULNERABLE_WAIT ?? 500) // 相手が殴られてから、次に殴るまで待つ時間(ms)
const ATTACK_INTERVAL = Number(process.env.ATTACK_INTERVAL || 550) // Bedrock の無敵時間(10tick)より少し長く
// 人っぽい攻撃(HUMAN_PVP=1、家以外のサーバーでは最初からオン。HUMAN_PVP=0 で切る)。
//   届く距離を毎回 2.8〜3.0(バニラの上限)で変える・間隔をばらつかせる・クリティカルは HUMAN_CRIT(70%)だけ・
//   視線が相手の体に当たっているときだけ殴る・ときどき空振りする・首を回す速さは1tickに40度まで
const HUMAN_PVP_ENV = process.env.HUMAN_PVP
const HUMAN_CRIT = Number(process.env.HUMAN_CRIT ?? 0.7)
// 近距離でジャンプ攻撃(クリティカル)する確率(duel.js で 1 が 0.6 に 15勝3敗)
const CRIT_CHANCE = Number(process.env.CRIT_CHANCE ?? 1)
// 練習 bot の強さ(!pvplevel・PVP_LEVEL)。PvP 練習アドオンの bot と同じ6段階。
//   reach: 殴る距離・interval: 次に殴るまで(ms)・miss: 空振りする割合・crit: ジャンプ攻撃の割合
//   剣だけで戦う(クリスタル・アンカー・メイス・釣り竿・パールは使わない)。dummy は動かず殴らない
const PVP_LEVELS = {
  dummy: { label: 'ダミー', reach: 0, interval: [1e9, 1e9], miss: 1, crit: 0 },
  easy: { label: 'かんたん', reach: 2.0, interval: [900, 1300], miss: 0.35, crit: 0.1 },
  medium: { label: 'ふつう', reach: 2.6, interval: [650, 900], miss: 0.15, crit: 0.4 },
  hard: { label: 'むずかしい', reach: 3.0, interval: [550, 650], miss: 0.05, crit: 0.8 },
  god: { label: 'ゴッド', reach: 3.0, interval: [550, 560], miss: 0, crit: 1 },
  hacker: { label: 'ハッカー', reach: 3.5, interval: [500, 510], miss: 0, crit: 1 }
}
// 攻撃のクールダウン・間合いの計算は combat.js(サーバーなしでテストできる)
const { javaCooldownMs, reachTo: reachToBox, armorStats } = require('./combat')

const FLEE_HEALTH = 6 // 食べ物がなく体力がこれ以下なら逃げる
const RANGED_MOBS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'witch', 'blaze', 'ghast'])
const SURVIVAL_FLEE_HEALTH = 8 // サバイバル中はこれ以下で逃げる
const EAT_HEALTH = 12 // 体力がこれ以下なら戦闘中でも食べる
const EAT_HUNGER = 16 // 満腹度がこれ以下なら暇なとき食べる

const SAY_GG = true // 倒したら "gg" と言う

const VIEW_DISTANCE = 6 // 読み込むチャンク半径(メモリ節約)

// ============================================================
// 対象の種類
// ============================================================

const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray',
  'bogged', 'wither_skeleton', 'creeper', 'spider', 'cave_spider',
  'witch', 'slime', 'magma_cube', 'pillager', 'vindicator', 'evoker',
  'ravager', 'blaze', 'piglin_brute', 'phantom', 'breeze', 'silverfish',
  'endermite', 'zoglin', 'hoglin', 'guardian', 'vex',
  'wither', 'elder_guardian', 'ghast', 'shulker', 'warden', 'creaking'
])

const ANIMALS = new Set([
  'cow', 'pig', 'sheep', 'chicken', 'horse', 'donkey', 'mule', 'rabbit',
  'goat', 'llama', 'mooshroom', 'fox', 'camel', 'turtle', 'frog', 'armadillo'
])

const PRIORITY = { player: 0, hostile: 4, animal: 12 }

// ============================================================
// 便利関数
// ============================================================

// 名札の文字(色の記号は外す。なければ null)
function nametagOf(metadata) {
  const entry = (metadata || []).find(m => m.key === 'nametag' || m.key === 4)
  return entry && typeof entry.value === 'string' ? entry.value.replace(/§./g, '').replace(/\s+/g, ' ').trim() : null
}

function isSelfName(name) {
  name = plainName(name)
  const base = /^(.*)\(\d+\)$/.exec(name)?.[1]
  return name === USERNAME || base === USERNAME || (LOGIN_NAME && (name === LOGIN_NAME || base === LOGIN_NAME))
}

const TICK_MS = 50
const EYE_HEIGHT = 1.62

const key = id => String(id)
const random = (min, max) => min + Math.random() * (max - min)

function wrapDegrees(angle) {
  angle %= 360
  if (angle >= 180) angle -= 360
  if (angle < -180) angle += 360
  return angle
}

function yawTo(from, to) {
  return -Math.atan2(to.x - from.x, to.z - from.z) * 180 / Math.PI
}

// 見上げる角度(Minecraft と同じ: 下が +、上が -)
function pitchTo(from, to) {
  return -Math.atan2(to.y - from.y, Math.hypot(to.x - from.x, to.z - from.z)) * 180 / Math.PI
}

function horizontalDistance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

function distance3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

// ============================================================
// BOT
// ============================================================

// 全角の「！コマンド」を「!コマンド」にそろえる(2026-11 にコマンドを整理したので ! だけ。前は . # - でも打てた)
function commandPrefix(message) {
  return String(message || '').replace(/^！(?=[A-Za-z])/, '!')
}

class Bot {
  constructor() {
    this.ignore = new Set(IGNORE_PLAYERS)
    this.enabled = true
    this.followName = null
    this.forcedTarget = null
    // 頼まれた仕事(つなぎ直しても・死んでも消えない): goto = 目的地、mine = 掘るブロック
    const [gx, gy, gz] = (process.env.GOTO || '').split(',').map(Number)
    this.orders = { goto: null, mine: null }
    if (process.env.GOTO && Number.isFinite(gx)) this.orders.goto = Number.isFinite(gz) ? { x: gx, y: gy, z: gz } : { x: gx, z: gy }
    this.registry = require('minecraft-data')('bedrock_' + VERSION)

    // ハッシュ表の計算は少し重いので1回だけ
    this.world = new World(this.registry)

    this.username = USERNAME
    this.teamNames = TEAM // 仲間の名前(!整地 みんな の分担に使う)
    this.owners = OWNERS // 持ち主(このそばは掘ってもよい。人が置いたブロックは別の決まりで掘らない)
    // エラー・自分のしていることを、ゲームのチャットにも出すか(ERRORS_TO_CHAT=1 / LOG_TO_CHAT=1 で出す)。ふだんは出さない:
    // bot の考え・エラーはログ(管理画面の「ログ」)に出す、と決めた(2026-11 のチャットとログの整理)
    this.errorsToChat = process.env.ERRORS_TO_CHAT === '1'
    this.logToChat = process.env.LOG_TO_CHAT === '1'
    this.team = new Team(this, TEAM) // 仲間と様子を伝え合う(team/名前.json)
    this.survival = new Survival(this)
    this.clutch = new Clutch(this) // 高い所から落ちたときの水バケツ着地
    this.survival.enabled = process.env.SURVIVAL !== '0' && process.env.CPVP !== '1'
    this.cpvp = new Cpvp(this)
    this.chatter = new Chatter(this) // 仲間どうしのおしゃべり
    this.commands = new Commands(this)
    this.todo = new Todo(this) // やることの列(!go !come !pvp)
    this.pvp = null // !pvp の様子
    this.timeOfDay = 1000
  }

  // ==========================================================
  // 接続
  // ==========================================================

  start() {
    this.reset()

    // 外のサーバー: NetherNet に答えるかをまだ聞いていなければ、聞いてからつなぐ(移動(transfer)した先も聞き直す)
    if (wantsNetherHttp() && !netherHttpCached(HOST, PORT)) {
      probeNetherHttp(HOST, PORT).then(() => this.start())
      return
    }
    // 答えたら NetherNet。3回続けて入れなければ、RakNet に戻す(入れたら数え直す)
    const probed = wantsNetherHttp() && netherHttpCached(HOST, PORT)
    this.transport = probed?.ok && !probed.rejected && (this.netherFails || 0) < 3 ? 'netherhttp' : TRANSPORT
    console.log(`🔌 ${L('connecting', { host: HOST, port: PORT })}`)
    if (this.transport === 'netherhttp' && this.netherLoggedFor !== HOST) {
      this.netherLoggedFor = HOST
      console.log(`📡 通信: NetherNet(26.60 からの本物のつなぎ方。合図 ${probed.base} → WebRTC)`)
    } else if (probed?.ok && this.transport !== 'netherhttp' && this.netherGaveUp !== HOST) {
      this.netherGaveUp = HOST
      console.log(probed.rejected ? `📡 このサーバーは NetherNet を断った(${probed.rejected})ので、RakNet でつなぐ` : '📡 NetherNet で3回続けて入れなかったので、RakNet でつなぐ')
    }
    if (this.transport === 'raknet' && !this.raknetLogged) {
      this.raknetLogged = true
      const rak = require('./raknet-compat')
      console.log(rak.nativeRaknet ? '📡 通信: 本物の RakNet(raknet-native)' : '📡 通信: JavaScript 版の RakNet(jsp-raknet)')
      // 本物の RakNet を読めなかった(大きな公開サーバーは JavaScript 版だとデータを捨てられて、入れないことが多い)
      if (!rak.nativeRaknet && rak.nativeRaknetError && !this.rakWarned && !this.isHomeServer()) {
        this.rakWarned = true
        console.log(process.platform === 'win32'
          ? `⚠️ 本物の RakNet を読めなかった(${rak.nativeRaknetError})。Visual C++ のランタイムが入っていない PC で起きます。https://aka.ms/vs/17/release/vc_redist.x64.exe を入れて、BDS Bot を開き直してください(大きな公開サーバーに入るのに要ります)`
          : `⚠️ 本物の RakNet を読めなかった(${rak.nativeRaknetError})。大きな公開サーバーには入れないことがあります`)
      }
    }
    writeStatus({ phase: 'connecting' })

    const client = createClient({ host: HOST, port: PORT, username: USERNAME, version: VERSION, transport: this.transport, auth: AUTH, networkId: NETHERNET_ID, friend: FRIEND, realm: REALM, skin: SKIN, protocol: PROTOCOL, advertisedHost: !/^\d+\.\d+\.\d+\.\d+$/.test(FIRST_HOST) && /^\d+\.\d+\.\d+\.\d+$/.test(HOST) ? FIRST_HOST : null })
    // Microsoft アカウントのときは、ゲーマータグも自分の名前として扱う
    client.once('join', () => {
      const name = client.profile?.name
      if (name && name !== USERNAME && name !== LOGIN_NAME) {
        LOGIN_NAME = name
        console.log(`🪪 ゲーム内の名前: ${name}`)
      }
    })
    client.viewDistance = VIEW_DISTANCE
    this.client = client

    this.inventory = new Inventory(client, () => this.runtimeId, name => this.world.defaultHashes.get(name) || 0)
    this.inventory.onMenu = list => this.onKitMenu?.(list)
    this.bindPackets(client)

    this.loop = setInterval(() => this.tick(), TICK_MS)

    // 20秒(フレンド・LAN のワールドは45秒)以内にゲームに入れなければやり直す
    // (接続失敗時はライブラリが close イベントを出さないことがある)
    clearTimeout(this.watchdog)
    this.watchdog = setTimeout(() => {
      if (this.spawned) return
      // サーバーは返事をするのに入れないときは、たいてい通信のしかたの設定が違う
      this.timeouts = (this.timeouts || 0) + 1
      if (this.timeouts === 2 && TRANSPORT === 'raknet' && !REALM && !HOME_NETHER && this.transport !== 'netherhttp') console.log('💡 入れません。1.26.60 より前の BDS なら、server.properties が transport=raknet になっているか見てください。1.26.66 からの BDS は NetherNet だけなので、bot は NetherNet でつなぎます(Microsoft アカウントが要ります: AUTH=microsoft)')
      this.reconnect('タイムアウト')
    }, TRANSPORT === 'raknet' && !HOME_NETHER && this.transport !== 'netherhttp' && /^(127\.|10\.|192\.168\.|localhost$)/.test(HOST) ? 20000 : 45000) // (フレンド・LAN のワールドは Xbox への問い合わせと WebRTC のつなぎに時間がかかる)
  }

  // 自分から一度抜けて、少しして入り直す(!rejoin・アプリの「入り直す」ボタン)
  rejoin(why = 'rejoin') {
    console.log(`🔁 ${L('rejoin', { why })}`)
    this.reconnectDelay = 2000
    // ちゃんと抜けたことをサーバーに伝えてから切る(伝えないと「もう入っています」で弾くサーバーがある)
    try { this.client.disconnect('rejoin') } catch (_) {}
    this.reconnect('rejoin')
  }

  reconnect(reason) {
    if (this.reconnecting) return
    this.reconnecting = true

    const delay = this.reconnectDelay || 5000
    this.reconnectDelay = 0
    console.log(`🔌 ${L('disconnected', { reason, sec: delay / 1000 })}`)
    // 移動(transfer)以外で切れたら、最初の入口から入り直す(本物のクライアントと同じ)。
    if (reason !== 'transfer' && HOST !== FIRST_HOST) {
      HOST = FIRST_HOST
      PORT = FIRST_PORT
    }

    clearInterval(this.loop)

    // 古い接続が後からエラーを出しても落ちないようにする
    const old = this.client
    // フレンドのワールドに入りきれなかった: そのセッションは後回しにする(同じワールドが2つ見えるとき、もう片方を試す)
    if (TRANSPORT === 'friend' && !old.friendJoined) friendJoinFailed()
    // NetherNet で入りきれなかった回数(3回続けば RakNet に戻す)
    if (this.transport === 'netherhttp') this.netherFails = old.friendJoined ? 0 : (this.netherFails || 0) + 1
    try { old.close() } catch (_) {}
    old.on('error', () => {})

    const why = this.reconnectWhy || reason
    this.reconnectWhy = null
    napUntil(delay, why).then(async () => {
      // LAN のワールドは開き直すと ID が変わるので、探し直す(見つからなければ前の ID のまま)
      if (TRANSPORT === 'nethernet') {
        const ad = await discoverNethernet(HOST === '127.0.0.1' ? '255.255.255.255' : HOST)
        if (ad && String(ad.networkId) !== String(NETHERNET_ID)) {
          console.log(`🔎 LAN のワールドの ID が変わった: ${NETHERNET_ID} → ${ad.networkId}`)
          NETHERNET_ID = String(ad.networkId)
        }
        if (ad?.via && ad.via !== '255.255.255.255') HOST = ad.via
      }
      // フレンドのワールドは、開き直すと版や中身が変わることがある。探し直して、開くまで待つ
      if (TRANSPORT === 'friend') {
        const { version, note } = await waitFriendWorld()
        if (version !== VERSION) console.log(`🧭 ${L('connectVersion', { version, note })}`)
        VERSION = version
      }
      this.reconnecting = false
      this.start()
    })
  }

  reset() {
    this.runtimeId = null
    this.spawned = false
    this.radiusAnswered = false
    this.lastTickAt = 0
    this.tickCount = 0n
    this.ticks = 0

    this.world.columns.clear(); this.world.expected.clear(); this.world.retries.clear()
    this.pathfinder = new Pathfinder(this.world)
    this.openedDoors = [] // 自分で開けたドア(通り抜けたら閉める)
    this.online = this.online || new Set() // オンラインのプレイヤー名
    this.listedUuids = new Set() // プレイヤー一覧にいる人の uuid(つなぎ直したら、届き直す)
    this.anchor = null // 置いたリスポーンアンカー { x, y, z, phase, tick }
    this.xpLevel = this.xpLevel || 0 // 経験値レベル(エンチャントに使う)

    this.body = physics.createBody({ x: 0, y: 0, z: 0 })
    this.yaw = 0
    this.pitch = 0
    this.sentYaw = 0
    this.sentPitch = 0
    this.wantYaw = 0
    this.wantPitch = 0

    this.controls = {}
    this.blockActions = [] // 次の入力で送るブロック操作(掘る)
    this.wasSprinting = false
    this.wasJumping = false
    this.handledTeleport = false

    this.health = 20
    this.hunger = 20
    this.dead = false
    this.deadGuessed = false
    this.respawnRequested = false
    this.respawnLockUntil = 0

    // runtimeId -> エンティティ
    this.entities = new Map()
    this.uniqueToRuntime = new Map()

    this.target = null
    this.lastTargetSearch = 0
    this.unreachable = new Map() // id -> この時刻まで狙わない

    this.lastAttack = 0
    this.lastAttacker = null
    this.lastHurt = 0
    this.wtapTicks = 0
    this.critJump = false
    this.strafeDir = Math.random() < 0.5 ? -1 : 1
    this.retreatTicks = 0

    this.eating = null
    this.mode = 'idle'

    this.sleeping = null // { bed, since } 寝ている間
    this.bedMessage = null // ベッドで寝られなかった理由
    this.comeTo = null // !来て
    this.giveTask = null // !渡して
    this.goHome = 0 // !家
    this.lastTeleport = 0
    this.arrivedAt = Date.now() // 最後にテレポート・ログインした時刻

    this.path = null
    this.wanderGoal = null
    this.idleLookTicks = 0

    this.survival.reset()
  }

  get pos() {
    return this.body.pos
  }

  eyePos() {
    return { x: this.pos.x, y: this.pos.y + EYE_HEIGHT, z: this.pos.z }
  }

  // ==========================================================
  // パケット
  // ==========================================================

  bindPackets(client) {
    // 時刻(夜はベッドで寝る・隠れるのに使う)
    client.on('sync_world_clocks', p => {
      // 時計はディメンションごとに複数ある。オーバーワールドの時計だけを使う
      // (先頭の時計を使うと、別の時計と交互になって昼と夜が1tickごとに入れ替わる)
      if (p.payload_type === 'sync_state' && p.sync_states?.length) {
        const state = p.sync_states.find(s => String(s.clock_id) === this.overworldClock) || (this.overworldClock ? null : p.sync_states[0])
        if (state) this.timeOfDay = ((state.time % 24000) + 24000) % 24000
      }
      if (p.payload_type === 'initialize_registry') {
        const overworld = p.clocks.find(c => c.name === 'minecraft:overworld') || p.clocks[0]
        if (overworld) {
          this.overworldClock = String(overworld.id)
          this.timeOfDay = ((overworld.time % 24000) + 24000) % 24000
        }
      }
    })
    client.on('set_time', p => { this.timeOfDay = ((p.time % 24000) + 24000) % 24000 })

    // クリエイティブ: ゲームモード・できること(飛べる・一瞬で壊せる)・クリエイティブの持ち物の一覧
    // (player_gamemode が fallback(5) なら、ワールドのゲームモードに従う。スマホで開いたクリエイティブのワールドはこれで来る)
    client.on('start_game', p => {
      this.gamemode = p.player_gamemode === 'fallback' || p.player_gamemode === 5 ? p.world_gamemode : p.player_gamemode
      // フレンド・LAN のワールドは、覚えていること(家・建物など)をワールドごとに分ける
      if (TRANSPORT !== 'raknet') this.survival.useWorld(p.level_id || p.world_name)
      if (this.isCreative()) console.log('🎨 クリエイティブなので、サバイバルの自動行動(道具作り・食べ物・寝る・隠れる)はしない')
      // 見える範囲(チャンクの半径)を、本物のクライアントと同じく start_game の後に頼む。返事がなければ2秒ごとに頼み直す
      //  地形が1つも届かず、入った合図(player_spawn)も来ないまま、45秒で入り直していた)
      const askRadius = () => client.queue('request_chunk_radius', { chunk_radius: VIEW_DISTANCE, max_radius: VIEW_DISTANCE })
      askRadius()
      clearInterval(this.radiusTimer)
      let tries = 0
      this.radiusTimer = setInterval(() => {
        // (切れた古い接続には頼まない)
        if (client._closed || this.client !== client || this.radiusAnswered || this.spawned || ++tries > 10) return clearInterval(this.radiusTimer)
        askRadius()
      }, 2000)
    })
    client.on('chunk_radius_update', () => { this.radiusAnswered = true })
    // サーバーのコマンドの一覧(管理画面の「このサーバーのコマンド」に出す。止めた後も見られるように <名前>.commands.json にも書く)
    client.on('available_commands', p => {
      try {
        const list = decodeCommands(p, VERSION)
        if (!list.length) return
        this.serverCommands = list
        require('fs').writeFileSync(require('../paths').root(USERNAME.toLowerCase() + '.commands.json'), JSON.stringify({ server: SERVER?.key || null, host: FIRST_HOST, at: Date.now(), commands: list }))
      } catch (e) {
        console.log(`⚠️ コマンドの一覧を読めない(${e.message})`)
      }
    })
    // (BDS は update_player_game_type で知らせてくる。set_player_game_type も受ける)
    const onGameMode = p => {
      this.gamemode = p.gamemode
      console.log(`🎮 ゲームモード: ${p.gamemode}`)
      if (!this.isCreative()) this.setFlying(false)
    }
    client.on('set_player_game_type', onGameMode)
    client.on('update_player_game_type', onGameMode)
    client.on('update_abilities', p => this.onAbilities(p))
    client.on('creative_content', p => { this.creativeItems = p.items || [] })

    client.on('start_game', p => {
      // チャットの制限(サーバーの設定)。制限があるとチャットが届かない・送れない
      if (p.chat_restriction_level && p.chat_restriction_level !== 'none' && p.chat_restriction_level !== 0) console.log(`💬 このサーバーはチャットに制限がある(${p.chat_restriction_level})`)
      if (p.disable_player_interactions) console.log('💬 このサーバーはプレイヤーどうしのやりとりを止めている')
      if (process.env.DEBUG) console.log(`[debug] チャットの設定: 制限=${p.chat_restriction_level} やりとり停止=${p.disable_player_interactions} エモート停止=${p.emote_chat_muted}`)
      // 1.19.30 より前の公式 BDS には、この項目自体が無い(undefined)。そのころは
      // まだ「ハッシュで送る」仕組みがなく、PowerNukkitX の独自ブロックと同じ通し番号だった
      if (p.block_network_ids_are_hashes !== true) {
        console.log(`🧱 ブロックが通し番号で届くサーバー(独自のブロック ${(p.block_properties || []).length} 種類)`)
        if (process.env.DEBUG) for (const b of (p.block_properties || []).slice(0, 5)) console.log(`[debug] 独自のブロック: ${b.name}`)
        this.world.useRuntimeIds(p.block_properties || [], VERSION)
      } else {
        this.world.useHashIds()
      }
      this.runtimeId = key(p.runtime_entity_id)
      // ブロックを壊すのをサーバーが決めるか(1.20 までの BDS は既定で false。そのときは昔のやり方で壊したと伝える)
      this.serverAuthBreaking = p.server_authoritative_block_breaking !== false
      if (process.env.DEBUG) console.log(`[debug] ブロックを壊すのをサーバーが決める: ${this.serverAuthBreaking}`)
      this.inventory.stripStackIds = p.block_network_ids_are_hashes === false
      // Java 版のサーバー(Geyser)。動きの判定は Java の決まり(水の中など)になる
      this.javaServer = this.inventory.stripStackIds
      if (this.body) this.body.javaRules = this.javaServer
      // どのディメンションでログインしたか(ネザーにいたまま再起動することもある)
      this.dimension = typeof p.dimension === 'number' ? p.dimension : ({ overworld: 0, nether: 1, end: 2 }[p.dimension] ?? 0)
      this.teleport({ x: p.player_position.x, y: p.player_position.y - EYE_HEIGHT, z: p.player_position.z })
      this.sentLogLeft = 30 // DEBUG: 入ってすぐ送る位置を、少しのあいだログに出す
      this.settle(6000)
      this.lobbyCommandAt = 0 // つなぎ直した(まずロビーに入る)
      this.awaitingPosition = Date.now()
      if (process.env.DEBUG) console.log(`[debug] start_game の位置 ${['x', 'y', 'z'].map(k => p.player_position[k].toFixed(2)).join(',')}`)
      // (Geyser はここにマイナスを送ってくる。マイナスのまま player_auth_input の tick(varint64)に入れると、
      //  bedrock-protocol が長さを数えるところで終わらなくなり、bot 全体が固まっていた)
      const tick = BigInt(p.current_tick ?? 0)
      this.tickCount = tick < 0n ? 0n : tick
    })

    client.on('spawn', () => {
      // BLOCK_PROBE="x,y,z;x,y,z;…": その場所のブロックの名前を10秒ごとにログに出す(ブロックの読み違いを調べる)
      if (process.env.BLOCK_PROBE && !this.probeTimer) {
        const points = process.env.BLOCK_PROBE.split(';').map(t => t.split(',').map(Number))
        this.probeTimer = setInterval(() => {
          const facing = b => { const st = b && /_stairs$/.test(b.name) ? require('./world').stairInfoOf?.(b) : null; return st ? `(${st.facing}${st.top ? ',上' : ''})` : '' }
          console.log('[probe] ' + points.map(([x, y, z]) => { const b = this.world.getBlock(x, y, z); return `${x},${y},${z}=${b?.name ?? '-'}${facing(b)}${b?.guessed ? `(形は推測 #${b.stateIndex})` : ''}${JSON.stringify(b?.boxes)}` }).join(' '))
        }, 10000)
      }
      this.waitGroundLogged = false
      if (process.env.LOBBY_ITEM) setTimeout(() => this.useLobbyItem?.(), 6000)
      if (SERVER && this.client.serverNoted !== true) { this.client.serverNoted = true; console.log(`🏷️ ${SERVER.name} 用の設定で動く(ロビーに戻る: ${SERVER.lobby}。メニュー: !cmd menu)`) }
      // ロビーで打つコマンド(LOBBY_COMMAND="/server survival" など)。つなぐたびに1回(つなぎ直すと、まずロビーに入る)
      if (process.env.LOBBY_COMMAND && !this.client.lobbyCommandSent) {
        this.client.lobbyCommandSent = true
        const client = this.client
        setTimeout(() => { if (this.client === client && this.spawned) { this.lobbyCommandAt ||= Date.now(); this.runCommand(process.env.LOBBY_COMMAND) } }, 8000)
      }
      // アプリで登録した自動コマンド(!cmd auto /login ○○ など)
      app.onSpawn(client)
      // 入った直後の「3秒たっても入った合図が来ないので死んでいる」は推測。Realms は合図が遅く、3秒より後に来る。
      // 合図が来た = 生きている。死んだままにしていると、生きているのでサーバーは生き返りを返さず、
      // リスポーンを押し続けて 40秒ごとに入り直していた(2026-11-23、Realms の Yuzu)
      if (this.dead && this.deadGuessed && this.health > 0) {
        console.log('✅ 入った合図が来た → 死んでいなかった(リスポーンを押すのをやめる)')
        this.dead = false
        this.respawnRequested = false
      }
      this.deadGuessed = false
      client.friendJoined = true
      this.arrivedAt = Date.now()
      this.spawned = true
      writeStatus({ phase: 'in' })
      setTimeout(() => { if (this.client === client && this.spawned) this.inventory.syncSelected() }, 1500)
      this.timeouts = 0
      this.spawnedAt = Date.now()
      this.printBanner()
    })

    // ディメンションが変わった(ネザー・エンド・オーバーワールド)
    client.on('change_dimension', p => {
      const names = { 0: 'オーバーワールド', 1: 'ネザー', 2: 'エンド' }
      this.dimension = p.dimension
      this.world.columns.clear(); this.world.expected.clear(); this.world.retries.clear()
      for (const [id, e] of this.entities) if (e.type !== 'player') this.entities.delete(id)
      this.teleport({ x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z })
      this.path = null
      this.survival.skills.goal = null
      this.survival.skills.dig = null
      console.log(`🌀 ${names[p.dimension] || p.dimension} に移動した`)
      setTimeout(() => { if (this.client === client) this.inventory.syncSelected() }, 2000) // (別のサーバーへ移った: 持っている枠を伝え直す)
      this.dimensionChangedAt = Date.now()
      this.settle(6000)
      this.awaitingPosition = Date.now()
      client.queue('player_action', {
        runtime_entity_id: BigInt(this.runtimeId),
        action: 'dimension_change_ack',
        position: { x: 0, y: 0, z: 0 },
        result_position: { x: 0, y: 0, z: 0 },
        face: 0
      })
      client.queue('serverbound_loading_screen', { type: 1, loading_screen_id: p.loading_screen_id })
      client.queue('serverbound_loading_screen', { type: 2, loading_screen_id: p.loading_screen_id })
      this.arrivedAt = Date.now()
    })

    // ワールド
    client.on('level_chunk', p => {
      try {
        const request = this.world.loadChunk(p)
        if (request) client.queue('subchunk_request', request)
      } catch (err) {
        console.log('⚠️ チャンク解析エラー:', err.message)
      }
    })

    client.on('subchunk', p => {
      try {
        this.world.loadSubChunks(p)
      } catch (err) {
        console.log('⚠️ サブチャンク解析エラー:', err.message)
      }
    })

    const updateBlock = p => {
      if (p.layer === 1) return this.world.setLiquid(p.position.x, p.position.y, p.position.z, p.block_runtime_id | 0)
      if (p.layer !== 0) return
      const { x, y, z } = p.position
      const before = this.world.getBlock(x, y, z)?.name || ''
      this.world.setBlock(x, y, z, p.block_runtime_id | 0)
      notePlaced(this.world, x, y, z, before, this.world.getBlock(x, y, z)?.name || '')
    }
    client.on('update_block', updateBlock)
    // 落ちる砂・ピストンなどで動いたブロック
    client.on('update_block_synced', updateBlock)
    // 一度にたくさん変わったブロック(爆発・fill など)。extra は2枚目(水)
    client.on('update_subchunk_blocks', p => {
      for (const b of p.blocks || []) this.world.setBlock(b.position.x, b.position.y, b.position.z, b.runtime_id | 0)
      for (const b of p.extra || []) this.world.setLiquid(b.position.x, b.position.y, b.position.z, b.runtime_id | 0)
    })

    // エンティティ
    client.on('add_player', p => {
      this.addEntity(p.runtime_id, p.unique_entity_id ?? p.runtime_id, {
        type: 'player', name: p.username, uuid: String(p.uuid), pos: p.position, height: 1.8, width: 0.6, nametag: nametagOf(p.metadata)
      })
    })

    client.on('add_entity', p => {
      const name = p.entity_type.replace('minecraft:', '')
      const info = this.registry.entitiesByName[name]

      this.addEntity(p.runtime_id, p.unique_id, {
        type: 'mob', name, pos: p.position, height: info?.height ?? 1.8, width: info?.width ?? 0.6, nametag: nametagOf(p.metadata)
      })
    })

    // 頭の上の名札(ロビーの「pvp 人数: ?? クリック参加」など)が変わった
    client.on('set_entity_data', p => {
      const entity = this.entities.get(key(p.runtime_entity_id))
      if (entity && p.event_id === 'death_animation') this.notePvpDeath(entity)
      const tag = nametagOf(p.metadata)
      if (entity && tag !== null) entity.nametag = tag
    })

    client.on('add_item_entity', p => {
      // 自分が掘った・倒した物か: 着いて(テレポート・ログイン)しばらくしてから、すぐ近くに出たアイテム
      // (人の畑やトラップの収穫物、前から落ちていた物は拾わない)
      const mine = Date.now() - this.arrivedAt > 5000 && distance3(p.position, this.pos) < 8
      this.addEntity(p.runtime_entity_id, p.entity_id_self, {
        type: 'item', name: this.inventory.name(p.item) || 'item', pos: p.position, height: 0.25, width: 0.25, mine
      })
      // 仲間に届けるために投げた物か(投げた直後に、すぐそばに出た物)
      if (distance3(p.position, this.pos) < 4) this.team.noteThrown(key(p.runtime_entity_id), this.inventory.name(p.item), p.item?.count || 1)
    })

    // Mob が手に持っている物(トライデントを持ったドラウンドを見分ける)
    client.on('mob_equipment', p => {
      const entity = this.entities.get(key(p.runtime_entity_id))
      if (entity && p.slot === 0) entity.held = this.inventory.name(p.item) || ''
    })

    // 他の人の防具(クリスタル PvP で、相手の実際の防具・エンチャントから爆発ダメージを見積もる。
    // 今までは常に固定の仮の防具で見積もっていた)
    client.on('mob_armor_equipment', p => {
      const entity = this.entities.get(key(p.runtime_entity_id))
      if (!entity) return
      entity.armor = armorStats(
        [p.helmet, p.chestplate, p.leggings, p.boots],
        it => this.inventory.name(it),
        it => this.inventory.itemTags(it).ench || []
      )
    })

    // 誰かがアイテムを拾った(拾ったのが届け先の仲間なら、届いたと分かる)
    client.on('take_item_entity', p => {
      const taker = key(p.target)
      const name = taker === this.runtimeId ? this.username : this.entities.get(taker)?.name
      this.team.notePickup(key(p.runtime_entity_id), name)
    })

    client.on('remove_entity', p => {
      const unique = key(p.entity_id_self)
      const id = this.uniqueToRuntime.get(unique) || unique

      this.team.noteGone(id)
      this.entities.delete(id)
      this.uniqueToRuntime.delete(unique)

      if (this.target && this.target.id === id) this.target = null
    })

    // プレイヤーの位置は目の高さで届く
    client.on('move_player', p => {
      const id = key(p.runtime_id)

      // (中継(プロキシ)の入ったサーバーは、自分あてでも runtime_id を -1 にして送ってくることがある。
      //  無視すると、位置を戻されても気づかず、足場のない所でどこまでも落ち続けていた)
      if (id === this.runtimeId || (id === '-1' && (p.mode === 'teleport' || p.mode === 'reset'))) {
        this.onServerPosition(p.position, p.mode)
        return
      }

      this.updateEntityPosition(id, p.position)
      this.noteEntityYaw(id, p.head_yaw ?? p.yaw)
    })

    client.on('move_entity', p => {
      this.updateEntityPosition(key(p.runtime_entity_id), p.position)
      this.noteEntityYaw(key(p.runtime_entity_id), p.rotation?.head_yaw ?? p.rotation?.yaw)
    })

    client.on('move_entity_delta', p => {
      const entity = this.entities.get(key(p.runtime_entity_id))
      if (!entity) return

      this.updateEntityPosition(entity.id, {
        x: p.x ?? entity.pos.x,
        y: p.y ?? (entity.pos.y + (entity.type === 'player' ? EYE_HEIGHT : 0)),
        z: p.z ?? entity.pos.z
      })
      // (向きは 1バイト: 256 で 1周)
      const rot = p.rot_z ?? p.rot_y
      if (rot !== undefined) this.noteEntityYaw(entity.id, rot * 360 / 256)
    })

    // 順番待ちの番号などは、画面の真ん中・上の文字(タイトル・アクションバー)で届く。分にいちど、変わったらログに出す
    const noteScreenText = text => {
      text = String(text || '').replace(/§./g, '').replace(/\s+/g, ' ').trim()
      if (!text) return
      // 誘い(duel・招待・対戦など)は、何で届いても必ずログに出す
      // Duel の会場で待っている間に「対戦中」「START!」が出たら戦い始める
      if (this.duel?.phase === 'arena' && /対戦中|START!|開始!|FIGHT/i.test(text)) this.startDuelFight?.(text.slice(0, 30))
      // 直前の画面の文字も覚えておく(サブタイトルが見出しより先に届く)
      const before = (this.recentScreen || []).filter(r => Date.now() - r.at < 3000 && r.text !== text)
      this.recentScreen = [...(this.recentScreen || []).slice(-4), { text, at: Date.now() }]
      if (INVITE_WORDS.test(text) && text !== this.lastInviteText) {
        this.lastInviteText = text
        this.inviteSeenAt = Date.now()
        for (const r of before) console.log(`📨 誘いの前の文字(画面): ${r.text.slice(0, 200)}`)
        console.log(`📨 誘い(画面): ${text.slice(0, 200)}`)
        this.onDuelRequest?.(before.map(r => r.text))
      } else if (Date.now() - (this.inviteSeenAt || 0) < 15000 && text !== this.lastInviteText) {
        // 誘いの見出しのすぐ後の文字(だれから・どう受けるか)も出す
        this.lastInviteText = text
        console.log(`📨 誘いの続き(画面): ${text.slice(0, 200)}`)
      }
      if (!/queue|position|順番|待ち/i.test(text)) return
      if (text === this.lastScreenText && Date.now() - (this.screenTextAt || 0) < 60000) return
      this.lastScreenText = text
      this.screenTextAt = Date.now()
      console.log(`⏳ 画面の表示: ${text.slice(0, 120)}`)
    }
    client.on('set_title', p => noteScreenText(p.text))
    // 画面の上のバー(ボスバー)や、右の点数表に出すサーバーもある
    client.on('boss_event', p => noteScreenText(p.title))
    client.on('set_display_objective', p => noteScreenText(p.display_name))
    client.on('set_score', p => { for (const e of p.entries || []) noteScreenText(e.custom_name) })
    // PACKET_STATS=1: 届いたパケットの種類と数を1分ごとに出す(何で知らせてくるサーバーか調べる)
    if (process.env.PACKET_STATS) {
      const counts = {}
      client.on('packet', packet => {
        const name = packet.data?.name
        if (!name) return
        counts[name] = (counts[name] || 0) + 1
        if (counts[name] <= 2 && !/level_chunk|subchunk|move|network_chunk|update_block|set_entity_data|add_|level_event|level_sound|animate|player_list|crafting|creative|available|biome|resource_pack|start_game/.test(name)) console.log(`[stats] ${name}: ${JSON.stringify(packet.data.params, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 300)}`)
      })
      setInterval(() => console.log('[stats] ' + Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')), 60000)
    }
    client.on('text', p => { if (p.type === 'tip' || p.type === 'popup' || p.type === 'jukebox_popup') noteScreenText(p.message) })
    // 画面の上に出る通知(トースト)。誘いなどで使うサーバーがある
    client.on('toast_request', p => console.log(`📨 通知: ${String(p.title || '').replace(/§./g, '')} ${String(p.message || '').replace(/§./g, '')}`.slice(0, 200)))

    // サーバーのメニュー(フォーム)。ロビーでサーバーを選ぶ画面など。SERVER_PICK に合うボタンがあれば押す
    client.on('modal_form_request', p => this.onForm(p))
    // 新しい形式の画面(データ駆動 UI)。minecraft-data の形が実物と合わないので、生のバイト列から読む(src/core/ddui.js)
    this.ddui = new DduiState()
    client.on('packet', des => {
      const name = des?.data?.name
      if (name !== 'clientbound_data_store' && name !== 'clientbound_data_driven_ui_show_screen' && name !== 'clientbound_data_driven_ui_close_screen') return
      try {
        if (name === 'clientbound_data_store') this.ddui.apply(parseDataStore(des.fullBuffer))
        else if (name === 'clientbound_data_driven_ui_show_screen') this.onDduiScreen(parseShowScreen(des.fullBuffer))
        else {
          const { formId } = parseCloseScreen(des.fullBuffer)
          if (this.pendingForm?.kind === 'ddui' && (formId === null || this.pendingForm.formId === formId)) this.pendingForm = null
          if (this.autoForm?.kind === 'ddui' && (formId === null || this.autoForm.formId === formId)) this.autoForm = null
        }
      } catch (e) {
        if (!this.dduiWarned) { this.dduiWarned = true; console.log(`⚠️ 新しい形式の画面が読めない: ${e.message}`) }
      }
    })
    // NPC との会話の画面
    client.on('npc_dialogue', p => this.onNpcDialogue(p))

    client.on('correct_player_move_prediction', p => {
      if (process.env.DEBUG) {
        const d = Math.hypot(p.position.x - this.pos.x, p.position.y - EYE_HEIGHT - this.pos.y, p.position.z - this.pos.z)
        const at = (x, y, z) => this.world.getBlock(x, y, z)?.name
        const sp = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
        console.log(`[debug] 補正 ${d.toFixed(2)} 自分=${['x', 'y', 'z'].map(a => this.pos[a].toFixed(2))} サーバー=${['x', 'y', 'z'].map(a => sp[a].toFixed(2))} 足元=${at(sp.x, sp.y, sp.z)}/${at(sp.x, sp.y - 0.5, sp.z)} ground=${p.on_ground}`)
      }
      this.applyCorrection(p)
    })

    // 腕振り(誰に殴られたか判定するため)
    client.on('animate', p => {
      const entity = this.entities.get(key(p.runtime_entity_id))
      if (entity && p.action_id === 'swing_arm') entity.lastSwing = Date.now()
    })

    // ノックバック
    client.on('set_entity_motion', p => {
      if (key(p.runtime_entity_id) !== this.runtimeId) return

      const { x, y, z } = p.velocity
      if (Math.hypot(x, y, z) < 0.01) return

      // 同じノックバックが2回届く(同じ tick・同じ速さ)。2回目は無視する
      const same = this.lastKnockbackPacket && this.lastKnockbackPacket.tick === String(p.tick) && Math.abs(this.lastKnockbackPacket.x - x) < 1e-6
      this.lastKnockbackPacket = { tick: String(p.tick), x }
      if (same) return
      this.lastKnockbackTick = this.tickCount
      // サーバーは、決まった tick(p.tick)でノックバックをかける。その tick からやり直す
      // (届いた時にかけると遅れる。サーバーの補正(ノックバック込み)が先に届いていたら、2回かけることになる)
      const tick = p.tick !== undefined ? BigInt(p.tick) : -1n
      if (tick >= 0n && this.lastCorrectionTick !== undefined && this.lastCorrectionTick >= tick) return
      const history = this.inputHistory || []
      const base = tick >= 0n && history.find(h => h.tick === tick - 1n)
      if (base && !this.body.gliding) {
        this.body.pos = { ...base.pos }
        this.body.vel = { x, y, z }
        this.body.onGround = false
        for (const h of history) if (h.tick >= tick) this.replayStep(h)
      } else {
        this.body.vel = { x, y, z }
      }
      this.lastKnockback = { x, z, at: Date.now() }
      if (process.env.DEBUG) console.log(`[debug] ノックバック tick=${this.tickCount} サーバーtick=${p.tick} vel=${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`)
    })

    client.on('entity_event', p => {
      if (key(p.runtime_entity_id) === this.runtimeId && p.event_id === 'hurt_animation') {
        this.onHurt()
      }
      // 自分のトーテムが壊れた: 左手は空になる(サーバーは左手の中身を送り直してこないことがあり、
      // まだトーテムがあると思ったまま入れ直さずに死んでいた)
      if (key(p.runtime_entity_id) === this.runtimeId && p.event_id === 'consume_totem') {
        console.log(`🗿 トーテムが壊れた(体力 ${this.health.toFixed(0)})。即入れ直す`)
        this.inventory.offhand = { network_id: 0 }
        this.inventory.totemTries = []
        this.inventory.equipTotem({ urgent: true })
      }

      const entity = this.entities.get(key(p.runtime_entity_id))
      // 繁殖: エサをもらった動物からハートが出た
      if (entity && p.event_id === 'love_particles') {
        entity.inLove = Date.now()
        if (process.env.DEBUG) console.log(`[debug] ${entity.name} が繁殖モードになった`)
      }
      // 釣り: 自分の浮きに魚がかかった
      if (entity && entity.name === 'fishing_hook' && p.event_id === 'fish_hook_hook' && distance3(entity.pos, this.pos) < 32) {
        this.survival.work.fishBite = Date.now()
      }
      if (entity && p.event_id === 'hurt_animation') {
        entity.lastHurt = Date.now()
        if (process.env.DEBUG && this.target && this.target.id === entity.id) console.log('[debug] 命中:', entity.name)
      }
    })

    // 体力・満腹度
    client.on('update_attributes', p => {
      if (key(p.runtime_entity_id) !== this.runtimeId) return

      for (const a of p.attributes) {
        if (a.name === 'minecraft:health') this.onHealth(a.current)
        if (a.name === 'minecraft:player.hunger') this.hunger = a.current
        if (a.name === 'minecraft:player.level') this.xpLevel = a.current
        // 歩く速さ(ふつう 0.1。走る・効果で変わる)。物理の計算に使う
        if (a.name === 'minecraft:movement') {
          if (process.env.DEBUG && Math.abs((this.body.speed ?? 0.1) - a.current) > 1e-6) console.log(`[debug] 歩く速さ ${(this.body.speed ?? 0.1).toFixed(4)} → ${a.current.toFixed(4)} 元=${a.default} 変化=${JSON.stringify((a.modifiers || []).map(m => [m.name, m.amount, m.operation]))}`)
          this.body.speed = a.current
        }
      }
    })

    client.on('set_health', p => this.onHealth(p.health))

    client.on('respawn', p => this.onRespawnPacket(p))

    // パーティクル(!cmd scan で近い・遠いを出す。10秒・300個まで覚える)
    client.on('spawn_particle_effect', p => this.noteParticle(String(p.particle_name || '').replace(/^minecraft:/, ''), p.position))
    client.on('level_event', p => {
      if (typeof p.event === 'string' && p.event.startsWith('particle_') && p.position) this.noteParticle(p.event.slice(9), p.position)
    })

    // チャット・死亡メッセージ
    client.on('text', p => this.onText(p))

    // 仲間が入ってきたら挨拶
    // スキンを変えた(チャットに出す)
    client.on('player_skin', p => {
      const name = this.playerNames?.get(String(p.uuid))
      if (name && !isSelfName(name)) console.log(`👕 ${name} がスキンを変えた${p.skin?.skin_id ? `(${String(p.skin.skin_id).slice(0, 40)})` : ''}`)
    })

    client.on('player_list', p => {
      const records = Array.isArray(p.records) ? p.records : (p.records?.records || []).map(r => ({ ...r, type: p.records.type }))
      // 一覧にいる人の uuid(一覧にいないプレイヤーは、アンチチートのおとりなので狙わない)
      for (const record of records) {
        if (!record.uuid) continue
        if (record.type === 'add') this.listedUuids.add(String(record.uuid))
        else if (record.type === 'remove') this.listedUuids.delete(String(record.uuid))
      }
      // オンラインの人(物資を届ける係を決めるのに使う)
      for (const record of records) {
        // 退出は uuid だけで届くことがあるので、覚えている名前で消す(all・random で、もういない人に送っていた)
        if (record.type === 'remove' && !record.username) {
          const name = this.playerNames?.get(String(record.uuid))
          if (name) this.online.delete(name)
          continue
        }
        if (!record.username) continue
        if (record.type === 'add') (this.playerNames ||= new Map()).set(String(record.uuid), record.username)
        if (record.type === 'add') this.online.add(record.username)
        if (record.type === 'add' && isSelfName(record.username)) this.selfUuid = String(record.uuid)
        // (持ち主が入ってきたら、/tell の送り先にする。TELL_TO で決めてもよい)
        if (record.type === 'add' && !this.ownerName && isOwner(record.username) && !isSelfName(record.username)) this.ownerName = process.env.TELL_TO || record.username
        else if (record.type === 'remove') this.online.delete(record.username)
      }
      if (!this.spawned || Date.now() - this.spawnedAt < 10000) return
      // 一度にたくさん届いた(順番待ちから本サーバーに移った・入り直した): 今いる人の一覧で、参加ではない
      const adds = records.filter(r => r.type === 'add' && r.username)
      if (adds.length >= 5) {
        for (const r of adds) (this.playerNames ||= new Map()).set(String(r.uuid), r.username)
        console.log(`👥 オンラインの人の一覧が届いた(${this.online.size}人)`)
        return
      }
      for (const record of records) {
        const name = record.username || this.playerNames?.get(String(record.uuid))
        if (record.type === 'add' && record.username) (this.playerNames ||= new Map()).set(String(record.uuid), record.username)
        if (!name || isSelfName(name)) continue
        console.log(record.type === 'add' ? `➕ 参加: ${name}` : `➖ 退出: ${name}`)
        app.onPlayer(name, record.type === 'add')
        if (!TEAM.includes(name)) this.greetJoinLeave(name, record.type === 'add')
      }
    })

    // ロビーから本サーバーへ移る(2段階のサーバー): 言われた所につなぎ直す
    client.on('transfer', p => {
      if (!p.server_address) return
      console.log(`🚪 サーバーから移動を頼まれた: ${HOST}:${PORT} → ${p.server_address}:${p.port}`)
      HOST = p.server_address
      PORT = p.port || 19132
      this.reconnectDelay = 500 // 本物のクライアントのように、すぐ移る
      this.reconnect('transfer')
    })

    client.on('kick', p => {
      const message = String(p.message || p.reason || '')
      console.log('👢 Kicked:', message)
      if (/you are banned|you have been banned|you're banned|ban length|banned by/i.test(message.replace(/§./g, ''))) {
        const forever = /permanent|forever|永久/i.test(message)
        this.reconnectDelay = (forever ? 24 * 60 : 60) * 60000
        this.reconnectWhy = 'BAN'
        if (HOST !== FIRST_HOST) { HOST = FIRST_HOST; PORT = FIRST_PORT }
        console.log(`⛔ BAN された(${message.replace(/§./g, '').replace(/\s+/g, ' ').trim().slice(0, 120)})。${forever ? '永久なので、24時間' : '1時間'}入り直さない(管理画面で止めるか、行き先を変えてください)`)
        return
      }
      const blocked = SERVER?.blockedKicks.find(k => k.re.test(message))
      if (blocked) {
        this.reconnectDelay = blocked.waitMin * 60000
        this.reconnectWhy = L('blocked.' + blocked.key)
        if (HOST !== FIRST_HOST) { HOST = FIRST_HOST; PORT = FIRST_PORT }
        console.log(`⛔ ${this.reconnectWhy}(${blocked.waitMin}分待ってから、もう一度だけ試す)`)
        return
      }
      const now = Date.now()
      this.kicks = (this.kicks || []).filter(k => now - k.at < 5 * 60000).concat({ at: now, message })
      if (this.kicks.filter(k => k.message === message).length >= 3) {
        this.reconnectDelay = 10 * 60000
        this.kicks = []
        // (移動先で弾かれ続けているなら、次は最初のアドレスから入り直す)
        if (HOST !== FIRST_HOST) { HOST = FIRST_HOST; PORT = FIRST_PORT }
        console.log(`⏸️ 同じ理由で3回弾かれたので、10分待ってから入り直す(${message.slice(0, 60)})`)
        return
      }
      // スキンで弾かれた(サーバーによって受け付けるスキンが違う): もう一方のスキンで入り直す
      // 同じアカウントがまだ入っていることになっている(キックされた直後や、同じアカウントの bot がほかにいる):
      // すぐ入り直すと毎回また弾かれるので、1分待つ
      // server_id_conflict: 同じ Microsoft アカウント(同じ Xbox の名前)の人か bot が、もうそのワールドにいる。
      // LAN のワールドで、2つの bot に同じアカウントでログインしていると、入るたびに弾かれ続ける
      if (/server_id_conflict/i.test(message)) {
        this.reconnectDelay = 5 * 60000
        this.reconnectWhy = '同じアカウントの bot か人が、もう入っている'
        console.log('⏳ 同じ Microsoft アカウントの bot か人が、もうこのワールドに入っている(server_id_conflict)。bot ごとに別のアカウントでログインしてください(5分後にもう一度試す)')
        return
      }
      if (/already connected|already logged in|logged in from another location/i.test(message)) {
        this.reconnectDelay = 60000
        console.log('⏳ 同じアカウントがまだ入っていることになっているので、1分待ってから入り直す(同じアカウントの bot が2つ動いていないかも見てください)')
      }
      if (/invalidSkin|invalid_?(platform_)?skin|skin/i.test(message)) {
        SKIN = SKIN === 'custom' && skinFile(USERNAME) ? 'classic' : SKIN === 'classic' ? 'default' : 'classic'
        console.log(`🎨 スキンで弾かれたので、${SKIN === 'default' ? '標準' : '自前(64x64)'}のスキンで入り直す`)
      }
    })

    client.on('error', err => {
      const message = String(err?.message || err)
      // ログインの断られ方は、すぐ入り直しても変わらない。何度も問い合わせると Microsoft に止められる(429)ので、長く待つ
      // (429 は認証の問い合わせで起きることもあるので、先に見る)
      if (/\b429\b|Too Many Requests|request is blocked/i.test(message)) {
        console.log('❌ Microsoft に「問い合わせが多すぎる」と一時的に止められた(429)。15分待ってからもう一度試す')
        this.reconnectDelay = 15 * 60000
        this.reconnectWhy = 'Microsoft に一時的に止められた(問い合わせが多すぎる)'
      } else if (/multiplayer\/bedrock\/authentication|UNAUTHORIZED|sign-in to Minecraft/i.test(message)) {
        console.log('❌ ログインはできたが、Minecraft に断られた(401)。このアカウントは Minecraft(統合版)を持っていないか、まだ一度も Minecraft に入ったことがありません。スマホや PC の Minecraft に、このアカウントで一度サインインしてから、bot を起動し直してください(10分後にもう一度試す)')
        this.reconnectDelay = 10 * 60000
        this.reconnectWhy = 'Minecraft に断られた(このアカウントで一度 Minecraft に入ってください)'
      } else if (/does not have an Xbox profile|signup\.live\.com/i.test(message)) {
        // (前は 5秒ごとに入り直して、そのたびに Microsoft に問い合わせていた。続けると、アカウントを止められることがある)
        console.log('❌ この Microsoft アカウントには Xbox のプロフィールがまだない。スマホや PC の Minecraft か xbox.com に、このアカウントで一度サインインしてプロフィール(ゲーマータグ)を作ってから、bot を起動し直してください(30分後にもう一度試す)')
        this.reconnectDelay = 30 * 60000
        this.reconnectWhy = 'Xbox のプロフィールがない(一度 Minecraft か xbox.com にサインインしてください)'
      } else if (/service abuse mode/i.test(message)) {
        console.log('❌ Microsoft がこのアカウントを「サービスの悪用」として止めている。account.live.com にサインインして、出てくる確認(電話番号など)を済ませてください(1時間後にもう一度試す)')
        this.reconnectDelay = 60 * 60000
        this.reconnectWhy = 'Microsoft にアカウントを止められている(account.live.com で確認してください)'
      } else if (/expired_token|device code has expired/i.test(message)) {
        console.log('❌ ログインのコードの期限が切れた(15分)。管理画面の「コードを出し直す」か、起動し直してください')
      } else {
        console.log('❌ Bot error:', message.split('\n')[0].slice(0, 300))
      }
      if (!this.spawned) this.reconnect('error')
    })

    client.on('close', () => this.reconnect('close'))
  }

  noteParticle(name, pos) {
    if (!pos || !Number.isFinite(pos.x)) return
    const now = Date.now()
    this.particles ||= []
    this.particles.push({ name, pos: { x: pos.x, y: pos.y, z: pos.z }, at: now })
    if (this.particles.length > 300 || now - this.particles[0].at > 10000) this.particles = this.particles.filter(q => now - q.at <= 10000).slice(-300)
  }

  recentParticles() {
    const now = Date.now()
    return (this.particles || []).filter(q => now - q.at <= 10000)
  }

  // 相手の向き(アプリの視点・操作の画面で、体の向きを描くのに使う)
  noteEntityYaw(id, yaw) {
    const entity = this.entities.get(id)
    if (entity && Number.isFinite(yaw)) entity.yaw = yaw
  }

  addEntity(runtimeId, uniqueId, data) {
    const id = key(runtimeId)

    this.entities.set(id, {
      id,
      ...data,
      pos: { ...data.pos },
      vel: { x: 0, y: 0, z: 0 },
      lastUpdate: Date.now(),
      firstSeen: Date.now(),
      lastSwing: 0,
      lastHurt: 0
    })

    this.uniqueToRuntime.set(key(uniqueId), id)
  }

  // 位置を更新して、速度(1tickあたり)を推定する
  updateEntityPosition(id, position) {
    const entity = this.entities.get(id)
    if (!entity) return

    const now = Date.now()
    const offset = entity.type === 'player' ? EYE_HEIGHT : 0
    const next = { x: position.x, y: position.y - offset, z: position.z }

    const ticks = Math.max(1, (now - entity.lastUpdate) / TICK_MS)
    if (ticks < 10) {
      // なめらかにするため前の推定と混ぜる
      for (const axis of ['x', 'y', 'z']) {
        const v = (next[axis] - entity.pos[axis]) / ticks
        entity.vel[axis] = entity.vel[axis] * 0.5 + v * 0.5
      }
    } else {
      entity.vel = { x: 0, y: 0, z: 0 }
    }

    // 最後に動いた時刻(止まっている相手は危なくない)
    if (!entity.lastMoved || distance3(entity.pos, next) > 0.05) entity.lastMoved = now

    entity.pos = next
    entity.lastUpdate = now
  }

  // サーバーに位置を決められた(テレポート・押し戻し)
  onServerPosition(position, mode) {
    const from = { ...this.pos }
    if (mode === 'teleport' || mode === 'reset') {
      this.movedAt = Date.now()
      this.sentLogLeft = Math.max(this.sentLogLeft || 0, 6) // DEBUG: テレポートのあと送る位置を少し出す
      if (Math.hypot(position.x - this.pos.x, position.z - this.pos.z) > 16) {
        this.movedFarAt = Date.now() // 別の場所に着いた(キット選択をやり直す)
        // FFA: キットを選んで5秒以内に遠くへ移された = 会場へ送られた。それ以外で遠くへ移された = 会場を出た(やられた・戻った)
        const toArena = process.env.FFA === '1' && this.kitChosenAt && Date.now() - this.kitChosenAt < 5000
        if (toArena !== !!this.ffaInArena) console.log(toArena ? '🏟️ FFA: キットを選んで会場へ送られた。戦う' : '🏟️ FFA: 会場を出た')
        this.ffaInArena = toArena
      }
    }
    if (this.awaitingPosition && process.env.DEBUG) console.log(`[debug] 本当の位置が届いた(${((Date.now() - this.awaitingPosition) / 1000).toFixed(1)}秒後)。送り始める`)
    this.awaitingPosition = 0
    // DEBUG: サーバーに位置を決められた(入った直後のほかに、戻された(めり込み・動きすぎ)ときも)。足もとのブロックも出す
    if (process.env.DEBUG) {
      const d = Math.hypot(position.x - this.pos.x, position.y - EYE_HEIGHT - this.pos.y, position.z - this.pos.z)
      const under = this.world.getBlock(this.pos.x, this.pos.y - 0.5, this.pos.z)?.name ?? '?'
      const feet = this.world.getBlock(this.pos.x, this.pos.y + 0.1, this.pos.z)?.name ?? '?'
      console.log(`[debug] サーバーが位置を決めた(${mode}) ${['x', 'y', 'z'].map(k => position[k].toFixed(2)).join(',')} ずれ${d.toFixed(2)} 足=${feet} 下=${under}`)
    }
    this.teleport({ x: position.x, y: position.y - EYE_HEIGHT, z: position.z })
    this.duelOnTeleport?.(from, this.pos)

    if (mode === 'teleport' || mode === 'reset') {
      if (Date.now() < (this.settleUntil || 0) + 3000) this.settle(3000)
      this.handledTeleport = true
      this.path = null
      if (mode === 'teleport') this.lastTeleport = this.ticks
    }
    if (mode === 'teleport') this.arrivedAt = Date.now()
  }

  // サーバーの位置の補正(correct_player_move_prediction): バニラのクライアントと同じように、
  // サーバーの位置・速さ(delta)・着地を受け取って、その tick より後に送った入力をやり直す
  // (前は速さを0にしていたので、ノックバックで浮いている最中に補正されると落ちて、また補正されるのを繰り返していた)
  applyCorrection(p) {
    const tick = BigInt(p.tick ?? -1)
    const history = (this.inputHistory || []).filter(h => h.tick > tick)
    if (process.env.DEBUG) {
      const at = (this.inputHistory || []).find(h => h.tick === tick)
      const f = v => v ? ['x', 'y', 'z'].map(k => v[k].toFixed(2)).join(',') : '-'
      const d5 = (a, b) => a && b ? ['x', 'y', 'z'].map(k => (b[k] - a[k]).toFixed(5)).join(',') : '-'
      const serverFeet = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
      const nb = (dx, dy, dz) => this.world.getBlock((at?.pos.x ?? 0) + dx, (at?.pos.y ?? 0) + dy, (at?.pos.z ?? 0) + dz)?.name?.replace(/_stairs$/, '段').replace('cobbled_deepslate', 'CD').replace('stone_brick', 'SB') ?? '?'
      console.log(`[debug] 補正のずれ 位置=${d5(at?.pos, serverFeet)} 速さ=${d5(at?.vel, p.delta)} 足=${nb(0, 0.01, 0)} 下=${nb(0, -0.5, 0)} 操作=${Object.keys(at?.controls || {}).filter(k => at.controls[k]).join('+')}`)
      // 高さがずれたときは、サーバーの足もとの周り(3x3)のブロックと、その当たり判定の上端を出す(見えていない段差を探す)
      if (Math.abs(serverFeet.y - (at?.pos.y ?? serverFeet.y)) > 0.01) {
        const around = []
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          const b = this.world.getBlock(serverFeet.x + dx, serverFeet.y - 0.01, serverFeet.z + dz)
          around.push(`${b?.name ?? '?'}${b?.boxes?.length ? '^' + Math.max(...b.boxes.map(x => x[4])).toFixed(3) : ''}`)
        }
        const above = [1, 2, 3].map(dy => this.world.getBlock(serverFeet.x, serverFeet.y + dy, serverFeet.z)?.name ?? '?').join('/')
        console.log(`[debug] 補正の高さ サーバーの足=${serverFeet.y.toFixed(3)} 周り(y=${Math.floor(serverFeet.y - 0.01)}): ${around.join(' ')} 上(+1/+2/+3)=${above}`)
      }
      if (process.env.DEBUG_CORR) for (const h of (this.inputHistory || []).filter(h => h.tick <= tick && h.tick > tick - 12n)) console.log(`[debug]   tick=${h.tick} pos=${f(h.pos)} vel=${['x', 'y', 'z'].map(k => h.vel[k].toFixed(3)).join(',')} ground=${h.ground} yaw=${h.yaw.toFixed(0)} 操作=${Object.keys(h.controls).filter(k => h.controls[k]).join('+')}`)
      console.log(`[debug] 補正の詳しく tick=${tick} 今=${this.tickCount} あと${history.length} その時の自分 pos=${f(at?.pos)} vel=${f(at?.vel)} ground=${at?.ground} / サーバー vel=${f(p.delta)} ground=${p.on_ground} ノックバック=${at?.kb ? Number(this.tickCount - at.kb) : '-'}tick前`)
    }
    // 止まっている(settle)間に、サーバーが下へ動かしてくる(落ちている): 止まるのをやめて、本物と同じく落ちる
    // (空中へテレポートされたあと止まっていて、毎 tick 1つ前の位置に戻され続けていた)
    if (this.settleUntil && Date.now() < this.settleUntil && p.position.y - EYE_HEIGHT < this.body.pos.y - 0.3) {
      if (process.env.DEBUG) console.log('[debug] サーバーが落としてくるので、止まるのをやめる')
      this.settleUntil = 0
      this.settleStartedAt = 0
    }
    if (tick < 0n || history.length > 40 || this.body.gliding) return this.onServerPosition(p.position, 'reset')
    this.lastCorrectionTick = tick
    this.body.pos = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
    this.body.vel = { x: p.delta.x, y: p.delta.y, z: p.delta.z }
    this.body.onGround = !!p.on_ground
    for (const h of history) this.replayStep(h)
  }

  // 覚えておいた1 tick 分の入力で、もう一度動かす(飛んでいた tick は飛ぶ動きで。前は重力つきでやり直して、飛んでいる最中の補正のあとに下へずれていた)
  replayStep(h) {
    if (h.flying) this.flyStep(h.controls, h.yaw, true)
    else physics.step(this.world, this.body, h.controls, h.yaw)
  }

  // 入った直後・ディメンションが変わった直後は、本物のクライアント(地形を読み込み中)のように
  // ms のあいだ、まったく動かない(重力の計算もしない。サーバーにもらった位置をそのまま送る)。
  settle(ms) {
    this.settleUntil = Math.max(this.settleUntil || 0, Date.now() + ms)
    this.settleStartedAt ??= Date.now()
    this.body.vel = { x: 0, y: 0, z: 0 }
  }

  settling() {
    if (Date.now() >= (this.settleUntil || 0)) { this.settleStartedAt = 0; return false }
    const loaded = this.world.isLoaded(this.pos.x, this.pos.z)
    // 足もと(128ブロック下まで)に何もない(地形が届いていて空っぽ)なら止まらない。本物と同じく落ちる
    // (ボット対策の確かめの場所(何もない所に入れて、重力どおり落ちるかを見る)で、止まっていて切断されていた)
    if (loaded && !this.groundBelow()) {
      if (!this.voidSettleLogged) { this.voidSettleLogged = true; console.log('🕳️ 足もとに何もない場所なので、止まらずに落ちる(ボット対策の確かめかもしれない)') }
      this.settleUntil = 0
      this.settleStartedAt = 0
      return false
    }
    // 地形がいつまでも届かない(Geyser 経由のサーバーなど): 止まって浮いたままだと、
    // 本物のBDSでは平気でも、バニラのJavaサーバー側の「floating too long」で蹴られることがある
    // (地形が届くより先に、6秒の静止だけで蹴られた)。3秒待っても届かなければ、
    // 地形が無くても本物と同じく重力どおり落ち始める
    if (!loaded && Date.now() - (this.settleStartedAt || Date.now()) > 3000) {
      if (!this.voidSettleLogged) { this.voidSettleLogged = true; console.log('🕳️ 地形がまだ届かないが、止まったままだと「floating too long」扱いになりうるので、落ち始める') }
      this.settleUntil = 0
      this.settleStartedAt = 0
      return false
    }
    return true
  }

  // 足もと(128ブロック下まで)に、立てるブロックか水があるか
  groundBelow() {
    for (let y = Math.floor(this.pos.y); y > Math.floor(this.pos.y) - 128; y--) {
      const block = this.world.getBlock(this.pos.x, y, this.pos.z)
      if (block && (block.boxes.length > 0 || /water|lava/.test(block.name))) return true
    }
    return false
  }

  teleport(pos) {
    this.body.pos = { ...pos }
    this.body.vel = { x: 0, y: 0, z: 0 }
    this.body.fallDistance = 0
  }

  // ==========================================================
  // 体力・死亡・リスポーン
  // ==========================================================

  onHealth(health) {
    const before = this.health
    this.health = health

    if (health <= 0 && !this.dead) {
      console.log('💀 Bot死亡 → リスポーン待機')
      if (this.pvp) {
        this.pvp.deaths++
        console.log(`💀 PvP でやられた(${this.pvp.deaths}${this.pvp.until === 'death' ? `/${this.pvp.count}` : ''})`)
      }
      this.deadSince = Date.now()
      this.survival.onDeath()
      this.dead = true
      this.deadGuessed = false
      this.target = null
      this.eating = null
      this.path = null
    } else if (health < before - 0.01 && !this.dead) {
      console.log(`💔 体力 ${before.toFixed(1)} → ${health.toFixed(1)}`)
    }
  }

  onHurt() {
    this.lastHurt = Date.now()
    if (this.sleeping) this.wakeUp()

    // 誰に殴られたか: 直前に腕を振ったプレイヤー、なければ近くの敵Mob
    let attacker = null
    let best = Infinity

    for (const entity of this.entities.values()) {
      const d = distance3(entity.pos, this.pos)

      const swung = entity.type === 'player' && Date.now() - entity.lastSwing < 400 && d < 6
      const hostileNear = entity.type === 'mob' && HOSTILE_MOBS.has(entity.name) && d < 4

      if ((swung || hostileNear) && d < best) {
        attacker = entity
        best = d
      }
    }

    if (attacker) {
      this.lastAttacker = { id: attacker.id, time: Date.now() }
      if (attacker.type === 'player' && RETALIATE) this.noteHitBy(attacker)
    } else if (!this.body.inWater) {
      // 誰に殴られたか分からない(遠くの矢・見えない相手)。続いたら離れる(unseenDangerStep)
      this.unseenHits = (this.unseenHits || []).filter(t => Date.now() - t < 10000).concat(Date.now())
    }

    // 殴られたら横移動の向きを変える(読まれにくくする)
    if (Math.random() < 0.5) this.strafeDir *= -1
  }

  // 誰に殴られたか分からないまま、10秒に2回以上削られて体力12以下: 5秒走って離れる。
  // 向きは、近く(24ブロック以内)の弓の敵の反対、いなければ最後のノックバックの向き(撃ってきた方の反対)
  unseenDangerStep(threat) {
    const now = Date.now()
    if (!this.survival.enabled || this.duel || process.env.FFA === '1') return false
    const u = this.unseenEscape
    if (!u || now > u.until) {
      this.unseenEscape = null
      const hits = (this.unseenHits || []).filter(t => now - t < 10000)
      if (hits.length < 2 || this.health > 12 || (threat && distance3(threat.pos, this.pos) < 4)) return false
      const archer = this.nearestEntity(e => RANGED_MOBS.has(e.name), 24)
      const kb = this.lastKnockback && now - this.lastKnockback.at < 3000 ? this.lastKnockback : null
      let yaw = null
      if (archer) yaw = yawTo(archer.pos, this.pos)
      else if (kb && Math.hypot(kb.x, kb.z) > 0.05) yaw = yawTo({ x: 0, z: 0 }, { x: kb.x, z: kb.z })
      if (yaw === null) yaw = this.yaw + 180
      this.unseenHits = []
      this.unseenEscape = { yaw, until: now + 5000 }
      console.log(`🏃 見えない相手に削られている(体力 ${this.health.toFixed(0)}${archer ? `、${archer.name} がいる` : ''}): 走って離れる`)
    }
    this.mode = 'flee'
    this.target = null
    this.wantYaw = this.unseenEscape.yaw
    this.moveToward(this.unseenEscape.yaw, { sprint: this.hunger > 6 })
    if (this.body.collidedHorizontally && this.body.onGround) this.controls.jump = true
    return true
  }

  // ---- 仕返し(PvP モード) ----
  // 同じ相手に15秒のうちに REVENGE_HITS 回殴られたら、サバイバルを止めてその相手と戦う
  noteHitBy(attacker) {
    const now = Date.now()
    this.hitsBy = this.hitsBy || new Map()
    const hits = (this.hitsBy.get(attacker.name) || []).filter(t => now - t < 15000).concat(now)
    this.hitsBy.set(attacker.name, hits)
    if (hits.length >= REVENGE_HITS && !this.revenge && !this.dead) this.startRevenge(attacker.name)
  }

  startRevenge(name, why = null) {
    this.revenge = { name, since: Date.now(), lastSeen: Date.now(), survivalWas: this.survival.enabled, forcedWas: this.forcedTarget }
    this.survival.enabled = false
    this.forcedTarget = name
    console.log(`⚔️ PvP モード ON: ${why || `${name} に${REVENGE_HITS}回殴られた`}(サバイバルを止めて戦う)`)
    if (!why) this.say(`${name} さん、やり返します!`)
  }





  // ダッシュジャンプ: 走って前へ進んでいる間は、着地するたびに跳ぶ(人がよくやる、少し速い進み方)。
  // 相手が4ブロック以内(クリティカルのジャンプを使う)・頭の上がふさがっている・水の中・しゃがみ中・走り始めて0.25秒以内はしない
  sprintJump() {
    const c = this.controls
    if (process.env.SPRINT_JUMP === '0') return
    const running = c.sprint && c.forward && !c.back && !c.sneak && this.body.onGround && !this.body.inWater
    this.sprintTicks = running ? (this.sprintTicks || 0) + 1 : 0
    if (!running || this.sprintTicks < 5 || c.jump) return
    if (this.ticks < (this.noSprintJumpUntil || 0)) return
    // 食べ物が足りないとき(食べ物を持っていない・満腹度 10 以下)は跳ばずに走るだけ。走りながらのジャンプは満腹度の減りが
    // 走るだけよりずっと多い(1回 0.2)が、速さは2割ほどしか変わらない。戦いで相手へ詰めるときは跳ぶ
    if ((this.hunger <= 10 || !this.inventory.hasFood()) && !this.target) return
    if (this.target && distance3(this.target.pos, this.pos) < 5) return // 殴り合いの最中は跳ばない(相手へ詰めるときは5ブロックまで跳ぶ)
    if (this.world.isSolid(this.pos.x, this.pos.y + 2.2, this.pos.z)) return
    // 進む先(1.5・2.5 ブロック先)の足もとに地面がなければ跳ばない(崖・穴のふちで跳ぶと、落ちたり、狙った所を越えたりする)
    const rad = this.yaw * Math.PI / 180
    for (const d of [1.5, 2.5]) {
      const x = this.pos.x - Math.sin(rad) * d
      const z = this.pos.z + Math.cos(rad) * d
      if (!this.world.isSolid(x, this.pos.y - 0.5, z) && !this.world.isSolid(x, this.pos.y - 1.5, z) && !this.world.isSolid(x, this.pos.y + 0.5, z)) return
    }
    c.jump = true
  }

  // 角でよける: 前へ進もうとして壁にぶつかり、0.2秒以上ほとんど進めなければ、左右の空いている方へ 0.4秒よける
  // (ブロックの角に当たると、ジャンプするだけで止まっていた)
  steerAroundCorners() {
    if (process.env.DODGE === '0') return
    const c = this.controls
    if (this.dodge && this.ticks < this.dodge.until) {
      c.left = this.dodge.dir < 0
      c.right = this.dodge.dir > 0
      return
    }
    this.dodge = null
    const speed = Math.hypot(this.body.vel.x, this.body.vel.z)
    if (c.forward && this.body.collidedHorizontally && speed < 0.03) this.blockedTicks = (this.blockedTicks || 0) + 1
    else this.blockedTicks = 0
    if (this.blockedTicks < 4) return
    this.blockedTicks = 0
    // 左右のどちらが空いているか(足と頭の高さ)
    const free = dir => {
      const rad = (this.yaw + dir * 90) * Math.PI / 180
      const x = this.pos.x - Math.sin(rad) * 0.8
      const z = this.pos.z + Math.cos(rad) * 0.8
      return !this.world.isSolid(x, this.pos.y + 0.1, z) && !this.world.isSolid(x, this.pos.y + 1.1, z)
    }
    const dir = free(-1) && !free(1) ? -1 : free(1) && !free(-1) ? 1 : (Math.random() < 0.5 ? -1 : 1)
    this.dodge = { dir, until: this.ticks + 8 }
    c.left = dir < 0
    c.right = dir > 0
  }


  // ---- ベッドウォーズ ----
  isBed(name) {
    return /(^|:)([a-z_]+_)?bed$/.test(name || '')
  }

  // 自分のベッド(試合が始まったときにいちばん近かったベッドと、その隣のマス)か
  isOwnBed(p) {
    const own = this.bedwars?.own
    return !!own && Math.abs(p.x - own.x) <= 1 && Math.abs(p.z - own.z) <= 1 && Math.abs(p.y - own.y) <= 1 && this.isBed(this.world.getBlock(p.x, p.y, p.z)?.name)
  }


  // 目的地へ1マスずつ進む(ベッドウォーズ)。x か z の離れている方の軸に沿って、
  //  ・次のマスの床がなければ、今立っているブロックの横に置いて床にする
  //  ・次のマスがふさがっていたら掘る(自分のベッドなら横へよける)
  //  ・どれでもなければ、次のマスの真ん中へ歩く
  bridgeStep(goal) {
    const skills = this.survival.skills
    const f = { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y + 0.01), z: Math.floor(this.pos.z) }
    const dx = goal.x - f.x
    const dz = goal.z - f.z
    const alongX = Math.abs(dx) >= Math.abs(dz)
    let step = alongX ? { x: Math.sign(dx), z: 0 } : { x: 0, z: Math.sign(dz) }
    if (!step.x && !step.z) return false
    let next = { x: f.x + step.x, y: f.y, z: f.z + step.z }
    // 自分のベッドがじゃまなら、横のマスへよける
    if (this.isOwnBed(next) || this.isOwnBed({ ...next, y: next.y + 1 })) {
      const side = alongX ? { x: 0, z: dz >= 0 ? 1 : -1 } : { x: dx >= 0 ? 1 : -1, z: 0 }
      next = { x: f.x + side.x, y: f.y, z: f.z + side.z }
      if (this.isOwnBed(next)) next = { x: f.x - side.x, y: f.y, z: f.z - side.z }
    }
    const floor = { x: next.x, y: next.y - 1, z: next.z }
    const head = { x: next.x, y: next.y + 1, z: next.z }
    // ふさがっていたら掘る(頭の高さから)
    for (const p of [head, next]) {
      if (!skills.isAir(p) && !skills.isLiquid(p) && this.world.isSolid(p.x, p.y, p.z)) {
        if (this.isOwnBed(p)) return false
        if (skills.canReach(p)) skills.startDig(p)
        else this.moveToward(yawTo(this.pos, { x: next.x + 0.5, y: next.y, z: next.z + 0.5 }), { sprint: false })
        return true
      }
    }
    // 床がなければ置く(立ち止まって、しゃがんで)
    if (!this.world.isSolid(floor.x, floor.y, floor.z)) {
      if (!skills.hasBuildingBlocks()) { console.log('🛏️ 橋にするブロックがない'); return false }
      // 今のマスの真ん中に寄ってから置く(はみ出していると落ちる)
      const cx = f.x + 0.5 - this.pos.x
      const cz = f.z + 0.5 - this.pos.z
      if (Math.hypot(cx, cz) > 0.25) {
        this.controls.sneak = true
        this.moveToward(yawTo(this.pos, { x: f.x + 0.5, y: f.y, z: f.z + 0.5 }), { sprint: false })
        return true
      }
      this.controls.sneak = true
      const r = skills.placeAt(floor, skills.buildingBlock())
      if (r === false) { console.log(`🛏️ 橋のブロックを置けない(${floor.x}, ${floor.y}, ${floor.z})`); return false }
      if (r && typeof r.then === 'function') console.log(`🧱 橋を1マス延ばす(${floor.x}, ${floor.y}, ${floor.z})`)
      return true
    }
    // 次のマスの真ん中へ歩く(橋の上はしゃがんで)
    const bridge = !this.world.isSolid(floor.x, floor.y - 1, floor.z)
    this.controls.sneak = bridge
    this.moveToward(yawTo(this.pos, { x: next.x + 0.5, y: next.y, z: next.z + 0.5 }), { sprint: false })
    if (this.body.collidedHorizontally && this.body.onGround) this.controls.jump = true
    return true
  }




  // 人の形の NPC(名前がない・プレイヤー一覧にいない)。キット選択のキャラクターの本体はこれだった
  isNpcPlayer(e) {
    return e.type === 'player' && (!e.name || (!!e.uuid && this.listedUuids.size > 0 && !this.listedUuids.has(e.uuid)))
  }



  // サーバーのお知らせ(チャット以外の文)を見て動く。どちらの経路で届いても呼ぶ
  onServerNotice(text) {
    text = String(text || '')
    if (/unexpected error occurred whilst trying to execute that command|Unknown or incomplete command|不明なコマンド/i.test(text)) this.onTellError()
    // ほかの人の土地(「[土地保護] ここは brinyleaf291 さんの保護です。」): その周り40ブロックは1時間掘らない・置かない
    if (/土地保護|の保護です|protected|claimed by|this land|can't break here|権限がありません/i.test(text) && this.spawned) {
      const zones = (this.claimZones ||= []).filter(z => z.until > Date.now())
      if (!zones.some(z => Math.hypot(z.x - this.pos.x, z.z - this.pos.z) < 20)) {
        zones.push({ x: this.pos.x, z: this.pos.z, r: 40, dimension: this.dimension || 0, until: Date.now() + 3600000 })
        console.log(`🚧 ほかの人の土地: (${Math.round(this.pos.x)}, ${Math.round(this.pos.z)}) のまわり40ブロックは掘らない(${text.slice(0, 60)})`)
        // 近くで2回以上ぶつかった(広い土地・人の町の中): 土地から離れる向きに250ブロック先へ移ってから暮らす
        // (人の土地のまわりで、掘れずにずっとうろうろしていた)
        const near = zones.filter(z => Math.hypot(z.x - this.pos.x, z.z - this.pos.z) < 100)
        if (near.length >= 2 && this.survival.enabled && !this.orders.goto) {
          const cx = near.reduce((a, z) => a + z.x, 0) / near.length
          const cz = near.reduce((a, z) => a + z.z, 0) / near.length
          let dx = this.pos.x - cx
          let dz = this.pos.z - cz
          const len = Math.hypot(dx, dz) || 1
          if (len < 1) { dx = 1; dz = 0 }
          const x = Math.round(this.pos.x + dx / len * 250)
          const z = Math.round(this.pos.z + dz / len * 250)
          this.orders.goto = { x, z, by: null }
          console.log(`🚧 人の土地が多いので、(${x}, ${z}) の方へ移って暮らす`)
          this.tellOwner(`人の土地が多いので (${x}, ${z}) へ移ります`, { important: true })
        }
        this.survival.skills?.cancelDig?.()
      }
      this.claimZones = zones
    }
    // 持ち主からなら、続いて開く画面で「許可」を押す。ほかの人のは押さない(画面は閉じる)
    const tpa = /^\[TPA\]\s*(\S+)\s/.exec(text.replace(/§./g, ''))
    if (tpa) {
      const from = tpa[1]
      if (isOwner(from) && !isSelfName(from)) {
        this.tpaFromOwnerAt = Date.now()
        console.log(`🌀 持ち主 ${from} の TPA。画面で許可する`)
        // 画面が開かなければ、コマンドでも許可する
        setTimeout(() => { if (this.tpaFromOwnerAt && Date.now() - this.tpaFromOwnerAt < 20000) this.runCommand('/tpaccept') }, 6000)
      } else console.log(`🌀 ${from} の TPA は持ち主ではないので受けない`)
    }
    if (/You were kicked from|アクセスが制限されています/.test(text)) this.lobbyCommandAt = 0
    // 移る先のサーバーに入れなかった(「server2 に接続できませんでした」): 1分後にもう一度コマンドを打つ
    if (process.env.LOBBY_COMMAND && /接続できませんでした|could not connect|unable to connect|failed to connect/i.test(text)) {
      const client = this.client
      if (!client.lobbyRetry) {
        client.lobbyRetry = setTimeout(() => {
          client.lobbyRetry = null
          if (this.client !== client || !this.spawned) return
          console.log('🔁 移る先のサーバーに入れなかったので、もう一度コマンドを打つ')
          this.runCommand(process.env.LOBBY_COMMAND)
        }, 60000)
      }
    }
    if (this.duel && /DUEL RESULT|Duelが終了|Winner:|Loser:/i.test(text)) this.endDuel?.(text.trim().slice(0, 40))
  }


  endRevenge(why) {
    const r = this.revenge
    if (!r) return
    this.revenge = null
    if (this.duel?.phase === 'fight') this.duel = null
    this.forcedTarget = r.forcedWas || null
    this.target = null
    this.survival.enabled = r.survivalWas
    this.hitsBy?.delete(r.name)
    console.log(`🕊️ PvP モード OFF(${why}): サバイバルモード${r.survivalWas ? 'に戻る' : 'はもともとオフ'}`)
    if (why === '倒した') this.say(`${r.name} さんを倒しました。作業に戻ります`)
  }

  // 毎tick: 相手が見えなくなった・長すぎるときは仕返しをやめる
  revengeTick() {
    const r = this.revenge
    if (!r) return
    const now = Date.now()
    if (this.findPlayer(r.name)) r.lastSeen = now
    if (now - r.lastSeen > 30000) this.endRevenge('相手が30秒見えない')
    else if (now - r.since > 120000) this.endRevenge('2分たった')
  }

  onRespawnPacket(packet) {
    // state 0 = 死亡画面 → 少し待って「リスポーン」を押す
    if (packet.state === 0) {
      // 入った直後(生きている): スマホ・PC で開いたワールド(フレンド・LAN)は、本当の位置を move_player でなく
      // この respawn で伝えてくる(位置は目の高さ)。捨てていて、5秒待ってから仮の位置で動き出していた
      if (!this.dead && this.awaitingPosition && packet.position) {
        this.teleport({ x: packet.position.x, y: packet.position.y - EYE_HEIGHT, z: packet.position.z })
        this.onServerPosition(packet.position, 'reset')
        // 死んだまま抜けて入り直したとき(BDS)も、入った直後にこの state 0 が来る。死亡画面なので、入った合図(spawn)は
        // リスポーンを押すまで来ない。3秒たっても来なければ押す(押さずに45秒で時間切れ → 入り直し、をくり返していた。2026-11-03)
        clearTimeout(this.joinRespawnTimer)
        const client = this.client
        this.joinRespawnTimer = setTimeout(() => {
          if (this.client !== client || client._closed || this.spawned || this.dead || this.respawnRequested) return
          console.log('🔄 入り直したら死んだままだった → リスポーンボタンを押す')
          this.dead = true
          this.deadGuessed = true // (本当に死んだとは限らない。あとから入った合図が来たら生きていた)
          // (死んだ時刻がないと、押し直し・入り直しの「何秒たったか」が NaN になって、ずっと死んだまま止まっていた。2026-11-07)
          this.deadSince = Date.now()
          this.lastRespawnPress = Date.now()
          this.respawnRequested = true
          this.pressRespawn(packet.position)
        }, 3000)
        return
      }
      if (!this.dead || this.respawnRequested) return
      this.respawnRequested = true

      setTimeout(() => {
        console.log('🔄 リスポーンボタンを押す')
        this.pressRespawn(packet.position)
      }, random(800, 1500))
      return
    }

    if (packet.state !== 1) return

    const wasDead = this.dead

    this.pressRespawn(packet.position)
    this.teleport({ x: packet.position.x, y: packet.position.y - EYE_HEIGHT, z: packet.position.z })

    this.dead = false
    this.deadGuessed = false
    this.respawnRequested = false
    this.health = 20
    this.respawnLockUntil = Date.now() + 1000
    // 生き返った = スポーンへ移された。FFA ではキットを選び直してから飛び降りる
    // (前は移されたと思わず、やられるたびに素手(ロビーの道具)で飛び降りていた)
    if (wasDead) this.movedAt = this.movedFarAt = Date.now()

    if (wasDead) console.log(`✅ Respawn完了 → AI再開(${['x', 'y', 'z'].map(k => Math.floor(packet.position[k])).join(', ')})`)
  }

  pressRespawn(position) {
    // 動き方が「幽霊」: 復活しない(死んだ画面のまま、サーバーにいる)
    if (!app.allowRespawn()) {
      if (!this.ghostLogged) { this.ghostLogged = true; console.log('👻 幽霊なので復活しない') }
      this.deadSince = Date.now() // (生き返らないので入り直す、もしない)
      return
    }
    this.ghostLogged = false
    this.client.queue('respawn', {
      position,
      state: 2,
      runtime_entity_id: BigInt(this.runtimeId)
    })

    this.client.queue('player_action', {
      runtime_entity_id: BigInt(this.runtimeId),
      action: 'respawn',
      position: { x: 0, y: 0, z: 0 },
      result_position: { x: 0, y: 0, z: 0 },
      face: -1
    })
  }

  // ==========================================================
  // チャット
  // ==========================================================

  say(message) {
    // CHAT=0・アプリで自動チャットをオフ: 何も言わない(ログにだけ残す)
    if (process.env.CHAT === '0' || !app.allowSay()) {
      console.log(`🤐 ${L('quietChat0')} ${message}`)
      return
    }
    if (this.quiet()) {
      const now = Date.now()
      const forOwner = now - (this.ownerChatAt || 0) < 30000
      // 返事(名前を呼ばれた・話しかけられた)のときだけ話す。自分から(死んだ・やり返す などのひとこと)は話さない
      // (FFA で「うわー、死んじゃった」「やり返します!」と全体に話していた)
      const replying = now < (this.replyAllowedUntil || 0)
      this.saidPublic ||= new Map()
      if ((!forOwner && !replying) || (!forOwner && now - (this.saidPublicAt || 0) < PUBLIC_CHAT_INTERVAL * 1000) || now - (this.saidPublic.get(message) || 0) < 600000) {
        console.log(`🤐 ${L('quietHome')} ${message}`)
        return
      }
      this.saidPublicAt = now
      this.saidPublic.set(message, now)
    }
    this.chat(message)
  }

  // 入ったまま、スキンを skins/<名前>.png に変える(管理画面の「👕 スキン」・!cmd skin)。消したときはいつものスキンに戻す
  // (サーバーが受け付けなければ、次に入るときから。true = 送った)
  changeSkin() {
    if (!this.spawned || !this.selfUuid) return false
    const login = loginData(skinFile(USERNAME) ? 'custom' : SKIN === 'default' ? 'classic' : SKIN, USERNAME)
    if (!login.SkinData) return false
    try {
      this.client.queue('player_skin', { uuid: this.selfUuid, skin: skinPacket(login, VERSION), skin_name: '', old_skin_name: '', is_verified: true })
      if (SKIN !== 'default' && skinFile(USERNAME)) SKIN = 'custom'
      return true
    } catch (e) {
      console.log(`⚠️ スキンを送れなかった(${e.message})`)
      return false
    }
  }

  // チャットをそのまま送る(say と違って、家ではないサーバーでも黙らない。アプリから打ったチャット用)
  chat(message) {
    // 💬 チャット: オフ なら、どこから来た文でも送らない(ログにだけ残す。src/core/chat-gate.js)
    if (require('./chat-gate').chatOff(process.env, app)) {
      console.log(`🤐 ${L('quietChat0')} ${require('./chat-gate').maskSecret(message)}`)
      return
    }
    // アプリの設定で、送る前に文を変える(!cmd suffix など)
    message = app.decorateChat(message)
    app.afterChat(message)
    console.log(`🗣️ ${message}`)
    this.client.queue('text', {
      needs_translation: false,
      category: 'authored',
      type: 'chat',
      source_name: USERNAME,
      message,
      xuid: '',
      platform_chat_id: '',
      has_filtered_message: false,
      filtered_message: '', // 1.21.0〜1.21.2
      // 1.21.20〜1.21.130 は種類の名前も文字で送る
      chat: 'chat',
      whisper: 'whisper',
      announcement: 'announcement'
    })
  }

  onText(packet) {
    // ベッドの返事: "tile.bed.noSleep"(夜じゃない)、"tile.bed.notSafe"(敵が近い)など
    const bedKey = /tile\.bed\.[A-Za-z]+/.exec(packet.message || '')
    if (bedKey) {
      // respawnSet(リスポーン地点を設定)は成功。時刻を覚えておく(survival の spawnStep が見る)
      if (bedKey[0].endsWith('respawnSet')) this.respawnSetAt = Date.now()
      else this.bedMessage = bedKey[0]
      return
    }

    // 翻訳キーで届くお知らせ(死亡以外)も、キーと中身をログに出す(Duel の申請などを見落とさない)
    if (packet.type === 'translation' && !packet.message.startsWith('death.')) {
      const params = (packet.parameters || []).map(x => String(x).replace(/§./g, '')).join(' | ')
      const line = `${String(packet.message).replace(/§./g, '')}${params ? ` [${params}]` : ''}`
      console.log(`${INVITE_WORDS.test(line) ? `📨 ${L('invite')}` : `📢 ${L('translated')}`}: ${line.slice(0, 220)}`)
    }

    // 死亡メッセージ: "death.attack.player" など [やられた人, 倒した人]
    if (packet.type === 'translation' && packet.message.startsWith('death.')) {
      const [victim, killer] = packet.parameters || []
      app.onDeath(String(victim || '').replace(/§./g, ''), killer ? String(killer).replace(/§./g, '') : null, packet.message)
      // 死んだプレイヤーは、リスポーンするまで狙わない(倒した後も、しばらく死体を殴り続けていた)
      for (const entity of this.entities.values()) {
        if (entity.type !== 'player' || entity.name !== victim) continue
        this.notePvpDeath(entity)
        entity.deadAt = Date.now()
      }

      if (this.revenge && victim === this.revenge.name) this.endRevenge(isSelfName(killer) ? '倒した' : '相手が死んだ')

      if (isSelfName(victim)) {
        if (this.revenge) this.endRevenge('やられた')
        console.log(`☠️ 死因: ${packet.message} ${killer || ''}`)
        this.chatLog(`やられた${killer ? `(${killer})` : ''}`, { important: true })
        for (const h of this.history || []) console.log('   直前: ' + h)
        this.survival.noteDeath?.(packet.message, killer)
      } else if (victim && (TEAM.includes(victim) || isOwner(victim))) {
        // 物資を届けるのは仲間と持ち主だけ(ほかの人がわざと死んで物をもらえないように)
        this.planSupply(victim)
      }

      if (isSelfName(killer) && !isSelfName(victim)) {
        console.log('🏆 倒した:', victim)
        this.chatLog(`${victim} を倒した`, { important: true })

        if (SAY_GG && Math.random() < 0.7) {
          const words = ['gg', 'GG', 'gg!']
          setTimeout(() => this.say(words[Math.floor(Math.random() * words.length)]), random(600, 1800))
        }
      }
      return
    }

    // ささやき(/tell /w /msg): 管理画面のチャット欄に出す(ゲームの全体チャットには言い直さない。ささやきが漏れるので)。
    // 持ち主からなら、コマンドとしても聞く
    const whisper = this.readWhisper(packet)
    if (whisper) {
      console.log(`🤫 ${whisper.sender} からささやき: ${whisper.message}`)
      if (isOwner(whisper.sender)) whisper.message = commandPrefix(whisper.message)
      if (isOwner(whisper.sender) && whisper.message.startsWith('!')) this.commands.handle(whisper.sender, whisper.message)
      return
    }

    // PowerNukkitX はチャットを "<名前> メッセージ" の raw で送ってくる
    let sender
    let message

    if (packet.type === 'chat') {
      sender = packet.source_name
      message = packet.message
    } else if (packet.type === 'raw' || packet.type === 'json' || packet.type === 'json_whisper') {
      // tellraw は json / json_whisper({"rawtext":[{"text":"..."}]})で届く
      let text = packet.message || ''
      if (packet.type !== 'raw') {
        try { text = (JSON.parse(text).rawtext || []).map(r => r.text || '').join('') } catch (_) { return }
      }
      text = text.replace(/§./g, '')
      const match = /^<([^>]+)> (.*)$/.exec(text) || /^(?:\[[^\]]+\] )*([^\[\]»]{1,24}?) » (.*)$/.exec(text) ||
        /^(?:[^>]*?\s)?([^\s>]+) > (.*)$/.exec(text) || this.onlineColon(text)
      if (!match) {
        // チャット以外のサーバーのメッセージ(死んだ・お知らせなど)はログに出す。
        // 参加・退出("[+] 名前" など)は player_list の方で出すので、ここでは出さない
        if (text.trim() && !/^\[[+-]\] \S+$/.test(text.trim())) console.log(`📢 ${text.trim().slice(0, 200)}`)
        app.onIncoming(null, text.trim())
        this.onServerNotice(text)
        return
      }
      ;[, sender, message] = match
    } else {
      // system: サーバーのお知らせ(入室・退室など)
      if (packet.type === 'announcement') app.onIncoming(null, packet.message)
      if (packet.type === 'system') {
        console.log(`📢 ${String(packet.message || '').replace(/§./g, '').slice(0, 200)}`)
        app.onIncoming(null, String(packet.message || '').replace(/§./g, ''))
        this.onServerNotice(String(packet.message || '').replace(/§./g, ''))
      }
      else if (process.env.DEBUG && packet.type !== 'translation' && packet.type !== 'tip' && packet.type !== 'popup') console.log(`[debug] 読めないメッセージ(${packet.type}): ${String(packet.message).slice(0, 120)}`)
      return
    }

    message = (message || '').trim()
    // 名前に色コード(§r など)が付いてくるので取る
    sender = (sender || '').replace(/§./g, '')
    // 送り主のないチャット: 本文が "<名前> メッセージ" "名前 » メッセージ" なら、その人の発言
    // (Geyser のサーバーは、ふつうの発言をこの形で送ってくる)。それ以外はサーバーのお知らせ(返事しない)
    if (!sender) {
      const text = (message || '').replace(/§./g, '')
      const m = /^<([^>]+)> (.*)$/.exec(text) || /^(?:\[[^\]]+\] )*([^\[\]»]{1,24}?) » (.*)$/.exec(text) ||
        /^(?:[^>]*?\s)?([^\s>]+) > (.*)$/.exec(text) ||
        this.onlineColon(text)
      if (!m) {
        if (text) console.log(`📢 ${text.slice(0, 200)}`)
        app.onIncoming(null, text)
        this.onServerNotice(text)
        const kill = /^(\S+) killed (\S+)$/.exec(text)
        if (kill && this.revenge && [kill[1], kill[2]].some(n => n === this.revenge.name || isSelfName(n))) this.endRevenge(isSelfName(kill[1]) ? '倒した' : 'やられた')
        return
      }
      sender = m[1]
      message = m[2].trim()
    }
    // 持ち主は「.」「！」「ー」「-」でもコマンドを打てる(「.goto 0 0」= 「!goto 0 0」。サーバーによっては「!」が打てない)
    if (sender && isOwner(sender)) message = commandPrefix(message)
    if (message && !isSelfName(sender)) console.log(`🗨️ ${sender}: ${message}`)
    // 自分の発言がサーバーから戻ってきた(ほかの人にも見えている)
    else if (message && isSelfName(sender)) console.log(`📤 ${L('shownInChat')}: ${message.slice(0, 200)}`)
    if (message) app.onIncoming(sender, message)
    // 名前を呼ばれた(@名前・名前が入っている): 管理画面のチャット欄に出す(仲間の bot・自分は除く。ゲームの中では言い直さない)
    if (sender && message && !isSelfName(sender) && !TEAM.includes(sender) && this.mentionsMe(message) &&
      !(isOwner(sender) && (message.startsWith('!') || message.toLowerCase().startsWith(USERNAME.toLowerCase())))) {
      console.log(`📣 ${sender} に呼ばれた: ${message}`)
      this.reactToMention(sender, message)
    }

    if (isSelfName(sender)) return
    // 仲間の bot の発言はコマンドにしない(挨拶に名前が入っていて、コマンドだと思ってしまう)
    // おしゃべりとして、ときどき返事をする
    if (TEAM.includes(sender)) {
      this.chatter.onTeamChat(sender, message)
      return
    }

    if (isOwner(sender)) { this.ownerChatAt = Date.now(); this.ownerName = plainName(sender) === sender ? sender : sender }
    // 持ち主以外のコマンドは聞かない(ふつうの話しかけには返事をする)
    if (!isOwner(sender)) {
      if (message.startsWith('!')) {
        console.log(`🚫 ${sender} のコマンドは聞かない: ${message}`)
        if (!this.quiet() && Date.now() - (this.refusedAt || 0) > 60000) {
          this.refusedAt = Date.now()
          this.say(phrase(detectLang(message.slice(1)) || this.playerLang?.get(sender) || 'ja', 'owner', { name: sender }))
        }
      } else this.chatReply(sender, message)
      return
    }

    // ! で始まらない話しかけには、ふつうに返事をする(前は「家作って」「Mikan 来て」もコマンドにしていた。2026-11 の整理で消した)
    if (!message.startsWith('!')) {
      this.chatReply(sender, message)
      return
    }
    console.log(`💬 ${sender}: ${message}`)
    // !cmd … / !bot … は WebSocket(bot 自身のつながり)が受けて打つので、ここでは答えない
    if (/^!(cmd|bot)\b/i.test(message)) return
    if (!this.commands.handle(sender, message)) this.say('わからないコマンドです(!tell !go !stop !let !come !info !pvp)')
  }

  // 誰かが死んだら、物資を届ける(仲間のうち1人だけ: オンラインの仲間を決めた順に見て最初の人)
  planSupply(victim) {
    const helpers = TEAM.filter(name => name !== victim && (this.online.has(name) || isSelfName(name)))
    if (!helpers.length || !isSelfName(helpers[0])) return
    const inv = this.inventory
    const isFood = name => /^cooked_|^(bread|baked_potato|golden_carrot|apple)$/.test(name)
    const items = [
      { match: isFood, count: 16 },
      { match: 'torch', count: 16 },
      { match: name => name === 'cobblestone' || name === 'cobbled_deepslate', count: 32 },
      { match: name => /_log$/.test(name), count: 16 }
    ].filter(i => inv.count(i.match) > 0)
    // 余っている道具・武器(同じ種類の2本目以降)
    const kinds = {}
    inv.slots.forEach(item => {
      const m = /_(sword|pickaxe|axe|shovel)$/.exec(inv.name(item) || '')
      if (m) kinds[m[1]] = (kinds[m[1]] || 0) + 1
    })
    for (const [kind, n] of Object.entries(kinds)) if (n > 1) items.push({ match: name => name.endsWith('_' + kind) && !/^(diamond|netherite)_/.test(name), count: 1 })
    if (!items.length) return
    // もう何か届けに行っている(仲間の欲しい物など)ときは、そちらを先に
    if (this.giveTask) return
    console.log(`🎁 ${victim} が死んだので、物資を届ける`)
    this.say(`${victim} さん、物資を持っていきます`)
    // 仲間なら、見えなくても team/ に書いてある場所へ向かう
    this.giveTask = { name: victim, items, label: '物資', after: Date.now() + 8000, until: Date.now() + 180000, board: TEAM.includes(victim) }
  }

  // 参加・退出に挨拶する(その人がチャットで使った言葉で)。持ち主には1分に1回、
  // ほかの人には全体で GREET_INTERVAL 秒(ふつう8秒)に1回・同じ人には5分に1回まで。
  // 言えなかった分は、少し後にまとめず1人ずつ言う(すぐ出入りした人は、退出の挨拶にまとめる)
  // (お知らせの「Tip: …」などを発言と間違えないように)
  onlineColon(text) {
    const m = /^(?:\[[^\]]+\] )*([^:\s][^:]{0,31}): (.+)$/.exec(text)
    return m && this.online?.has(m[1].trim()) ? [m[0], m[1].trim(), m[2]] : null
  }

  greetJoinLeave(name, joined) {
    const owner = OWNERS.includes(plainName(name))
    if ((!GREET_INTERVAL || this.quiet()) && !owner) return
    this.greetQueue ||= []
    this.greetQueue = this.greetQueue.filter(g => g.name !== name) // 入ってすぐ出た人は、最後の方だけ
    if (this.greetQueue.length < 10) this.greetQueue.push({ name, joined, owner, at: Date.now() })
    if (!this.greetTimer) this.greetTimer = setInterval(() => this.greetNext(), 1000)
  }

  greetNext() {
    const now = Date.now()
    this.greetedPerson ||= new Map()
    this.greetQueue = (this.greetQueue || []).filter(g => now - g.at < 60000) // 1分たったら言わない
    const g = this.greetQueue[0]
    if (!g) {
      clearInterval(this.greetTimer)
      this.greetTimer = null
      return
    }
    if (!this.spawned || this.dead) return
    const key = `${g.name}:${g.joined}`
    if (now - (this.greetedPerson.get(key) || 0) < 5 * 60000) { this.greetQueue.shift(); return }
    const interval = g.owner ? 2000 : GREET_INTERVAL * 1000
    if (now - (this.greetedAt || 0) < interval || now - g.at < 1500) return
    this.greetQueue.shift()
    this.greetedAt = now
    this.greetedPerson.set(key, now)
    this.say(phrase(this.playerLang?.get(g.name) || 'ja', g.joined ? 'welcome' : 'leave', { name: g.name }))
  }

  // 自分のしていること(作業が変わった・倒した・死んだ)をチャットにも出す(!ログ オン/オフ。ふだんは出さない。LOG_TO_CHAT=1 で出す)
  // 作業の変わり目は30秒に1回まで
  chatLog(text, { important = false } = {}) {
    if (!this.logToChat || !this.spawned) return
    // 家以外のサーバーでは、全体のチャットには出さず、持ち主に /tell で送る(連投と注意されないように)
    if (this.quiet()) return this.tellOwner(`[${text}]`, { important })
    const now = Date.now()
    if (!important && now - (this.chatLoggedAt || 0) < 30000) return
    this.chatLoggedAt = now
    this.say(`[${text}]`)
  }

  // 持ち主(最後に話しかけてきた持ち主)に /tell で送る。15秒に1回まで(大事なものは5秒)
  tellOwner(text, { important = false } = {}) {
    const name = this.ownerName
    if (!name || !this.spawned || process.env.CHAT === '0' || !app.allowSay()) return
    const now = Date.now()
    if (now - (this.toldAt || 0) < (important ? 5000 : 15000)) return
    this.toldAt = now
    if (this.tellBroken) return
    const target = /\s/.test(name) ? `"${name}"` : name
    const command = TELL_COMMANDS[this.tellIndex || 0]
    console.log(`📨 ${name} に送る: ${text}`)
    this.tellSentAt = now
    this.runCommand(`${command} ${target} ${String(text).slice(0, 180)}`)
  }

  // /msg・/w の順に変える。どれもだめなら送るのをやめる
  onTellError() {
    if (!this.tellSentAt || Date.now() - this.tellSentAt > 3000) return
    this.tellSentAt = 0
    this.tellIndex = (this.tellIndex || 0) + 1
    if (this.tellIndex >= TELL_COMMANDS.length) {
      this.tellBroken = true
      console.log('📨 /tell・/msg・/w がどれも使えないので、持ち主への報告をやめる')
    } else console.log(`📨 ${TELL_COMMANDS[this.tellIndex - 1]} が使えないので、${TELL_COMMANDS[this.tellIndex]} にする`)
  }

  // ささやきを読む。Bedrock の /tell は whisper か、"commands.message.display.incoming"(翻訳)で届く。
  // プラグインのサーバーは "名前 whispers to you: …" "[名前 -> me] …" "From 名前: …" などの文字で送ってくる
  readWhisper(packet) {
    const clean = s => String(s || '').replace(/§./g, '').trim()
    if (packet.type === 'whisper' && packet.source_name) return { sender: clean(packet.source_name), message: clean(packet.message) }
    if (packet.type === 'translation' && /commands\.message\.display\.incoming/.test(packet.message || '')) {
      const [sender, message] = packet.parameters || []
      return sender ? { sender: clean(sender), message: clean(message) } : null
    }
    if (packet.type !== 'raw' && packet.type !== 'system') return null
    const text = clean(packet.message)
    const m = /^(\S+) (?:whispers to you|whispers|→ あなた|がささやきました): (.+)$/i.exec(text) ||
      /^\[(\S+) (?:->|→) (?:me|you|あなた)\] (.+)$/i.exec(text) ||
      /^(?:From|from) (\S+): (.+)$/.exec(text)
    return m && !isSelfName(m[1]) ? { sender: m[1], message: m[2].trim() } : null
  }

  // 自分の名前(@名前・名前そのもの)が入っているか
  // 💬 チャット オフのとき、呼ばれたら体で反応する(呼んだ人のほうを向いて、手を2回ふる。チャット・移動・攻撃はしない)
  reactToMention(sender, message) {
    const mr = require('./mention-reaction')
    const who = this.findPlayer(sender)
    // 戦い・寝ている・死んでいる・まだ入っていない(手ふりの予約が動く直前にも、もう一度見る)
    const busy = () => !this.spawned || this.dead || !!this.sleeping || !!this.revenge || !!this.duel || !!this.pvp || !!this.target || !!this.forcedTarget
    const chatOff = () => require('./chat-gate').chatOff(process.env, app)
    this.mentionReactedAt ||= new Map()
    const d = mr.decide({
      chatOff: chatOff(),
      named: mr.mentionsByName(message, [USERNAME, LOGIN_NAME]),
      visible: !!who,
      busy: busy(),
      lastAt: this.mentionReactedAt.get(sender),
      globalLastAt: this.mentionReactedAnyAt,
      now: Date.now()
    })
    if (!d.react) return
    this.mentionReactedAt.set(sender, Date.now())
    this.mentionReactedAnyAt = Date.now()
    if (this.mentionReactedAt.size > 50) this.mentionReactedAt.delete(this.mentionReactedAt.keys().next().value)
    this.lookAt(who, 0.9)
    console.log(`👋 ${sender} に呼ばれた → 体で反応(向く・手をふる。チャットはしない)`)
    const client = this.client
    const spawnedAt = this.spawnedAt // (死んで生き返った・入り直したあとの予約は動かさない)
    for (const at of mr.SWING_AT_MS) {
      setTimeout(() => {
        if (this.client !== client || this.spawnedAt !== spawnedAt || busy() || !chatOff()) return
        this.swingArm()
      }, at)
    }
  }

  mentionsMe(message) {
    const text = message.toLowerCase()
    return [USERNAME, LOGIN_NAME].filter(n => n && n.length >= 3).some(n => text.includes(n.toLowerCase()))
  }

  // 言われたことを普通のチャットに出す(3秒に1回まで。出した物にまた反応しないよう [ ] で始める)
  // 普通の会話にも、少しだけ反応する
  chatReply(sender, message) {
    const now = Date.now()
    // 返事し合いが続いたら(相手もこちらの返事に12秒以内に返す、が3回)、その人には5分返さない
    // (ほかの bot と「どうしたの?」「いい質問!」…と言い合い続けていた。2026-11-03)
    this.chatStreak ||= new Map()
    this.chatMutedUntil ||= new Map()
    if (now < (this.chatMutedUntil.get(sender) || 0)) return
    const answeredUs = this.lastRepliedSender === sender && now - (this.lastChatReply || 0) < 12000
    const streak = answeredUs ? (this.chatStreak.get(sender) || 0) + 1 : 0
    this.chatStreak.set(sender, streak)
    if (streak >= 3) {
      this.chatMutedUntil.set(sender, now + 5 * 60000)
      this.chatStreak.set(sender, 0)
      console.log(`🔇 ${sender} と返事し合いが続いたので、5分は返事しない`)
      return
    }
    // 返事は全体で6秒に1回、同じ人には15秒に1回まで(人の多いサーバーで、チャットをあふれさせない・ほかの bot と返事し合い続けない)
    if (now - (this.lastChatReply || 0) < 6000) return
    this.repliedTo ||= new Map()
    if (now - (this.repliedTo.get(sender) || 0) < 15000) return

    // 相手の言葉(何語か)で返す。見分けられない短い言葉は、その人が前に使った言葉か日本語で
    const lang = detectLang(message) || this.playerLang?.get(sender) || 'ja'
    ;(this.playerLang ||= new Map()).set(sender, lang)
    const intent = detectIntent(message)
    // 家以外のサーバーでは、名前を呼ばれたときだけ返事をする
    if (this.quiet() && intent !== 'bot' && !this.mentionsMe(message)) return
    // 名前を呼ばれただけ(ほかに用がない)なら「何?」「どうしたの?」のように返す
    const calledOnly = this.mentionsMe(message) && ['other', 'question'].includes(intent)
    // 「何してる?」には本当の今の作業を言う(前は止まっていても生存の仕事「木を切る」などを言っていた)
    const vars = { name: sender, me: USERNAME, task: this.todo?.current?.label || (this.behaviorMode() === 'stay' ? '止まって待つ' : this.survival?.task) || '止まって待つ' }
    let reply = null
    if (intent === 'help') {
      // 助けに行く(動く)のは持ち主に頼まれたときだけ
      // (行くのは !come で頼まれたときだけ。行動は止まったままがふつう)
      reply = phrase(lang, isOwner(sender) ? 'help' : 'owner', vars)
    } else if (calledOnly) {
      reply = phrase(lang, 'called', vars)
    } else if (['greet', 'bye', 'thanks'].includes(intent) || process.env.CHAT_REPLY !== 'some') {
      // ほかの bot の決まった文句("[Bot02] …")や、記号だけの発言には返さない
      if (!/^\[/.test(message) && /[\p{L}\p{N}]/u.test(message)) reply = phrase(lang, intent, vars)
    }

    if (reply) {
      this.replyAllowedUntil = now + 5000 // (家以外のサーバーでも、この返事は言ってよい)
      this.lastChatReply = now
      this.lastRepliedSender = sender
      this.repliedTo.set(sender, now)
      setTimeout(() => this.say(reply), random(800, 2000))
    }
  }

  wakeUp() {
    console.log('🌅 起きる')
    this.sleeping = null
    this.client.queue('player_action', {
      runtime_entity_id: BigInt(this.runtimeId),
      action: 'stop_sleeping',
      position: { x: 0, y: 0, z: 0 },
      result_position: { x: 0, y: 0, z: 0 },
      face: 0
    })
  }

  // この位置に立つと、4段以上落ちるか溶岩に落ちるか
  isOverDrop(pos) {
    const y = Math.floor(pos.y - 0.01)
    let safe = false

    for (const [ox, oz] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) {
      const x = Math.floor(pos.x + ox)
      const z = Math.floor(pos.z + oz)

      for (let d = 0; d <= 4; d++) {
        const block = this.world.getBlock(x, y - d, z)
        if (block === null) return false // 未読み込みは判断しない
        if (/lava/.test(block.name)) break
        if (/water/.test(block.name) || block.boxes.length > 0) {
          safe = true
          break
        }
      }
      if (safe) return false
    }

    return true
  }

  // ==========================================================
  // TICK
  // ==========================================================

  tick() {
    if (!this.spawned || this.runtimeId === null) return

    // 処理が重くて遅れていないか(2秒以上あくと、サーバーに切断されることがある)
    const tickAt = Date.now()
    if (this.lastTickAt && tickAt - this.lastTickAt > 2000) console.log(`⚠️ 処理が遅れた(${((tickAt - this.lastTickAt) / 1000).toFixed(1)}秒)`)
    this.lastTickAt = tickAt

    this.ticks++
    this.timeOfDay = (this.timeOfDay + 1) % 24000
    try { this.team.tick() } catch (err) { console.log('⚠️ チーム:', err.message) }
    // 届かなかったサブチャンクをもう一度もらう(2秒ごと)
    if (this.ticks % 40 === 0) for (const request of this.world.takeRetries()) this.client.queue('subchunk_request', request)

    try {
      this.controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }

      // 寝ている間は動かない。朝になったら起きる
      if (this.sleeping) {
        const day = this.timeOfDay < 12542 || this.timeOfDay > 23459
        if (day || this.dead || Date.now() - this.sleeping.since > 10 * 60000) {
          this.wakeUp()
        } else {
          this.sendInput()
          return
        }
      }

      // アプリの「視点・操作」画面で手で動かしている最中は、自分で考えずに入力どおりに動く
      const manual = this.dead ? null : app.manualControl()
      if (manual) {
        this.applyManual(manual)
      } else if (!this.dead && Date.now() > this.respawnLockUntil && !this.settling() && !this.waitingForGround()) {
        this.think()
      }

      // 死亡画面の合図を体力の更新より先に受け取ると見逃すので、
      // しばらく生き返らなければ自分でリスポーンを押す
      if (this.dead && Date.now() - this.deadSince > 4000 && Date.now() - (this.lastRespawnPress || 0) > 4000) {
        console.log('🔄 リスポーンボタンを押す(再試行)')
        this.lastRespawnPress = Date.now()
        this.respawnRequested = true
        this.pressRespawn(this.eyePos())
      }
      // 40秒押しても生き返らなければ、入り直す
      if (this.dead && Date.now() - this.deadSince > 40000) {
        this.deadSince = Date.now()
        this.reconnectDelay = 3000
        this.reconnect('生き返らない')
        return
      }

      if (!manual) this.turnHead()

      // 足元のチャンクが届くまでは動かない(落下防止)
      // (入って60秒たっても届かない: サーバーの待機場所・順番待ちに置かれているかもしれない。黙って止まらずに知らせる)
      if (!this.world.isLoaded(this.pos.x, this.pos.z) && this.spawnedAt && Date.now() - this.spawnedAt > 60000 && Date.now() - (this.noChunkWarnedAt || 0) > 60000) {
        this.noChunkWarnedAt = Date.now()
        console.log(`⏳ 入って${Math.round((Date.now() - this.spawnedAt) / 1000)}秒たっても、足もとの地形が届かない(ディメンション ${this.dimension}、${['x', 'y', 'z'].map(k => Math.floor(this.pos[k])).join(', ')})。サーバーの待機場所・順番待ちかもしれない`)
      }
      // (地面が届くまでは、考えて動く(think)のは止めるが、落ちるなどの体の動きは本物のクライアントと同じにする。
      if (!manual) {
        this.steerAroundCorners()
        this.sprintJump()
        // 地面の上でジャンプを押しっぱなしにしない(着地したら1 tick 離す。人と同じく押し直す)
        // (Geyser のサーバーで、穴の中で押しっぱなしにしていると、ジャンプを認められずに毎 tick 下へ戻されていた)
        const c = this.controls
        if (c.jump && this.jumpHeld && this.body.onGround && !this.body.inWater && !this.flying) c.jump = false
        this.jumpHeld = c.jump
      }
      if (this.settling() || this.handledTeleport) {
        // 止まっている(上の settle)。動かず、そのままの位置を送る。
        // テレポートを受け取った印を送る tick も動かない(本物のクライアントと同じく、テレポート先の位置をそのまま送る。
        //  動いた位置を送ると、サーバーは受け取っていないとみなして毎 tick テレポートを送り直してきた)
        this.controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
        this.body.vel = { x: 0, y: 0, z: 0 }
      } else if (this.world.isLoaded(this.pos.x, this.pos.z)) {
        // ブロックに埋まっていたら上に出る(テレポート直後だけ。それ以外はサーバーが直してくれる)
        if (this.ticks - this.lastTeleport < 40 && physics.unstuck(this.world, this.body)) {
          console.log(`⛏️ ブロックに埋まっていたので脱出: y=${this.pos.y.toFixed(1)}(${this.world.getBlock(this.pos.x, this.pos.y - 0.99, this.pos.z)?.name ?? '?'} の上へ)`)
        }

        const before = { ...this.body.pos }
        const grounded = this.body.onGround || this.body.vel.y > -0.1
        if (this.body.gliding) {
          physics.glide(this.world, this.body, this.yaw, this.pitch, this.rocketTicks > 0)
          if (this.rocketTicks > 0) this.rocketTicks--
          // 着地・水に入ったら滑空をやめる
          // (飛び始めて少しの間は、まだ地面に近いので着地とみなさない)
          if ((this.body.onGround && this.ticks - this.glideStart > 10) || this.body.inWater) {
            this.body.gliding = false
            this.stopGlide = true
            this.inventory.holdArmorUntil = 0 // チェストプレートに戻してよい
            console.log('🪂 着地した')
          }
        } else if (this.flying) {
          // 飛んで行く用がなくなったら(0.5秒)、しゃがんで下りる(着地で飛ぶのをやめる)。アプリから手で飛ばしているときはそのまま
          if (!this.manualFly && this.ticks - (this.flyTick ?? -100) > 10) this.controls.sneak = true
          this.flyStep()
        } else {
          physics.step(this.world, this.body, this.controls, this.yaw)
        }

        // ワールドの底よりずっと下まで落ちた(足場のデータが届いていない・読めない): それ以上は落ちない
        if (this.body.pos.y < -128 && this.body.vel.y < 0) {
          this.body.pos.y = before.y
          this.body.vel.y = 0
          if (Date.now() - (this.voidWarnedAt || 0) > 60000) {
            this.voidWarnedAt = Date.now()
            console.log(`⚠️ 足場がなく、ワールドの底より下まで落ちたので止まる(y=${before.y.toFixed(1)})`)
          }
        }

        // 崖っぷちガード: 4段以上落ちる所・溶岩の上には踏み出さない
        if (grounded && !this.body.inWater && this.isOverDrop(this.body.pos) && !this.isOverDrop(before)) {
          this.body.pos.x = before.x
          this.body.pos.z = before.z
          this.body.vel.x = 0
          this.body.vel.z = 0
          this.path = null
        }
      }

      // アプリの機能の 1 tick ごとの仕事(🎵 演奏: その時刻の音ブロックを叩く)
      if (!this.dead) app.gameTick()
      this.sendInput()

      if (process.env.DEBUG && this.ticks % 100 === 0) {
        const p = this.pos
        if (this.ticks % 200 === 0) {
          const items = this.inventory.slots.map(i => i.network_id ? `${this.inventory.name(i)}x${i.count}#${i.stack_id}` : null).filter(Boolean)
          console.log('[debug] inv: ' + items.join(' '))
        }
        const at = dy => this.world.getBlock(p.x, p.y + dy, p.z)?.name ?? '?'
        console.log(`[debug] blocks feet=${at(0.01)} head=${at(1.5)} below=${at(-0.5)} t=${this.timeOfDay} ground=${this.body.onGround} water=${this.body.inWater}`)
        // 地面に立っているのに真下が空気: 体の幅の中で、実際に乗っているブロック(足の 0.05 下の当たり判定)を出す
        if (this.body.onGround && !this.world.isSolid(p.x, p.y - 0.5, p.z)) {
          const r = 0.3
          const under = []
          for (const [x0, y0, z0, x1, y1, z1] of this.world.collisionBoxes(p.x - r, p.y - 0.05, p.z - r, p.x + r, p.y, p.z + r)) {
            if (x1 <= p.x - r || x0 >= p.x + r || z1 <= p.z - r || z0 >= p.z + r || y1 < p.y - 0.05 || y0 > p.y) continue
            const bx = Math.floor(x0 + 1e-6); const by = Math.floor(y0 + 1e-6); const bz = Math.floor(z0 + 1e-6)
            under.push(`${this.world.getBlock(bx, by, bz)?.name ?? '?'}@${bx},${by},${bz} 上端${y1.toFixed(2)}`)
          }
          console.log(`[debug] 真下は空気なのに乗っている: ${[...new Set(under)].join(' ') || '(なし)'}`)
        }
        console.log(`[debug] subchunk ${JSON.stringify(this.world.results)} retry=${this.world.retries.size}`)
        const near = [...this.entities.values()].filter(e => e.type === 'player' && distance3(e.pos, p) < 32).map(e => `${e.name}(${distance3(e.pos, p).toFixed(0)})`)
        if (near.length) console.log(`[debug] 近くの人: ${near.join(' ')}`)
        console.log(`[debug] pos=${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} loaded=${this.world.isLoaded(p.x, p.z)} dead=${this.dead} hp=${this.health.toFixed(1)} mode=${this.mode}${this.mode === 'flee' && this.fleeingCreeper ? '(creeper)' : ''}${this.mode === 'survival' ? '(' + this.survival.status() + ')' : ''} entities=${this.entities.size} target=${this.target?.name ?? '-'}${this.target ? ' @' + ['x', 'y', 'z'].map(a => this.target.pos[a].toFixed(1)).join(',') : ''}`)
      }

      if (this.ticks % 200 === 0) {
        this.world.unloadFarChunks(this.pos.x, this.pos.z, VIEW_DISTANCE + 3)
      }
    } catch (err) {
      console.log('⚠️ AI ERROR:', err.stack)
    }
  }

  // ==========================================================
  // 判断
  // ==========================================================

  think() {
    this.chatter.tick()
    this.revengeTick()
    // 死んだときに原因が分かるよう、直前10秒の様子を覚えておく(1秒ごと)
    if (this.ticks % 20 === 0) {
      this.history = (this.history || []).slice(-9)
      this.history.push(`${this.mode}${this.mode === 'survival' ? '(' + this.survival.status() + ')' : ''} y=${this.pos.y.toFixed(1)} 落下=${(this.body.fallDistance || 0).toFixed(1)} hp=${this.health.toFixed(0)}`)
    }
    if (this.openedDoors.length > 0) this.closeDoorsBehind()

    // ---- 高い所から落ちている: 水バケツで着地する(何より先) ----
    if (this.clutch.step()) { this.mode = 'clutch'; return }

    // ---- 溺れない(何より先): 頭が水の中なら上へ泳ぐ。上がふさがっていたら壊す ----
    if (this.escapeWater()) return

    // ---- やること(!go !come !pvp)を1つずつ進める。何もなければ、止まったまま(動き方が「自由」なら自分で考える) ----
    this.todo.tick()

    // ---- 動き方「守る」(!mode protect): ふだんは動かず、近づいてきた敵だけ殴る ----
    if (app.protecting()) { this.protectStep(); return }
    this.protectAnchor = null

    // ---- ロビー: 名札が LOBBY_JOIN に合うもの(「pvp … クリック参加」など)へ行って右クリックする ----
    if (this.lobbyJoinStep?.()) return

    // ---- キット選択: 着いたら近くの「kit 選択」のキャラクターを右クリックして、キットを選ぶ(KIT_NPC) ----
    if (this.kitSelectStep?.()) return

    // ---- FFA(FFA=1): キットを選んだら、スポーンから下の FFA の場所へ飛び降りる ----
    if (this.ffaStep?.()) return

    // ---- ベッドウォーズ(Duel のキットがベッドウォーズ): 相手のベッドへ橋をかけて壊しに行く ----
    if (this.bedwarsStep?.()) return

    // ---- 動けなくなった: 60秒ほとんど動いていなければ、降りられる段差を探して抜け出す ----
    if (this.stuckWatchStep()) return

    if (this.wtapTicks > 0) this.wtapTicks--
    if (this.retreatTicks > 0) this.retreatTicks--

    // 戦っている間は、左手のトーテムを最優先で入れ直す(CPvP 中は毎 tick、それ以外は 0.15秒ごと。食べている途中でも)。
    // (クリスタル PvP でトーテムが壊れたあと、入れ直さずに死んでいた)
    const cpvpActive = !!this.cpvp?.isActive()
    if ((this.target?.type === 'player' || cpvpActive) && this.ticks % (cpvpActive ? 1 : 3) === 0) {
      const inv = this.inventory
      if (inv.name(inv.offhand) !== 'totem_of_undying' && inv.find('totem_of_undying') >= 0) {
        if (!inv.equipTotem({ urgent: cpvpActive }) && process.env.DEBUG && this.ticks % 40 === 0) {
          console.log(`[debug] トーテムを入れ直せない: 忙しい=${inv.isBusy()}(locked=${inv.locked} busy=${Math.max(0, inv.busyUntil - Date.now())}ms cooldown=${Math.max(0, (inv.cooldownUntil || 0) - Date.now())}ms) 回数=${(inv.totemTries || []).length}`)
        }
      }
    }
    if (cpvpActive && !this.eating && !this.survival.busy()) this.cpvp.prepareHotbar()

    // 装備の見直し(戦闘の邪魔にならない間隔で。掘っている間は道具のまま)
    // (ウィンドチャージ・スプラッシュポーションを投げる準備中は、武器に持ち替えない。投げる前にメイスへ戻していて、ほとんど投げられていなかった)
    if (this.ticks % 20 === 0 && !this.eating && !this.windCharging && !this.splashing && !this.survival.busy()) {
      // サバイバル中は道具を持ち替えることが多いので、武器は戦うときだけ
      const heldName = this.inventory.name(this.inventory.held())
      const holdingCpvp = cpvpActive && (heldName === 'end_crystal' || heldName === 'obsidian')
      if (!this.inventory.resync() && !this.inventory.equipTotem({ urgent: cpvpActive }) && !this.inventory.equipBestArmor() && !holdingCpvp && (this.target || !this.survival.enabled)) {
        this.inventory.holdBestWeapon()
      }
    }

    if (!this.enabled) {
      this.mode = 'stopped'
      this.lookAround()
      return
    }

    // 狙う相手を選び直す(0.25秒ごと)
    if (this.ticks - this.lastTargetSearch >= 5) {
      this.lastTargetSearch = this.ticks
      this.target = this.chooseTarget()
    }

    // 危ない相手(敵Mob・プレイヤー)だけ。動物は逃げる相手ではない(食べ物にする)
    const threat = this.target && this.category(this.target) !== 'animal' && distance3(this.target.pos, this.pos) < 8 ? this.target : null

    // ---- 修繕付きの装備がすり減ったら、経験値ボトルを足元に投げて直す(戦闘中でない時) ----
    if (!threat && this.inventory.count('experience_bottle') > 0 && !this.inventory.isBusy() &&
        this.ticks - (this.lastXpTick || -1000) > 8 && this.ticks % 10 === 0 && this.inventory.needsMending()) {
      const slot = this.inventory.find('experience_bottle')
      if (this.inventory.hold(slot)) {
        this.wantPitch = 90 // 真下
        if (this.sentPitch > 80) {
          this.inventory.useHeldItem(this.eyePos())
          this.lastXpTick = this.ticks
          if (process.env.DEBUG) console.log('[debug] 経験値ボトルを投げた(修繕)')
        }
      }
      this.mode = 'mending'
      return
    }

    // ---- 瀕死の避難(食べるより先。ただし穴に入って上をふさいだあとは、ゆっくり食べてよい) ----
    // (ゾンビなどがすぐそば(4ブロック)にいるときは、掘っている間に殴られる。
    //  走って逃げても追ってくるうえ、開けた所でスケルトンに射たれるので、その1体を倒してから掘る)
    // ---- 火のついたTNT(と、TNTトロッコ)から離れる: 4秒で爆発するので、何より先に走る ----
    const tnt = this.nearestEntity(e => e.name === 'tnt' || e.name === 'tnt_minecart', 10)
    if (tnt) {
      if (!this.tntLogged || Date.now() - this.tntLogged > 5000) console.log('💣 TNTから離れる')
      this.tntLogged = Date.now()
      if (this.eating) this.eating = null
      this.mode = 'flee'
      this.target = null
      this.flee(tnt, { fightBack: false })
      return
    }

    // ---- 囲まれた・手に負えない敵がいる: 戦わずに走って離れ、離れたら地面にもぐる ----
    // (すぐそばに敵がいるうちに掘ると、掘っている間に殴られる。7ブロック離れるまで走る)
    const crowd = this.survival.enabled && !this.survival.isSheltered() && this.survival.crowded?.()
    if (crowd) {
      // (遠くから撃たれているときは、撃ってくる相手から24ブロック離れるまで走る)
      const close = crowd.ranged
        ? this.nearestEntity(e => this.category(e) === 'hostile' && /skeleton|stray|bogged|pillager|witch/.test(e.name), 24)
        : this.nearestEntity(e => this.category(e) === 'hostile', this.crowdRunning ? 7 : 4)
      this.crowdRunning = !!close
      if (close) {
        if (!this.crowdLogged || Date.now() - this.crowdLogged > 30000) console.log(`🏃 ${crowd.label}: 戦わずに走って離れる`)
        this.crowdLogged = Date.now()
        if (this.eating) this.eating = null
        this.mode = 'flee'
        this.target = null
        this.flee({ pos: crowd.center, vel: { x: 0, y: 0, z: 0 }, height: 1.8, name: 'crowd' }, { fightBack: false })
        return
      }
    } else this.crowdRunning = false

    // (遠くから撃つ敵(スケルトンなど)でも、3ブロックより近ければ殴って倒す。目の前で穴を掘ろうとして撃たれ続けていた)
    const threatDistance = threat ? distance3(threat.pos, this.pos) : Infinity
    const melee = threat && (!RANGED_MOBS.has(threat.name) ? threatDistance < 4 : threatDistance < 3) && !crowd
    const emergency = this.survival.enabled && !!this.survival.emergencyStep?.()
    if (emergency && !melee && !this.survival.isSheltered()) {
      if (this.eating) this.eating = null // 食べている途中でもやめて、先に隠れる
      if (this.survival.emergencyTick()) {
        this.mode = 'survival'
        this.target = null
        return
      }
    }

    // ---- ポーション(Duel のキットなど): 体力が減ったら回復のスプラッシュを真下に投げる・離れている間に飲む ----
    if (this.potionStep(threat)) return

    // ---- 食べる ----
    if (this.eating) {
      this.mode = 'eating'
      this.continueEating(threat)
      return
    }

    if (this.shouldEat(threat)) {
      this.startEating()
      if (this.eating) {
        this.mode = 'eating'
        this.continueEating(threat)
        return
      }
    }

    // ---- 瀕死の避難(戦うより先): 穴の中で食べ終わったあとも、出ずにこもり続ける ----
    if (emergency && !melee && this.survival.emergencyTick()) {
      this.mode = 'survival'
      this.target = null
      return
    }

    // ---- 見えない相手(遠くのスケルトンの矢など)に続けて削られている: 走って離れる ----
    if (this.unseenDangerStep(threat)) return

    // ---- 逃げる ----
    // サバイバル中は命を優先して、食べ物があっても早めに逃げる
    const fleeHealth = this.survival.enabled ? SURVIVAL_FLEE_HEALTH : FLEE_HEALTH
    // (緊急(夜・防具なし)で敵がすぐそばのときは戦うが、体力5以下なら逃げる。武器なしでスケルトンと殴り合い、体力1まで殴り続けて死んでいた)
    if (threat && this.health <= fleeHealth && (this.survival.enabled || !this.inventory.hasFood()) && (!(emergency && melee) || this.health <= 5)) {
      this.mode = 'flee'
      this.flee(threat)
      return
    }

    // ---- サバイバル中: 近くのクリーパーから離れる ----
    // (一度逃げ始めたら、十分離れるまで逃げ続ける)
    // (殴りに行くと、近くで爆発されて強い装備でもやられるので、装備に関係なく近づかない)
    // (クリエイティブは狙われないので逃げない)
    if (this.survival.enabled && !this.isCreative()) {
      const fleeing = this.mode === 'flee' && this.fleeingCreeper
      // 壁や地面の向こう(洞窟の中など)のクリーパーは近づいて来られないので無視する
      // 気にするクリーパー: 見えていて、壁に埋まっていなくて、動いている(か、すぐ近く)
      const dangerous = e => {
        if (e.name !== 'creeper') return false
        const d = distance3(e.pos, this.pos)
        if (this.world.isSolid(e.pos.x, e.pos.y + 0.8, e.pos.z)) return false // 壁に埋まっている
        if (d >= 2 && !this.canSee(e)) return false // 壁の向こう
        if (d < 3) return true
        return Date.now() - (e.lastMoved || e.firstSeen) < 3000 // しばらく動いていなければ気にしない
      }

      // 弓があれば、離れた所から射って倒す
      const far = this.nearestEntity(e => dangerous(e) && distance3(e.pos, this.pos) > 4, 16)
      if (far && this.shootBow(far)) {
        this.mode = 'bow'
        return
      }

      const creeper = this.nearestEntity(dangerous, fleeing ? 10 : 5)
      this.fleeingCreeper = !!creeper
      if (creeper) {
        // ブロックを持っていれば、クリーパーとの間に壁を置く(見えなくなれば、ほかの敵と戦い続けられる)
        // 壁は1列なので回り込まれることがある。同じクリーパーに2回置いても(3秒たっても)まだ危なければ、
        // しばらく壁をやめて走って逃げる(立ち止まって壁を置き続け、そのまま爆発されていた)
        const w = this.wallTries
        if (!w || w.id !== creeper.id) this.wallTries = { id: creeper.id, count: 0, since: Date.now() }
        else if (w.count >= 2 || Date.now() - w.since > 3000) {
          this.noWallUntil = Date.now() + 5000
          this.wallTries = null
        }
        const walled = Date.now() >= (this.noWallUntil || 0) && this.wallOff(creeper)
        if (walled === 'placed' && this.wallTries) this.wallTries.count++
        if (walled) {
          this.mode = 'wall'
          return
        }
        this.mode = 'flee'
        this.flee(creeper, { fightBack: false })
        return
      }
    }

    // ---- 出てきたばかりのウィザー(もうすぐ大爆発する)から離れる ----
    const youngWither = this.nearestEntity(e => e.name === 'wither' && Date.now() - e.firstSeen < 12000, 10)
    if (youngWither) {
      this.mode = 'flee'
      this.flee(youngWither, { fightBack: false })
      return
    }

    // ---- 狙わない相手(無視リストのプレイヤー)に殴られたら逃げる ----
    const bully = this.lastAttacker && Date.now() - this.lastAttacker.time < 6000 && this.entities.get(this.lastAttacker.id)
    if (bully && bully.type === 'player' && this.ignore.has(bully.name) && distance3(bully.pos, this.pos) < 10 && this.revenge?.name !== bully.name) {
      this.mode = 'flee'
      this.flee(bully, { fightBack: false })
      return
    }

    // ---- 水の中のドラウンド: 近づけない所からトライデントを投げてくるので、届かない所まで離れる ----
    // (一度離れ始めたら10秒は離れ続ける。水から出たり入ったりするたびに戦う・逃げるを切り替えない)
    const thrower = this.nearestEntity(e => this.isTridentThrower(e), 28)
    // すぐそばにほかの敵(陸のゾンビなど)がいるときは、離れずにそっちと戦う
    // (そのゾンビに殴られるたびに「ドラウンドから離れる」に戻って、殴られ続けていた)
    const meleeNear = thrower && this.nearestEntity(e => e.type === 'mob' && HOSTILE_MOBS.has(e.name) && !this.isTridentThrower(e), 4)
    if (thrower && !meleeNear) {
      const d = distance3(thrower.pos, this.pos)
      const hurt = Date.now() - (this.lastHurt || 0) < 8000
      if (d > 3 && (hurt || (d < 20 && this.canSee(thrower)))) this.avoidThrowerUntil = Date.now() + 10000
      if (d > 3 && Date.now() < (this.avoidThrowerUntil || 0)) {
        if (this.mode !== 'flee') console.log(`🔱 水の中のドラウンド${thrower.held === 'trident' ? '(トライデント)' : ''}から離れる`)
        this.mode = 'flee'
        this.target = null
        this.flee(thrower, { fightBack: false })
        return
      }
    }

    // ---- !pvp: 死なないのが先。体力が 10 以下になったら走って離れる(離れている間に、上の「食べる」・ポーションで戻す)。
    //      16 まで戻ったらまた戦う。トーテムを左手に持っているときは 6(CPvP は 4)まで粘る ----
    if (this.pvp && this.target && this.pvpMatch(this.target)) {
      const totem = this.inventory.name(this.inventory.offhand) === 'totem_of_undying'
      const low = this.cpvp?.isActive() ? (totem ? 4 : 8) : (totem ? 6 : 10)
      if (this.health <= low && !this.pvpRunning) { this.pvpRunning = true; console.log(`🏃 体力 ${this.health.toFixed(0)}: いったん離れて回復する`) }
      if (this.health >= 16 && this.pvpRunning) { this.pvpRunning = false; console.log('⚔️ 回復した。また戦う') }
      // (逃げても離れられない(穴の中・追いつかれた)ときは、殴り返す。背中を向けたまま殴られ続けて死んでいた)
      const gap = distance3(this.target.pos, this.pos)
      if (!this.pvpRunning || gap > 3) this.pvpCornerSince = 0
      else this.pvpCornerSince ||= Date.now()
      const cornered = this.pvpCornerSince && Date.now() - this.pvpCornerSince > 1500
      if (this.pvpRunning && !this.eating && gap < 12 && !cornered) {
        this.mode = 'flee'
        this.moveToward(yawTo(this.target.pos, this.pos), { sprint: this.hunger > 6 })
        return
      }
    } else this.pvpRunning = false

    // ---- 戦う ----
    if (this.target) {
      this.mode = 'combat'
      // 掘っていた道具のまま殴らない(1秒ごとの装備の見直しを待たずに、すぐ武器に持ちかえる)
      // (ウィンドチャージ・スプラッシュポーション・CPvP のクリスタル/黒曜石操作中は持ちかえない)
      const heldName = this.inventory.name(this.inventory.held())
      const usingCpvpItem = (this.cpvp?.isActive() || this.inventory.count('end_crystal') > 0) && (heldName === 'end_crystal' || heldName === 'obsidian')
      if (!this.eating && !this.windCharging && !this.splashing && !usingCpvpItem && !this.inventory.locked && this.ticks % 4 === 0) this.inventory.holdBestWeapon()
      this.fight(this.target)
      return
    }

    // ---- 頼まれた移動(!飛んで): 遠ければエリトラで飛ぶ ----
    if (this.travel) {
      const t = this.travel
      if (Date.now() > t.until || (horizontalDistance(t, this.pos) < 4 && !this.body.gliding)) {
        if (Date.now() <= t.until) this.say('着きました')
        this.travel = null
      } else {
        this.mode = 'travel'
        const ground = this.pathfinder.groundOf({ x: t.x, y: this.pos.y + 4, z: t.z })
        if (!this.navigate({ x: t.x, y: ground.y, z: t.z }, { sprint: true, range: 3 })) this.moveToward(yawTo(this.pos, t), { sprint: true })
        return
      }
    }

    // ---- 待機(放置): その場から動かない ----
    if (this.stay) {
      this.mode = 'stay'
      if (horizontalDistance(this.stay, this.pos) > 1.5) this.navigate(this.stay, { sprint: false, range: 0.8 })
      else this.lookAround()
      return
    }

    // ---- 見張り: 敵がいなければ、見張る範囲を見回る ----
    if (this.guard) {
      this.mode = 'guard'
      if (!this.patrol || horizontalDistance(this.patrol, this.pos) < 2 || this.ticks > this.patrol.until) {
        const angle = Math.random() * Math.PI * 2
        const r = Math.random() * this.guard.radius * 0.8
        const goal = { x: this.guard.x + Math.cos(angle) * r, y: this.guard.y, z: this.guard.z + Math.sin(angle) * r }
        const ground = this.pathfinder.groundOf({ x: goal.x, y: this.guard.y + 4, z: goal.z })
        this.patrol = { x: goal.x, y: ground.y, z: goal.z, until: this.ticks + 300 }
      }
      if (!this.navigate(this.patrol, { sprint: false, range: 1.5 })) this.patrol = null
      return
    }

    // ---- 頼まれごと(!来て !渡して !家) ----
    if (this.chatTasks()) return

    // ---- ついていく ----
    const leader = this.followName && this.findPlayer(this.followName)
    if (leader) {
      this.mode = 'follow'
      // (真上にいても離れている。歩いて行けなければ goFar が階段を掘って出る。前は穴の底から上の持ち主を見上げるだけだった)
      if (horizontalDistance(leader.pos, this.pos) > 3 || Math.abs(leader.pos.y - this.pos.y) > 2.5) {
        this.goFar(leader.pos, { sprint: horizontalDistance(leader.pos, this.pos) > 8, range: 2 })
      } else {
        this.lookAt(leader, 0.9)
        if (this.flying && leader.pos.y >= this.pos.y - 0.3) this.flyTick = this.ticks // 持ち主が飛んでいる間は、そばで浮いている(下りたら、こちらも下りる)
      }
      return
    }

    // ---- アイテムを拾う ----
    const item = this.nearestItem()
    if (item) {
      this.mode = 'collect'

      // 同じアイテムを合計8秒追いかけても拾えなければ諦める(ぐるぐる回らない)
      // (2つのアイテムを交互に追うとタイマーが戻るので、アイテムごとに時間を足していく)
      if (!this.chaseTicks) this.chaseTicks = new Map()
      if (!this.chaseTicks.has(item.id) && process.env.DEBUG) {
        console.log(`[debug] 拾いに行く: ${item.name} id=${item.id} @${['x', 'y', 'z'].map(k => item.pos[k].toFixed(1)).join(',')} 距離=${distance3(item.pos, this.pos).toFixed(1)}`)
      }
      const chased = (this.chaseTicks.get(item.id) || 0) + 1
      this.chaseTicks.set(item.id, chased)
      if (chased > 160) {
        this.unreachable.set(item.id, Date.now() + 60000)
        this.chaseTicks.delete(item.id)
        return
      }
      if (this.chaseTicks.size > 200) this.chaseTicks.clear()

      // すぐそばなら止まって待つ(拾える距離まで来ている)
      // (足より0.4以上低い所(1段下のくぼみなど)にある物は、待っていても拾えないので、降りて行く)
      if (horizontalDistance(item.pos, this.pos) < 0.7 && item.pos.y > this.pos.y - 0.4 && item.pos.y < this.pos.y + 1.5) {
        this.lookAround()
        return
      }

      if (!this.navigate(item.pos, { sprint: false, range: 0.5 })) {
        this.unreachable.set(item.id, Date.now() + 30000)
      }
      return
    }

    // ---- 仲間が物を届けに来ている: 止まって待つ(歩き回ると追いつけない・渡せない) ----
    // (夜は待たずに隠れる)
    const giver = this.team.giverComing()
    if (giver && !this.survival.isNight?.()) {
      this.mode = 'receive'
      const mate = this.findPlayer(giver)
      if (mate) this.lookAt(mate, 0.5)
      return
    }

    // ---- 目的地へ(!goto x z / GOTO="x,z")。死んでも、生き返ったらまた向かう ----
    if (this.gotoStep()) return

    // ---- 決めたブロックを掘る(!mine ブロック 数 / 無限) ----
    if (this.mineStep()) return

    // ---- 「やること」(!go !come !pvp)の途中: 自分の仕事(木集め・採掘など)は始めない ----
    // (目的地を決め直す一瞬のすきに「木を集める」が入り、24ブロック先の木へ橋を架けに行っていた。2026-11-03)
    if (this.todo.busy()) {
      this.mode = 'todo'
      // (!get は、その物を手に入れる仕事だけを進める)
      if (this.todo.current?.request) { this.mode = 'survival'; this.survival.requestTick() }
      return
    }
    // ---- 止まったまま・幽霊: 自分の仕事は始めない(入力は止めてあるが、掘る・置くは送れてしまう。人の物を掘らないように) ----
    if (this.behaviorMode() !== 'auto') {
      this.mode = 'stay'
      return
    }

    // ---- サバイバル(道具作り・採掘・狩り) ----
    if (this.survival.tick()) {
      this.mode = 'survival'
      return
    }

    // ---- FFA の会場: 相手がいなければ、走って(ダッシュジャンプで)相手を探しに行く ----
    // (前は会場の中で何もせず立ち止まっていた)
    if (this.ffaFighting?.() && this.ffaRoam?.()) {
      this.mode = 'ffa-roam'
      return
    }

    // ---- うろうろ ----
    // 家以外のサーバーでは、用がなければ歩き回らずにその場で見回すだけ(WANDER=1 で歩く)。
    if (process.env.AFK !== '1' && process.env.WANDER !== '1' && (!this.isHomeServer() || process.env.WANDER === '0')) {
      this.mode = 'idle'
      this.lookAround()
      return
    }
    this.mode = 'wander'
    this.wander()
  }

  // チャットで頼まれた移動・受け渡し。何かしたら true
  chatTasks() {
    const now = Date.now()

    // 渡した直後は少し離れる(そばにいると、投げた物を自分で拾い直してしまう)
    if (this.giveBackoff && now < this.giveBackoff.until) {
      const { from } = this.giveBackoff
      const d = Math.max(0.1, horizontalDistance(from, this.pos))
      this.mode = 'give'
      this.navigate({ x: this.pos.x + (this.pos.x - from.x) / d * 4, y: this.pos.y, z: this.pos.z + (this.pos.z - from.z) / d * 4 }, { sprint: false, range: 1 })
      return true
    }

    if (this.giveTask) {
      const task = this.giveTask
      const player = this.findPlayer(task.name)
      if (now > task.until) {
        this.say(`${task.name} が見つからないので、渡すのをやめます`)
        this.giveTask = null
        return false
      }
      // 仲間に届けるときは、見えなくても仲間のファイルに書いてある場所へ向かう
      if (!player && task.board && now >= (task.after || 0)) {
        const pos = this.team.positionOf(task.name)
        if (!pos) return false
        this.mode = 'give'
        this.goFar(pos)
        return true
      }
      // まだ見えない(復活したばかりで遠いなど): 少し待つ。待つ間はほかのことをする
      if (!player || now < (task.after || 0)) return false

      this.mode = 'give'
      if (distance3(player.pos, this.pos) > 2.5) {
        this.goFar(player.pos, { range: 1.5 })
        return true
      }

      this.lookAt(player, 0.6)
      if (this.inventory.isBusy() || !this.isFacing(player)) return true

      // 向いている方向に投げる(items があれば順番に全部)
      this.giveTask = null
      this.farState = null
      if (task.team) this.team.handing()
      const inv = this.inventory
      const items = task.items || [{ match: task.match, count: task.count }]
      ;(async () => {
        const given = []
        for (const { match, count } of items) {
          let left = count
          while (left > 0) {
            const slot = inv.find(match)
            if (slot < 0) break
            const amount = Math.min(left, inv.slots[slot].count)
            given.push(`${inv.name(inv.slots[slot])} x${amount}`)
            await inv.dropSlot(slot, amount)
            left -= amount
          }
        }
        console.log(`🎁 ${task.name} に渡した: ${given.join(', ') || '(何も持っていなかった)'}`)
        if (task.team) this.team.handed()
        this.giveBackoff = { from: { ...player.pos }, until: Date.now() + 4000 }
        this.say(`${task.label} をどうぞ`)
      })()
      return true
    }

    if (this.comeTo) {
      const player = this.findPlayer(this.comeTo.name)
      if (!player || now > this.comeTo.until) {
        this.comeTo = null
        return false
      }
      this.mode = 'come'
      if (distance3(player.pos, this.pos) > 3) {
        this.goFar(player.pos, { sprint: true, range: 2 })
      } else {
        this.lookAt(player, 0.9)
        this.comeTo = null
        this.say('来ました')
      }
      return true
    }

    if (this.goHome && now < this.goHome && this.survival.home) {
      const home = this.survival.home
      this.mode = 'home'
      if (distance3(home, this.pos) > 3) {
        this.survival.skills.walkTo(home, 2.5)
      } else {
        this.goHome = 0
        this.say('家に着きました')
      }
      return true
    }

    return false
  }

  // ==========================================================
  // 狙う相手
  // ==========================================================

  category(entity) {
    if (entity.type === 'player') return 'player'
    // 統合版は名前に _v2 などが付くことがある(zombie_villager_v2 など)
    const name = (entity.name || '').replace(/_v\d+$/, '')
    if (HOSTILE_MOBS.has(name)) return 'hostile'
    if (ANIMALS.has(name)) return 'animal'
    return null
  }

  isTargetable(entity) {
    if (entity.deadAt && Date.now() - entity.deadAt < 3000) return false
    if (entity.id === this.runtimeId) return false

    const category = this.category(entity)

    // 「FGBot…」というアンチチートのおとりが、すぐそば(2ブロック上)を回っていて、それを追いかけてぐるぐる回っていた
    if (entity.type === 'player' && entity.uuid && this.listedUuids.size > 0 && !this.listedUuids.has(entity.uuid)) return false

    // BDS は同名の古い接続が残っていると "BDSBot(2)" のように名前を変えるので、
    // 自分の名前(番号つきも)は狙わない
    if (category === 'player' && (this.ignore.has(entity.name) || isSelfName(entity.name))) return false
    // アプリの設定(!cmd attack on など)で狙うかどうかが決まっていれば、それにしたがう
    const appWants = app.wantsTarget(entity, category, distance3(entity.pos, this.pos))
    if (appWants !== undefined) return appWants
    // 水の中のドラウンドは追いかけない(水の中ではこちらが遅く、トライデントを投げられる)
    if (this.isTridentThrower(entity) && !this.body.inWater && distance3(entity.pos, this.pos) > 3) return false

    // サバイバル中は、必要な相手だけ狙う
    if (this.survival.enabled) {
      const attackedMe = this.lastAttacker && this.lastAttacker.id === entity.id && Date.now() - this.lastAttacker.time < 15000
      if (category === 'player') return TARGET_PLAYERS && attackedMe
      // クリーパーは殴ると爆発に巻き込まれやすいので、狙わずに離れる
      if (entity.name === 'creeper') return false
      if (category === 'hostile') {
        // 夜に隠れている間(防具が弱いとき)は、殴ってきた相手とすぐそばの相手とだけ戦う(穴から出て行かない)
        if (this.survival.hiding?.()) return TARGET_HOSTILE_MOBS && (attackedMe || distance3(entity.pos, this.pos) < 3)
        if (attackedMe || distance3(entity.pos, this.pos) < 12) return TARGET_HOSTILE_MOBS
        // 仲間の近くの敵も倒しに行く
        const friend = this.nearestEntity(e => this.isFriend(e) && distance3(e.pos, entity.pos) < 8, 24)
        return TARGET_HOSTILE_MOBS && !!friend
      }
      // 動物は近くにいるものだけ(遠くまで追いかけると道具作りが進まない)
      if (category === 'animal') {
        const range = this.hunger <= 8 ? 24 : 14
        const wanted = this.survival.wantFood || (this.survival.wantWool && entity.name === 'sheep') || (this.survival.wantLeather && entity.name === 'cow') || this.survival.getter?.wants(entity.name)
        return TARGET_ANIMALS && (attackedMe || (wanted && distance3(entity.pos, this.pos) < range))
      }
      // 一覧にない Mob でも、殴ってきたら反撃する
      return entity.type === 'mob' && attackedMe
    }

    // FFA で、スポーンに戻ってキットをまだ選んでいない間は戦わない(殴り合いの途中でロビーの剣に持ち替えて、キットの画面が開かなかった)
    if (category === 'player' && this.kitNeeded?.()) return false

    // FFA の場所に下りている間は、持ち主以外のプレイヤーと戦う。FFA では、殴ってきた相手(持ち主以外)ともすぐ戦う
    if (category === 'player') {
      const attackedMe = this.lastAttacker && this.lastAttacker.id === entity.id && Date.now() - this.lastAttacker.time < 15000
      // (FFA の会場から、真上のスポーンにいる人を狙って、その真下でぐるぐる回っていた。上下6ブロック以内の相手だけ)
      const sameLevel = Math.abs(entity.pos.y - this.pos.y) < 6
      return TARGET_PLAYERS || ((this.ffaFighting?.() || (process.env.FFA === '1' && attackedMe)) && sameLevel && !isOwner(entity.name))
    }
    if (category === 'hostile') return TARGET_HOSTILE_MOBS
    if (category === 'animal') return TARGET_ANIMALS

    return false
  }

  // 仲間の中で自分が sender にいちばん近いか(同じ距離なら名前順)。sender が見えなければ false
  // 入った直後、足もとにまだ何もない(ログイン時の仮の位置にいて、本当の位置はあとからテレポートで届く。
  // アンチチートに蹴られていた)。時間で打ち切ると、順番待ちの間に動き出していた
  waitingForGround() {
    if (!this.spawnedAt || this.dimension === 2) return false // エンドは下が何もないのがふつう
    const x = this.pos.x
    const z = this.pos.z
    for (let y = Math.floor(this.pos.y) + 1; y > Math.floor(this.pos.y) - 128; y--) {
      const block = this.world.getBlock(x, y, z)
      if (block && (block.boxes.length > 0 || /water|lava/.test(block.name))) return false
    }
    if (!this.waitGroundLogged) {
      this.waitGroundLogged = Date.now()
      console.log('⏳ 足もとに地面がまだないので、本当の位置が届くまで待つ')
    } else if (Date.now() - this.waitGroundLogged > 120000) {
      this.waitGroundLogged = Date.now()
      console.log(`⏳ まだ待っている(${Math.round((Date.now() - this.spawnedAt) / 60000)}分。サーバーの順番待ちかもしれない)`)
    }
    return true
  }

  // 動けなくなったときの見張り。サバイバル中に60秒、2ブロックより動いていなければ、16方向のうち
  // いちばん低い段差で降りられる方へ5秒歩く(12ブロックまで、溶岩・水の上は除く。体力が14より少なければ3ブロックまで)。
  stuckWatchStep() {
    const now = Date.now()
    // 抜け出している最中(先に見る。mode が 'unstuck' になるので、下の条件で止まらないように)
    if (this.stuckEscape && now < this.stuckEscape.until && !this.dead) {
      this.mode = 'unstuck'
      this.wantYaw = this.stuckEscape.yaw
      this.moveToward(this.stuckEscape.yaw, { sprint: false })
      if (this.body.collidedHorizontally && this.body.onGround) this.controls.jump = true
      if (process.env.DEBUG && this.ticks % 20 === 0) {
        const c = this.controls
        console.log(`[debug] 抜け出し中 yaw=${this.yaw.toFixed(0)} want=${this.wantYaw.toFixed(0)} 操作=${Object.keys(c).filter(k => c[k]).join(',')} vel=${['x', 'y', 'z'].map(k => this.body.vel[k].toFixed(3)).join(',')} 壁=${this.body.collidedHorizontally} 地面=${this.body.onGround} 待ち=${this.waitingForGround()} 読込=${this.world.isLoaded(this.pos.x, this.pos.z)}`)
      }
      return true
    }
    if (this.stuckEscape) {
      this.stuckEscape = null
      this.mode = 'survival'
    }
    const ref = this.stuckRef
    if (!ref || distance3(ref.pos, this.pos) > 2 || this.mode !== 'survival' || this.sleeping || this.stay || this.eating || this.survival.shelter) {
      if (!ref || distance3(ref.pos, this.pos) > 2) this.stuckCount = 0
      this.stuckRef = { pos: { ...this.pos }, at: now }
      return false
    }
    if (now - ref.at < 60000) return false
    // 3分たっても同じ所(掘れない人の土地の穴の底など): 家以外のサーバーでは /spawn で戻る(10分に1回まで。STUCK_COMMAND で変えられる、0 でしない)
    this.stuckCount = (this.stuckCount || 0) + 1
    const stuckCommand = process.env.STUCK_COMMAND ?? '/spawn'
    if (this.stuckCount >= 3 && stuckCommand !== '0' && !this.isHomeServer() && now - (this.stuckCommandAt || 0) > 600000) {
      this.stuckCommandAt = now
      this.stuckCount = 0
      this.stuckRef = { pos: { ...this.pos }, at: now }
      console.log(`🧗 3分動けていないので ${stuckCommand} で戻る`)
      this.runCommand(stuckCommand)
      return true
    }
    const maxDrop = this.health >= 14 ? 12 : 3
    const fy = Math.floor(this.pos.y + 0.01)
    let best = null
    for (let i = 0; i < 16; i++) {
      const yaw = i * 22.5 - 180
      const rad = yaw * Math.PI / 180
      for (const dist of [1.5, 2.5]) {
        const x = this.pos.x - Math.sin(rad) * dist
        const z = this.pos.z + Math.cos(rad) * dist
        if (!this.world.isLoaded(x, z)) continue
        // その列で、足の高さ+1 から下へ、最初に立てる所
        let landing = null
        for (let y = fy + 1; y >= fy - maxDrop; y--) {
          if (this.pathfinder.standable(Math.floor(x), y, Math.floor(z))) { landing = y; break }
        }
        if (landing === null) continue
        const below = this.world.getBlock(x, landing - 1, z)?.name || ''
        if (/lava|fire|magma|water/.test(below)) continue
        const drop = fy - landing
        if (!best || drop < best.drop) best = { yaw, drop }
        break
      }
    }
    this.stuckRef = { pos: { ...this.pos }, at: now }
    if (!best) {
      console.log('🧗 60秒動けていないが、降りられる所が見つからない')
      return false
    }
    console.log(`🧗 60秒動けていないので、${best.drop > 0 ? `${best.drop}ブロック降りて` : '歩いて'}抜け出す(向き ${best.yaw.toFixed(0)})`)
    this.stuckEscape = { yaw: best.yaw, until: now + 5000 }
    this.path = null
    return true
  }

  // フォーム: ボタンの一覧をログに出す。SERVER_PICK(正規表現)に合うボタンがあれば押し、なければ閉じる
  onForm(p) {
    let form
    try { form = JSON.parse(p.data) } catch (_) { return }
    if (!form || typeof form !== 'object' || Array.isArray(form)) return
    this.handleForm({ id: p.form_id, kind: 'modal', form })
  }

  // 新しい形式の画面(データ駆動 UI。アドオンの CustomForm など)が開いた。中身を、ふだんのメニューと同じ形にして扱う
  onDduiScreen(screen) {
    const property = this.ddui.propertyOf(screen)
    const shaped = property && toDduiForm(screen, this.ddui.props.get(property)?.value)
    if (!shaped) { console.log(`📋 画面「${screen.screenId}」が開いた(中身が読めない)`); return }
    // (番号はアプリが数として扱うので、ふつうのメニューの番号と重ならない数にする)
    this.handleForm({ id: this.nextFormId(), kind: 'ddui', formId: screen.formId, screenId: screen.screenId, instanceId: screen.instanceId, property, paths: shaped.paths, closePath: shaped.closePath, form: shaped.form })
  }

  // NPC との会話の画面(アドオンの案内役・村の NPC など)。ボタンは action_json に入って届く
  onNpcDialogue(p) {
    if (p.action_type === 'close') {
      if (this.pendingForm?.kind === 'npc' && String(this.pendingForm.entityId) === String(p.entity_id)) this.pendingForm = null
      if (this.autoForm?.kind === 'npc' && String(this.autoForm.entityId) === String(p.entity_id)) this.autoForm = null
      return
    }
    const id = this.nextFormId()
    let actions = []
    try { actions = JSON.parse(p.action_json || '[]') } catch (_) {}
    if (!Array.isArray(actions)) actions = []
    // (action_json には、ボタン(mode 0)のほかに、開いたとき・閉じたときのコマンド(mode 1・2)も入っている。ボタンだけ出し、押すときは元の並びの番号で答える)
    const shown = actions.map((a, i) => ({ a, i })).filter(x => x.a && (x.a.mode === 0 || x.a.mode === undefined))
    const form = { type: 'form', title: p.npc_name || '', content: p.dialogue || '', buttons: shown.map(x => ({ text: x.a.button_name ?? x.a.text ?? '' })) }
    // (届く番号は「固有の番号」(符号なし)。答える npc_request には「実行中の番号」を入れる)
    let runtimeId = p.entity_id
    try { runtimeId = this.uniqueToRuntime.get(key(BigInt.asIntN(64, BigInt(p.entity_id)))) ?? p.entity_id } catch (_) {}
    this.handleForm({ id, kind: 'npc', entityId: p.entity_id, runtimeId, actionIndex: shown.map(x => x.i), scene: p.screen_name || '', form })
  }

  // アプリに出すメニューの番号(ふつうのメニューの番号と重ならない・32 ビットに収まる。アプリは数として扱う)
  nextFormId() {
    this.formSeq = ((this.formSeq || 0) + 1) % 1e9
    return 1e9 + this.formSeq
  }

  // メニューに答える(index: ボタンの番号。modal は 0 = はい・1 = いいえ。null で閉じる)。アプリ・!cmd pick・自動の返事が共通で使う
  // manual: アプリ・!cmd pick で人が選んだ(選んだ先のメニューも、続けて人が選べるように残す)
  answerForm(pending, index, { manual = false } = {}) {
    if (!pending || !this.client) return false
    const closing = index === null || index === undefined
    if (!closing) {
      // (選べる番号だけ受ける: はい/いいえは 0 か 1、入力欄の画面は 0(既定の値で送る)、ほかはボタンの数の範囲)
      const type = pending.form.type
      const max = type === 'modal' ? 2 : type === 'custom_form' ? 1 : formButtons(pending.form).length
      if (!(Number.isInteger(index) && index >= 0 && index < max)) return false
    }
    if (pending.kind === 'ddui') {
      if (closing) {
        if (pending.closePath) { const b = this.ddui.write(pending.property, pending.closePath, (Number(this.ddui.value(pending.property, pending.closePath)) || 0) + 1); if (b) this.client.sendBuffer(b) }
        this.client.sendBuffer(encodeDduiClosed(pending.formId, 'clientcanceled'))
      } else {
        const path = pending.paths[index]
        if (!path) return false
        // (出したあとで中身が変わり、そのボタンが消えていたら押さない)
        const now = toDduiForm({ screenId: pending.screenId, instanceId: pending.instanceId }, this.ddui.props.get(pending.property)?.value)
        if (!now || !now.paths.includes(path)) return false
        const b = this.ddui.write(pending.property, path, (Number(this.ddui.value(pending.property, path)) || 0) + 1)
        if (!b) return false
        this.client.sendBuffer(b)
      }
    } else if (pending.kind === 'npc') {
      const action = closing ? 0 : pending.actionIndex ? pending.actionIndex[index] : index
      if (action === undefined) return false
      this.client.sendBuffer(encodeNpcRequest(pending.runtimeId ?? pending.entityId, closing ? 2 : 1, action, pending.scene))
    } else {
      const f = pending.form
      let data = null
      if (!closing) {
        if (f.type === 'modal') data = JSON.stringify(index === 0)
        else if (f.type === 'custom_form') data = JSON.stringify((f.content || []).map(e => e.default ?? (e.type === 'toggle' ? false : e.type === 'input' ? '' : e.type === 'slider' ? e.min ?? 0 : e.type === 'dropdown' || e.type === 'step_slider' ? 0 : null)))
        else data = JSON.stringify(index)
      }
      this.client.queue('modal_form_response', data === null
        ? { form_id: pending.id, has_response_data: false, has_cancel_reason: true, cancel_reason: 'closed' }
        : { form_id: pending.id, has_response_data: true, data, has_cancel_reason: false })
    }
    // (選んだ先にまたメニューが出たら、それも閉じずに残す)
    if (!closing && manual) this.menuWantedAt = Date.now()
    return true
  }

  // メニュー(3 種類共通)を、アプリに出すか、自分で選ぶ・閉じる
  handleForm(pending) {
    const form = pending.form
    this.autoForm = null // (新しいメニューが来たら、前のメニューへの自動の返事は取り消す)
    // アプリの視点・操作の画面を開いているあいだは、自分で閉じずにアプリに出す(キット選びなどを手で選べるように)
    // (!cmd menu で自分から開いたメニューと、そこから進んだ先のメニューも、管理画面で選べるように残す)
    if (app.viewOpen() || Date.now() - (this.menuWantedAt || 0) < 60000) {
      this.pendingForm = { ...pending, at: Date.now() }
      console.log(`📋 メニュー「${cleanText(form.title)}」をアプリに出す: ${formButtons(form).map((b, i) => (b ? `${i}=${b}` : '')).filter(Boolean).join(' / ').slice(0, 400)}`)
      return
    }
    const clean = cleanText
    // (自動で答えるまでの間に、画面が閉じた・差し替わった・つなぎ直したら答えない)
    this.autoForm = pending
    const client = this.client
    const answer = (i) => { if (this.autoForm === pending && this.client === client) { this.autoForm = null; this.answerForm(pending, i) } }
    const buttons = formButtons(form)
    const content = formContent(form)
    if (INVITE_WORDS.test(`${clean(form.title)} ${content} ${buttons.join(' ')}`)) console.log(`📨 誘い(メニュー): ${clean(form.title)} ${content.slice(0, 160)}`)
    console.log(`📋 メニュー「${clean(form.title)}」: ${buttons.map((b, i) => (b ? `${i}=${b}` : '')).filter(Boolean).join(' / ') || content.slice(0, 120)}`)
    const pick = process.env.SERVER_PICK ? new RegExp(process.env.SERVER_PICK, 'i') : null
    let index = pick ? buttons.findIndex(b => pick.test(b)) : -1
    // 持ち主の TPA の許可/拒否の画面
    if (this.tpaFromOwnerAt && Date.now() - this.tpaFromOwnerAt < 20000) {
      const yes = buttons.findIndex(b => TPA_YES.test(b))
      if (yes >= 0) { index = yes; this.tpaFromOwnerAt = 0 } else if (form.type === 'modal') {
        this.tpaFromOwnerAt = 0
        console.log('🌀 TPA を許可する')
        setTimeout(() => answer(0), random(800, 1500))
        return
      }
    }
    // 持ち主からの誘い(duel など)のメニューは、受けるボタンを押す
    const whole = clean(`${clean(form.title)} ${content} ${buttons.join(' ')}`)
    if (index < 0 && INVITE_WORDS.test(whole) && OWNERS.some(o => whole.toLowerCase().includes(o.toLowerCase()))) {
      index = buttons.findIndex(b => /accept|承認|受け|はい|yes|参加|ok/i.test(b))
      // はい/いいえ の形(modal)は、ボタン1 が「はい」
      if (index < 0 && form.type === 'modal') { console.log('📨 持ち主の誘いを受ける'); setTimeout(() => answer(0), random(800, 1500)); return }
      if (index >= 0) console.log('📨 持ち主の誘いを受ける')
    }
    setTimeout(() => {
      if (index >= 0) {
        console.log(`📋 「${buttons[index]}」を選ぶ`)
        answer(index)
      } else answer(null)
    }, random(800, 1500))
  }


  // コマンドを打つ(チャットではなく command_request で送る。頭の / はあってもなくてもよい)
  runCommand(command) {
    command = String(command == null ? '' : command).trim()
    command = command.startsWith('/') ? command : '/' + command
    // 💬 チャット: オフ なら、/tell・/say など文が人に届くコマンドも打たない(/login などはそのまま)
    const gate = require('./chat-gate')
    if (gate.isChatCommand(command) && gate.chatOff(process.env, app)) {
      console.log(`🤐 ${L('quietChat0')} ${gate.maskSecret(command)}`)
      return
    }
    console.log(`⌨️ ${L('command')}: ${gate.maskSecret(command)}`)
    this.client.queue('command_request', {
      command,
      origin: { type: 'player', uuid: require('crypto').randomUUID(), request_id: '', player_entity_id: 0n },
      internal: false,
      version: 'latest'
    })
  }

  // !mode(commands.js)から: 動き方を変える・今の動き方(管理画面の「動き方」と同じ設定)
  // ---- !let own / !let ally: 持ち主・仲間を決め直す(<名前>.let.json に残す) ----
  setRoster(kind, names) {
    const list = kind === 'own' ? OWNERS : TEAM
    list.splice(0, list.length, ...names)
    for (const n of names) this.ignore.add(n) // 持ち主・仲間は狙わない
    let roster = {}
    try { roster = JSON.parse(require('fs').readFileSync(ROSTER_FILE, 'utf8')) } catch (_) {}
    roster[kind] = names
    try { require('fs').writeFileSync(ROSTER_FILE, JSON.stringify(roster, null, 1)) } catch (_) {}
    console.log(`👑 ${kind === 'own' ? '持ち主' : '仲間'}を決めた: ${names.join(', ') || 'なし'}`)
  }

  // 頼んだ人(持ち主で、見えていれば)。いなければ、見えている持ち主のうちいちばん近い人
  findOwner(sender) {
    const me = sender && isOwner(sender) ? this.findPlayer(sender) : null
    if (me) return me
    return this.nearestEntity(e => e.type === 'player' && !isSelfName(e.name) && OWNERS.some(o => ownerKey(o) === ownerKey(e.name)), 256)
  }

  // ---- !stop: 向かう・掘る・ついていく・戦う、を全部やめて、止まったままにする ----
  stopEverything() {
    if (this.orders) { this.orders.goto = null; this.orders.mine = null }
    this.followName = null
    this.comeTo = null
    this.goHome = null
    this.forcedTarget = null
    this.stay = null
    this.guard = null
    if (this.revenge) this.endRevenge('!stop')
    this.endPvp()
    this.target = null
    this.path = null
    this.enabled = true
    app.setBehavior('stay')
  }

  // ---- !pvp: 決めた相手と、決めた回数になるまで戦う(todo.js の「やること」が呼ぶ) ----
  startPvp({ target, fixed, until, count }) {
    this.endPvp()
    this.pvp = { target, fixed, until, count, kills: 0, deaths: 0, since: Date.now(), survivalWas: this.survival.enabled }
    this.survival.enabled = false
    this.enabled = true
    console.log(`⚔️ PvP: ${target} と戦う(${until === 'inf' ? 'ずっと' : `${until} ${count}`})。死なないのが先: 危なければ逃げる・隠れる`)
  }

  endPvp() {
    const p = this.pvp
    if (!p) return
    this.pvp = null
    this.survival.enabled = p.survivalWas
    if (this.target && this.pvpMatch(this.target, p)) this.target = null
    console.log(`⚔️ PvP おわり: ${p.target}(倒した ${p.kills}・やられた ${p.deaths}・${Math.round((Date.now() - p.since) / 1000)}秒)`)
  }

  pvpMatch(entity, p = this.pvp) {
    if (!p || !entity || isSelfName(entity.name)) return false
    if (p.fixed) return p.fixed.includes(entity.id)
    return selector.matches(this, p.target, entity)
  }

  // 今戦える相手(見えていて、死んだばかりでない)
  pvpCandidates() {
    if (!this.pvp) return []
    const now = Date.now()
    return [...this.entities.values()].filter(e => this.pvpMatch(e) && !(e.deadAt && now - e.deadAt < 3000))
  }

  // !pvp の相手が死んだ: 自分が最後の5秒に殴っていれば「倒した」に数える(同じ死を2回数えない)
  notePvpDeath(entity) {
    const p = this.pvp
    if (!p || !entity || !this.pvpMatch(entity)) return
    const now = Date.now()
    if (entity.pvpDeathAt && now - entity.pvpDeathAt < 3000) return
    entity.pvpDeathAt = now
    if (now - (entity.hitByMeAt || 0) > 5000) return
    p.kills++
    console.log(`🏆 ${entity.name} を倒した(${p.kills}${p.until === 'kill' ? `/${p.count}` : ''})`)
  }

  setBehavior(mode) { return app.setBehavior(mode) }
  behaviorMode() { return app.behaviorMode() }

  // 動き方「守る」: その場(守り始めた所)から動かない。6ブロック以内のモンスターと、殴ってきた人だけ殴る。
  // 体力が少ない(8以下)か、8ブロック以内にモンスターが3体以上いたら、足もとを掘って潜る(掘ってよい所だけ)。潜れなければしゃがむ
  protectStep() {
    this.mode = 'protect'
    this.protectAnchor ||= { ...this.pos }
    const near = r => [...this.entities.values()].filter(e => e.pos && this.isTargetable(e) && distance3(e.pos, this.pos) < r)
    const attacker = this.revenge && this.findPlayer(this.revenge.name)
    const hostiles = near(8).filter(e => this.category(e) === 'hostile')
    const danger = this.health <= 8 || hostiles.length >= 3
    if (danger) {
      const skills = this.survival.skills
      skills.beginTick()
      if (skills.job || skills.continueDig()) return
      if (this.mayDigToMove()) this.survival.shelterStep({ urgent: this.health <= 6 })
      this.controls.sneak = true
      // 潜っていても、すぐそばの敵は殴る
      const close = hostiles.find(e => distance3(e.pos, this.pos) < 3.2)
      if (close) { this.target = close; this.lookAt(close, 0.5); this.fight(close) }
      return
    }
    const threat = (attacker && distance3(attacker.pos, this.pos) < 6 ? attacker : null) || near(6).filter(e => this.category(e) === 'hostile').sort((a, b) => distance3(a.pos, this.pos) - distance3(b.pos, this.pos))[0]
    if (threat) {
      this.target = threat
      this.fight(threat)
      return
    }
    this.target = null
    // 押されて動いたら、守っていた所へ戻る
    if (horizontalDistance(this.protectAnchor, this.pos) > 2) {
      this.navigate(this.protectAnchor, { sprint: false, range: 1, parkour: false })
      return
    }
    this.lookAround()
  }




  serverInfo() {
    return SERVER ? { key: SERVER.key, name: SERVER.name, lobby: SERVER.lobby, commands: SERVER.commands } : null
  }

  // 自分たちのサーバー(この端末・家の LAN・自分のワールド)か
  // 人っぽい攻撃にするとき(HUMAN_PVP の説明は上)
  humanPvp() {
    return HUMAN_PVP_ENV ? HUMAN_PVP_ENV === '1' : !this.isHomeServer()
  }

  // 家以外のサーバーで、口数を減らすとき
  quiet() {
    return PUBLIC_QUIET && !this.isHomeServer()
  }

  isHomeServer() {
    return TRANSPORT !== 'raknet' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost$)/.test(HOST)
  }

  isClosestTeammate(sender) {
    const target = this.findPlayer(sender)
    if (!target) return false
    const mine = distance3(target.pos, this.pos)
    for (const name of TEAM) {
      if (isSelfName(name)) continue
      const other = this.findPlayer(name)
      if (!other) continue
      const d = distance3(target.pos, other.pos)
      if (d < mine - 0.01 || (Math.abs(d - mine) <= 0.01 && name < USERNAME)) return false
    }
    return true
  }

  findPlayer(name) {
    for (const entity of this.entities.values()) {
      if (entity.type === 'player' && entity.name === name) return entity
    }
    return null
  }

  chooseTarget() {
    // !pvp の相手(いちばん近い1人)
    if (this.pvp) {
      const list = this.pvpCandidates().sort((a, b) => distance3(a.pos, this.pos) - distance3(b.pos, this.pos))
      // (戦っている間は、決めた相手だけ。いなくなったからといって、近くの豚などを殴りに行かない)
      return list[0] || null
    }
    // !target で指定された相手
    if (this.forcedTarget) {
      const forced = this.findPlayer(this.forcedTarget)
      // FFA では、上下6ブロック・24ブロックより離れた相手は追わない
      // (やられてスポーン(43ブロック上)に戻った相手を、会場からずっと狙って、真下でぐるぐる回っていた)
      const out = forced && process.env.FFA === '1' && (Math.abs(forced.pos.y - this.pos.y) >= 6 || distance3(forced.pos, this.pos) > 24)
      if (forced && !out && !this.kitNeeded?.()) return forced
    }
    // 決めた相手は2秒は変えない(まだ狙えて、16ブロック以内なら)
    const cur = this.target && this.entities.get(this.target.id)
    if (cur && this.targetSince && Date.now() - this.targetSince < 2000 && this.isTargetable(cur) && distance3(cur.pos, this.pos) < 16) return cur

    const now = Date.now()
    let best = null
    let bestScore = Infinity
    const weak = this.survival.enabled && this.inventory.weaponDamage(this.inventory.slots[this.inventory.findBestWeapon()] || { network_id: 0 }) < 5

    for (const entity of this.entities.values()) {
      if (!this.isTargetable(entity)) continue

      const distance = distance3(entity.pos, this.pos)
      if (distance > SEARCH_RANGE) continue

      // 壁や地面の向こう(地下の洞窟など)の相手は狙わない(殴ってきた相手・すぐ近くの相手は別)
      const attacker = this.lastAttacker && this.lastAttacker.id === entity.id && now - this.lastAttacker.time < 10000
      // たどり着けなかった相手は少しの間狙わない。ただし殴ってきた相手・すぐ近くの相手は別
      // (テレポート直後に経路が見つからず、殴られ続けても殴り返さなかった)
      if ((this.unreachable.get(entity.id) || 0) > now && !attacker && distance > 4) continue
      const current = this.target && this.target.id === entity.id
      if (!attacker && !current && distance > 5 && !this.canSee(entity)) continue

      // 待機中は近くの敵だけ。見張り中は見張る範囲の敵を全部
      if (this.stay && distance3(entity.pos, this.stay) > 4.5) continue
      if (this.guard && entity.name !== 'creeper' && this.category(entity) === 'hostile' && distance3(entity.pos, this.guard) < this.guard.radius + 4) {
        const score = distance + PRIORITY.hostile
        if (score < bestScore) { best = entity; bestScore = score }
        continue
      }

      // 武器が弱い(素手・木の剣)うちは、敵Mobに自分から向かっていかない(先に道具を作る)
      // 殴ってきた相手・すぐ近くの相手とだけ戦う
      if (weak && this.category(entity) === 'hostile' && !attacker && distance > 3 && !app.attackReach(distance)) continue

      let score = distance + PRIORITY[this.category(entity)]

      // 殴ってきた相手を優先(仕返し)
      if (this.lastAttacker && this.lastAttacker.id === entity.id && now - this.lastAttacker.time < 10000) {
        score -= 10
      }

      // 今の相手を続けやすくする(コロコロ変えない。人の多い FFA で相手を取りかえ続けて、首がくるくる回っていた)
      if (this.target && this.target.id === entity.id) score -= 6

      // クリーパーは殴りに行かない(壁を置くか離れる。上の「逃げる」で扱う)
      if (entity.name === 'creeper' && this.survival.enabled) continue
      // 出てきたばかりのウィザーは、しばらくすると大爆発するので近づかない
      if (entity.name === 'wither' && now - entity.firstSeen < 12000) continue

      if (score < bestScore) {
        best = entity
        bestScore = score
      }
    }

    if (best && (!this.target || this.target.id !== best.id)) this.targetSince = Date.now()
    if (best && (!this.target || this.target.id !== best.id)) {
      // (同じ相手を狙い直しても、ログは5秒に1回まで)
      if (this.loggedTarget?.id !== best.id || Date.now() - this.loggedTarget.at > 5000) {
        this.loggedTarget = { id: best.id, at: Date.now() }
        console.log(
          '🎯 TARGET:', best.name,
          'type=' + this.category(best),
          'distance=' + distance3(best.pos, this.pos).toFixed(1)
        )
      }
      this.path = null
    }

    return best
  }

  // ==========================================================
  // 戦闘
  // ==========================================================

  // 相手の当たり判定のうち一番近い点までの距離
  reachTo(entity) {
    return reachToBox(this.eyePos(), entity)
  }

  // 少し先の位置を予測(動いている相手に当てる)
  // (群れの真ん中のように、位置しかないものも渡される。速さがなければ止まっているとみなす)
  predict(entity, ticks) {
    return {
      x: entity.pos.x + (entity.vel?.x || 0) * ticks,
      y: entity.pos.y,
      z: entity.pos.z + (entity.vel?.z || 0) * ticks
    }
  }

  // メイス(メイスのキット): ウィンドチャージを足もとに投げて高く跳び、落ちながらメイスで殴る(落ちた高さの分強くなる)
  maceStep(target) {
    const inv = this.inventory
    const now = Date.now()
    if (inv.count('mace') === 0 || process.env.MACE_WIND === '0') return false
    // 落ちている間はメイスを持つ
    if (!this.windCharging && !this.body.onGround && this.body.vel.y < 0 && inv.name(inv.held()) !== 'mace') inv.hold(inv.find('mace'))
    if (this.windCharging) {
      // 近ければ真下へ(真上に跳ぶ)。遠ければ、相手と反対側の足もとへ斜めに投げて、相手の方へ押し出されるように跳ぶ
      // (真下に投げるとほぼ真上にしか上がらず、3〜6ブロック離れた相手には届かずに外れていた)
      // (向きは準備を始めたときに決めて変えない。距離が 2.5 を行き来するたびに真下/斜めが入れ替わり、合わずにやめていた。
      //  今は 2.5 ブロック以内でしか跳ばないので、いつも真下)
      const far = false
      this.wantPitch = 90
      // 地面で投げる向きに合わせてから、ジャンプして、上がっている途中で投げる(ジャンプの勢いに上乗せされて高く上がる)。
      // (先にジャンプしていて、向きが合う前に落ち始め、メイスに持ち替えてしまっていた)
      const aimed = far ? Math.abs(this.sentPitch - 62) < 8 && Math.abs(wrapDegrees(this.sentYaw - this.wantYaw)) < 15 : this.sentPitch > 75
      if (this.body.onGround) {
        if (aimed) this.controls.jump = true
        if (now - this.windCharging > 2000) { this.windCharging = null; console.log('🌪️ ウィンドチャージの向きが合わずにやめた') }
        return true
      }
      if (aimed && inv.name(inv.held()) === 'wind_charge') {
        inv.useHeldItem(this.eyePos())
        console.log('🌪️ ウィンドチャージで跳ぶ')
        this.windCharging = null
        this.windAt = now
        setTimeout(() => { const m = inv.find('mace'); if (m >= 0) inv.hold(m) }, 150)
      } else if (now - this.windCharging > 2000) {
        console.log(`🌪️ ウィンドチャージを投げずにやめた(上下 ${this.sentPitch.toFixed(0)}° / 欲しい ${this.wantPitch.toFixed(0)}° 手=${inv.name(inv.held())} 枠=${inv.selected})`)
        this.windCharging = null
      }
      return true
    }
    const wind = inv.find('wind_charge')
    const d = horizontalDistance(target.pos, this.pos)
    // 胸の装備の着替え(メイスのキット): 地面ではチェストプレート(守り)、跳んだらエリトラ(滑空)、
    // 相手の真上で閉じて落ちる間はチェストプレートに戻す
    const chestplate = inv.slots.findIndex(it => it.network_id && /_chestplate$/.test(inv.name(it) || ''))
    const wear = want => {
      if (process.env.MACE_SWAP !== '1') return // (着替えると画面を開き、その間は殴れない。試し場で弱くなったので、MACE_SWAP=1 のときだけ)
      const slot = want === 'elytra' ? inv.find('elytra') : chestplate
      if (slot < 0 || inv.isBusy()) return
      const now2 = Date.now()
      if (now2 - (this.chestSwapAt || 0) < 400) return
      this.chestSwapAt = now2
      inv.holdArmorUntil = now2 + 10 * 60000
      inv.equipArmor(slot, 1)
    }
    const flyingUp = !this.body.onGround && now - (this.windAt || 0) < 6000 && !this.maceDropping
    if (flyingUp && inv.name(inv.armor[1]) !== 'elytra') wear('elytra')
    else if (!flyingUp && /_chestplate$/.test(inv.name(inv.armor[1]) || '') === false && chestplate >= 0) wear('chest')
    else if (!flyingUp && chestplate < 0 && inv.name(inv.armor[1]) !== 'elytra' && inv.find('elytra') >= 0) wear('elytra') // (チェストプレートがなければエリトラのまま)
    const wearingElytra = inv.name(inv.armor[1]) === 'elytra'
    // 跳んでいる間
    if (!this.body.onGround && now - (this.windAt || 0) < 6000) {
      this.windPeak ||= { from: this.pos.y, top: this.pos.y, d }
      this.windPeak.top = Math.max(this.windPeak.top, this.pos.y)
      // 滑空中: 相手の方へゆるく下りる。真上(横に1.2ブロック以内)に来たら閉じて、真下へ落ちる
      if (this.body.gliding) {
        this.wantYaw = yawTo(this.pos, target.pos)
        this.wantPitch = d > 6 ? 15 : 35
        if (d < 1.2 || this.pos.y - target.pos.y < 2) {
          this.body.gliding = false
          this.stopGlide = true
          this.maceDropping = true // 落ちる間はチェストプレートに戻す
          console.log(`🪂 相手の真上でエリトラを閉じて落ちる(高さの差 ${(this.pos.y - target.pos.y).toFixed(1)})`)
        }
        return true
      }
      // てっぺん(上がりきった): 高さが4以上あって相手が離れていれば、エリトラを開いて寄る
      let ground = Math.floor(this.pos.y)
      while (ground > this.pos.y - 30 && !this.world.isSolid(this.pos.x, ground - 1, this.pos.z)) ground--
      if (process.env.MACE_GLIDE !== '0' && wearingElytra && this.body.vel.y < 0.1 && this.pos.y - ground > 4 && d > 2 && !this.maceGlided) {
        this.maceGlided = true
        this.body.gliding = true
        this.startGlide = true
        this.glideStart = this.ticks
        console.log(`🪂 エリトラを開いて相手の方へ(${d.toFixed(1)}ブロック)`)
        return true
      }
      // 落ちながら、相手の方へ寄って、2ブロック以上落ちてから届いたら殴る(スマッシュ。少ししか落ちていないと3しか減らない)
      this.lookAt(target, 0.5)
      if (d > 0.8) this.moveToward(yawTo(this.pos, target.pos), { sprint: true })
      this.lookAt(target, 0.85) // (上から頭のあたりを狙う)
      if ((this.body.fallDistance || 0) >= 1.5) this.attackIfReady(target, this.reachTo(target))
      return true
    }
    if (this.body.onGround) {
      // DEBUG: ウィンドチャージで跳んでから着地したら、いちばん高かった所を出す
      if (process.env.DEBUG && this.windPeak) console.log(`[debug] ウィンドチャージの高さ ${(this.windPeak.top - this.windPeak.from).toFixed(1)}ブロック(相手まで ${this.windPeak.d.toFixed(1)})`)
      this.windPeak = null
      this.maceGlided = false
      this.maceDropping = false
    }
    // (次に跳ぶのは、前に跳んだあとメイスで一度殴ったか、跳んでから3.5秒たってから。
    //  すぐ跳ぶと持ち替えのたびにメイスのクールダウンがはじめからになり、ためきる前に次を投げていた)
    const readyToJump = (this.lastAttack || 0) > (this.windAt || 0) || now - (this.windAt || 0) > 3500
    if (wind >= 0 && this.body.onGround && d <= 2.5 && now - (this.windAt || 0) > 1200 && readyToJump) {
      if (!inv.hold(wind)) return true
      this.windCharging = now
      this.wantPitch = 90
      if (process.env.DEBUG) console.log(`[debug] ウィンドチャージで跳ぶ準備(相手まで ${d.toFixed(1)})`)
      return true
    }
    // ウィンドチャージがあるうちは、地面では殴りにいかず、3〜6ブロックの間合いを保つ(跳んでから真上から当てる)。
    // すぐ隣(1.5ブロック以内)のときだけ、地面でも殴る
    if (wind >= 0 && this.body.onGround) {
      this.lookAt(target, 0.6)
      // (相手のすぐ近く(1.2〜2.5ブロック)まで詰めてから、真上へ跳ぶ。落ちてくるとき相手の上に戻ってくる)
      if (d < 1.2) { this.attackIfReady(target, this.reachTo(target)); this.controls.back = true; return true }
      if (d > 2.5) this.moveToward(yawTo(this.pos, target.pos), { sprint: true })
      return true
    }
    return false
  }

  // 練習 bot の強さ(決めていなければ null)
  pvpLevelInfo() {
    const name = this.pvpLevel === undefined ? (process.env.PVP_LEVEL || null) : this.pvpLevel
    const lv = name && PVP_LEVELS[name]
    if (!lv) return null
    return { ...lv, name, reach: this.isHomeServer() ? lv.reach : Math.min(lv.reach, 3.0) }
  }

  attackReach() { return this.pvpLevelInfo()?.reach ?? ATTACK_REACH }

  fight(target) {
    const lv = this.pvpLevelInfo()
    // ---- 練習 bot のダミー: その場で相手を見るだけ ----
    if (lv?.name === 'dummy') {
      this.path = null
      this.controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
      this.lookAt(target, 0.6)
      this.mode = 'combat'
      return
    }
    // ---- メイス: ウィンドチャージで跳んで、落ちながら殴る ----
    if (!lv && target.type === 'player' && this.maceStep(target)) return

    // ---- CPvP モード: クリスタル PvP を最優先(アンカーは起動中のものだけ続ける) ----
    if (!lv && target.type === 'player' && this.cpvp?.isActive()) {
      if (this.anchor && this.anchorAttack(target)) return
      if (this.crystalAttack(target)) return
    }

    // ---- アンカーPvP を先に(置いたアンカーの充電・爆発の途中は最優先。それ以外は3秒に1回、クリスタルより先に試す) ----
    // (クリスタルがあるとクリスタルが毎回先に動いて、アンカーまで回ってこなかった)
    if (!lv && target.type === 'player' && !this.cpvp?.isActive() && (this.anchor || this.ticks - (this.anchorTryTick || 0) > 60)) {
      if (!this.anchor) this.anchorTryTick = this.ticks
      if (this.anchorAttack(target)) return
    }

    // ---- クリスタルPvP(エンドクリスタルを持っていて、相手がプレイヤー) ----
    // (CPvP モードはすでに上で試した。二重に呼ばない)
    if (!lv && target.type === 'player' && !this.cpvp?.isActive() && this.crystalAttack(target)) return
    // クリスタルと黒曜石を持っていて相手が近すぎる(2.2ブロック未満)なら、向いたまま下がる(届けば剣でも殴る)。
    if (!lv && target.type === 'player' && this.health > 8 && this.inventory.count('end_crystal') > 0 && this.inventory.count('obsidian') > 0) {
      const d = horizontalDistance(target.pos, this.pos)
      if (d < 2.2) {
        this.lookAt(target, 0.7)
        this.moveToward(yawTo(target.pos, this.pos), { sprint: false })
        this.inventory.holdBestWeapon()
        this.attackIfReady(target, this.reachTo(target))
        this.mode = 'combat'
        return
      }
    }

    // ---- 囲んで溶岩と水(ブロック + 溶岩バケツ・水バケツ) ----
    if (!lv && target.type === 'player' && this.trapPlayer(target)) return

    // ---- アンカーPvP(リスポーンアンカー + グロウストーン) ----
    if (!lv && target.type === 'player' && this.anchorAttack(target)) return

    // ---- エンダーパール: 遠くて歩いて行けない相手に投げて近づく ----
    if (!lv && this.pearlToward(target)) return

    // ---- 釣り竿: 少し離れた相手(3.5〜7ブロック)に当てて、引き寄せ・ノックバックで有利にする ----
    if (!lv && target.type === 'player' && this.rodStep(target)) return

    const predicted = this.predict(target, 3)
    const distance = horizontalDistance(predicted, this.pos)
    const reach = this.reachTo(target)
    const isPlayer = target.type === 'player'

    // ---- クリーパー: 殴ったら離れる ----
    if (target.name === 'creeper' && this.retreatTicks > 0) {
      this.lookAt(target, 0.6)
      this.moveToward(yawTo(target.pos, this.pos), { sprint: true })
      this.attackIfReady(target, reach)
      return
    }

    // ---- 上を飛んでいる相手(ウィザーなど): 近くまで来たら足元にブロックを積んで高さを合わせる ----
    const above = target.pos.y - this.pos.y
    if (above > 2.5 && horizontalDistance(target.pos, this.pos) < 4 && this.survival.skills.hasBuildingBlocks()) {
      this.lookAt(target, 0.5)
      if (this.survival.skills.pillarStep()) {
        this.attackIfReady(target, reach)
        return
      }
    }

    // ---- 遠い、または間にブロックがある: 近づく・回り込む ----
    if (distance > (lv ? Math.max(lv.reach, 2) : ATTACK_REACH) + 0.5 || !this.canSee(target)) {
      // 空を飛んでいる相手は、真下の地面を目指す(空中への経路は見つからない)
      const goal = above > 2.5 ? (() => {
        const ground = this.pathfinder.groundOf({ x: predicted.x, y: Math.min(predicted.y, this.pos.y + 3), z: predicted.z })
        return { x: predicted.x, y: ground.y, z: predicted.z }
      })() : predicted
      // 上(2ブロックより高い所)にいる相手で、積むブロックがない: 歩いて行けなければ、階段を掘って上がる(FFA・Duel ではしない)
      // (穴の底から5ブロック上の相手を狙って、ずっと跳んでいるだけだった)
      if (above > 2 && !this.survival.skills.hasBuildingBlocks() && process.env.FFA !== '1' && !this.duel) {
        if (this.goFar(goal, { sprint: true, range: 2 })) {
          this.attackIfReady(target, reach)
          return
        }
      }
      const ok = this.navigate(goal, { sprint: true, range: 1.5, lookTarget: distance < 8 ? target : null })

      if (!ok && above > 2.5) {
        // 飛んでいる相手: 経路がなくても、その方向へまっすぐ寄る
        this.lookAt(target, 0.5)
        this.moveToward(yawTo(this.pos, target.pos), { sprint: true })
        if (this.body.headInWater || (this.body.inWater && this.body.collidedHorizontally)) this.controls.jump = true
        this.attackIfReady(target, reach)
        return
      }
      if (!ok) {
        // ルートがない相手はしばらく狙わない
        console.log('🚧 たどり着けない:', target.name)
        this.unreachable.set(target.id, Date.now() + 10000)
        this.target = null
        return
      }

      this.attackIfReady(target, reach)
      return
    }

    // ---- 近い: 横移動しながら殴る ----
    this.path = null
    this.lookAt(target, isPlayer ? 0.65 : 0.5, 2)

    // ほぼ真上・真下に重なっているときは、横の向きは変えない
    // (相手の真下に入ると、少し動くだけで向きが大きく変わり、その場でぐるぐる回っていた)
    const flat = horizontalDistance(target.pos, this.pos)
    if (flat < 1.2) this.wantYaw = this.yaw

    // 間合い: 近すぎたら下がり、遠ければ詰める。段の上(1.5ブロック以上高い)の相手には寄りすぎない
    if ((distance < 1.3 || (above > 1.5 && flat < 2)) && isPlayer) {
      this.controls.back = true
    } else if (this.wtapTicks <= 0) {
      this.controls.forward = true
      this.controls.sprint = true
    }

    // 横移動(プレイヤーとの戦いのみ。Mobには不要)
    // (人の指のように、左・右・まっすぐを 0.3〜1秒ずつランダムに切り替える。前はずっと横へ動き続けて、相手のまわりを回り続けていた)
    if (isPlayer && process.env.STRAFE === 'old') {
      // 前の横移動(ずっと横へ。1tick に3%で向きを変える)
      if (Math.random() < 0.03 || !this.strafeDir) this.strafeDir = this.strafeDir ? -this.strafeDir : 1
      if (this.strafeDir < 0) this.controls.left = true
      else this.controls.right = true
      if (this.body.collidedHorizontally) this.strafeDir *= -1
    } else if (isPlayer) {
      if (!this.strafeUntil || this.ticks >= this.strafeUntil) {
        const r = Math.random()
        this.strafeDir = r < 0.45 ? -1 : r < 0.9 ? 1 : 0
        this.strafeUntil = this.ticks + Math.floor(random(10, 30))
      }
      if (this.strafeDir < 0) this.controls.left = true
      else if (this.strafeDir > 0) this.controls.right = true

      // 横が壁なら逆へ
      if (this.body.collidedHorizontally && this.strafeDir) this.strafeDir *= -1
    }

    // 段差や水
    if (this.body.collidedHorizontally && this.body.onGround) this.controls.jump = true
    if (this.body.headInWater || (this.body.inWater && this.body.collidedHorizontally)) this.controls.jump = true

    // クリティカル: 攻撃できる少し前にジャンプして、落ちながら殴る
    const heldName = this.inventory.name(this.inventory.held())
    if (heldName === 'end_crystal' || heldName === 'obsidian') this.inventory.holdBestWeapon()
    const untilAttack = this.lastAttack + ATTACK_INTERVAL - Date.now()

    if (
      this.body.onGround &&
      !this.body.inWater &&
      untilAttack > 150 && untilAttack < 400 &&
      reach < (lv ? lv.reach : ATTACK_REACH) + 0.4 &&
      // (人っぽいとき・練習 bot の強さがあるときは、攻撃の間に1回だけくじを引く。毎 tick 引くとほぼ必ず跳ぶ)
      (lv ? this.critRollFor !== this.lastAttack && (this.critRollFor = this.lastAttack, Math.random() < lv.crit) : this.humanPvp() ? this.critRollFor !== this.lastAttack && (this.critRollFor = this.lastAttack, Math.random() < HUMAN_CRIT) : Math.random() < CRIT_CHANCE)
    ) {
      this.controls.jump = true
      this.critJump = true
    }

    // ジャンプ中で上昇中なら、落下に入るまで待つ
    if (this.critJump && !this.body.onGround && this.body.vel.y > -0.05 && untilAttack < 200) {
      return
    }

    this.attackIfReady(target, reach)
  }

  // エンドクリスタルで攻撃する(src/core/cpvp.js に委譲)。何かしたら true
  crystalAttack(target) {
    return this.cpvp.step(target)
  }

  // プレイヤーをブロックで囲んで、頭の所に溶岩と水を交互に流す。何かしたら true
  trapPlayer(target) {
    const inv = this.inventory
    const skills = this.survival.skills
    const hasLiquid = inv.count('lava_bucket') > 0 || inv.count('water_bucket') > 0
    if (!hasLiquid || this.health <= 8) return false
    const distance = distance3(target.pos, this.pos)
    if (distance > 5 || distance < 1.5) return false
    if (skills.job || this.ticks - (this.lastTrapTick || 0) < 4) return !!skills.job

    const tx = Math.floor(target.pos.x)
    const ty = Math.floor(target.pos.y + 0.01)
    const tz = Math.floor(target.pos.z)
    const SIDES = [[1, 0, 4], [-1, 0, 5], [0, 1, 2], [0, -1, 3]] // [dx, dz, 相手の方を向く面]
    const eye = this.eyePos()
    const reachable = p => distance3(eye, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }) <= 4.5

    // 1. 囲う(四方の足と頭の高さ)。自分がいるマスは空ける
    if (skills.hasBuildingBlocks()) {
      for (const dy of [0, 1]) {
        for (const [dx, dz] of SIDES) {
          const cell = { x: tx + dx, y: ty + dy, z: tz + dz }
          if (!skills.isAir(cell) || skills.overlapsBody(cell) || !reachable(cell)) continue
          const result = skills.placeAt(cell, skills.buildingBlock())
          if (result === false) continue
          this.lastTrapTick = this.ticks
          if (result && !this.trapping) {
            console.log('🧱 プレイヤーを囲む →', target.name)
            this.trapping = target.id
          }
          return true
        }
      }
    }

    // 2. 囲めたら、頭の所に流す(囲いの頭の高さのブロックの、相手側の面を使う)
    const wall = SIDES.map(([dx, dz, face]) => ({ x: tx + dx, y: ty + 1, z: tz + dz, face }))
      .find(p => skills.isSolid(p) && reachable(p))
    if (!wall) return false
    const head = { x: tx, y: ty + 1, z: tz }
    const headBlock = this.world.getBlock(head.x, head.y, head.z)?.name || ''

    // 交互に: 溶岩 → 水 → (水をすくい直す) → 溶岩 ...
    let bucket = null
    if (/water/.test(headBlock) && inv.count('bucket') > 0) bucket = 'bucket' // 水をすくう
    else if (!/lava/.test(headBlock) && this.lastLiquid !== 'lava' && inv.count('lava_bucket') > 0) bucket = 'lava_bucket'
    else if (inv.count('water_bucket') > 0) bucket = 'water_bucket'
    if (!bucket) return false

    const slot = inv.find(bucket)
    if (!inv.hold(slot)) return true
    const point = {
      x: wall.x + 0.5 - SIDES.find(s => s[2] === wall.face)[0] * 0.5,
      y: wall.y + 0.5,
      z: wall.z + 0.5 - SIDES.find(s => s[2] === wall.face)[1] * 0.5
    }
    if (bucket === 'bucket') {
      // すくうときは水そのものを狙う
      if (!skills.aimAt({ x: head.x + 0.5, y: head.y + 0.5, z: head.z + 0.5 })) return true
    } else if (!skills.aimAt(point)) return true
    skills.clickBlock(wall, wall.face, { x: point.x - wall.x, y: 0.5, z: point.z - wall.z })
    if (bucket === 'bucket') inv.useHeldItem(eye)
    this.lastLiquid = bucket === 'lava_bucket' ? 'lava' : bucket === 'water_bucket' ? 'water' : this.lastLiquid
    this.lastTrapTick = this.ticks
    console.log(`🪣 ${bucket === 'lava_bucket' ? '溶岩' : bucket === 'water_bucket' ? '水' : '水をすくう'} → ${target.name}`)
    return true
  }

  // リスポーンアンカーで攻撃する(オーバーワールドで充電したアンカーを使うと爆発する)
  //  1. 相手の隣にアンカーを置く  2. グロウストーンで充電  3. 別の物を持って使う → 爆発
  anchorAttack(target) {
    const inv = this.inventory
    const skills = this.survival.skills
    const a = this.anchor
    const skip = why => {
      if (process.env.DEBUG && this.ticks - (this.anchorWhyTick || 0) >= 40) { this.anchorWhyTick = this.ticks; console.log(`[debug] アンカーを使わない: ${why}`) }
      return false
    }
    if (!a && (inv.count('respawn_anchor') === 0 || inv.count('glowstone') === 0)) return skip('アンカーかグロウストーンがない')
    // 体力が少ないときはやめる(自分も巻き込まれる)。ただし左手にトーテムがあれば続ける
    if (this.health <= 10 && inv.name(inv.offhand) !== 'totem_of_undying') return skip(`体力 ${this.health.toFixed(0)}`)
    const distance = distance3(target.pos, this.pos)
    if (!a && (distance > 6 || distance < 1.5)) return skip(`距離 ${distance.toFixed(1)}`)
    if (this.ticks - (this.lastAnchorTick || 0) < 4) return !!a

    const eye = this.eyePos()
    const reachable = p => distance3(eye, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }) <= 4.5

    // 置いたアンカーを充電して爆発させる
    if (a) {
      const name = this.world.getBlock(a.x, a.y, a.z)?.name
      if (!/(^|:)respawn_anchor$/.test(name || '') || !reachable(a) || this.ticks - a.tick > 100) {
        this.anchor = null
        return false
      }
      const top = { x: a.x + 0.5, y: a.y + 1, z: a.z + 0.5 }
      if (a.phase === 'charge') {
        const slot = inv.find('glowstone')
        if (slot < 0) { this.anchor = null; return false }
        if (!inv.hold(slot)) return true
        if (!skills.aimAt(top)) return true
        skills.clickBlock(a, 1, { x: 0.5, y: 1, z: 0.5 })
        a.phase = 'detonate'
      } else {
        // グロウストーン以外を持って使う(剣を持つ)
        if (inv.name(inv.held()) === 'glowstone') {
          inv.holdBestWeapon()
          return true
        }
        if (!skills.aimAt(top)) return true
        skills.clickBlock(a, 1, { x: 0.5, y: 1, z: 0.5 })
        console.log('💥 アンカーを爆発させた →', target.name)
        this.anchor = null
      }
      this.lastAnchorTick = this.ticks
      return true
    }

    // 相手の隣(自分から2.5以上離れた所)にアンカーを置く
    if (skills.job) return skip('ほかの作業中')
    const tx = Math.floor(target.pos.x)
    const ty = Math.floor(target.pos.y + 0.01)
    const tz = Math.floor(target.pos.z)
    const cells = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) cells.push({ x: tx + dx, y: ty, z: tz + dz })
    cells.sort((p, q) => distance3(q, this.pos) - distance3(p, this.pos))
    for (const cell of cells) {
      if (!skills.isAir(cell) || !skills.isSolid({ x: cell.x, y: cell.y - 1, z: cell.z })) continue
      if (!reachable(cell) || distance3(cell, this.pos) < 2.5 || skills.overlapsBody(cell)) continue
      const result = skills.placeAt(cell, 'respawn_anchor')
      if (result === false) continue
      if (result) result.then(ok => { if (ok) { console.log(`⚓ アンカーを置いた(${cell.x}, ${cell.y}, ${cell.z})`); this.anchor = { ...cell, phase: 'charge', tick: this.ticks } } })
      this.lastAnchorTick = this.ticks
      return true
    }
    return skip('置ける所がない')
  }

  // エンダーパールを target(エンティティか位置)に向けて投げる角度(放物線)
  pearlPitch(to) {
    const eye = this.eyePos()
    const d = Math.hypot(to.x - eye.x, to.z - eye.z)
    const dy = to.y - eye.y
    const v = 1.5
    const g = 0.03
    const k = g * d * d / (2 * v * v)
    const disc = d * d - 4 * k * (k + dy)
    if (disc < 0) return null // 届かない
    const tan = (d - Math.sqrt(disc)) / (2 * k)
    return -Math.atan(tan) * 180 / Math.PI
  }

  // パールを投げる(向きを合わせてから)。投げたら true
  throwPearl(to) {
    const inv = this.inventory
    const slot = inv.find('ender_pearl')
    if (slot < 0 || this.ticks - (this.lastPearlTick || -1000) < 40) return false
    const pitch = this.pearlPitch(to)
    if (pitch === null) return false
    if (!inv.hold(slot)) return true
    this.wantYaw = yawTo(this.eyePos(), to)
    this.wantPitch = pitch
    const ok = Math.abs(wrapDegrees(this.wantYaw - this.sentYaw)) < 4 && Math.abs(this.wantPitch - this.sentPitch) < 4
    if (!ok) return true
    inv.useHeldItem(this.eyePos())
    this.lastPearlTick = this.ticks
    console.log('🟣 エンダーパールを投げた')
    return true
  }

  // 釣り竿を投げて(相手に当たると少しノックバックして、こちらへ向く)、0.35秒後に引き戻す。3秒に1回まで
  rodStep(target) {
    const inv = this.inventory
    if (this.rod) {
      this.lookAt(target, 0.6)
      if (this.ticks - this.rod.at < 7) return true
      inv.useHeldItem(this.eyePos()) // 引き戻す
      this.rod = null
      inv.holdBestWeapon()
      return false
    }
    const d = distance3(target.pos, this.pos)
    if (d < 3.5 || d > 7 || this.ticks - (this.lastRodTick || -1000) < 60 || !this.canSee(target)) return false
    const slot = inv.find('fishing_rod')
    if (slot < 0 || inv.isBusy()) return false
    if (!inv.hold(slot)) return true
    const eye = { x: target.pos.x, y: target.pos.y + 1.4, z: target.pos.z }
    this.wantYaw = yawTo(this.eyePos(), eye)
    this.wantPitch = pitchTo(this.eyePos(), eye) - 4 // 浮きは少し落ちるので、少し上を狙う
    if (Math.abs(wrapDegrees(this.wantYaw - this.sentYaw)) > 5 || Math.abs(this.wantPitch - this.sentPitch) > 5) return true
    inv.useHeldItem(this.eyePos())
    this.rod = { at: this.ticks }
    this.lastRodTick = this.ticks
    console.log(`🎣 ${target.name} に釣り竿を投げた`)
    return true
  }

  // 遠くて歩いて行けない相手に、パールで近づく
  pearlToward(target) {
    if (this.inventory.count('ender_pearl') === 0) return false
    const distance = distance3(target.pos, this.pos)
    if (distance < 10 || distance > 30) return false
    if (this.pathfinder.find(this.pos, target.pos, { maxNodes: 800, range: 2 }).complete) return false
    return this.throwPearl({ x: target.pos.x, y: target.pos.y, z: target.pos.z })
  }

  attackIfReady(target, reach) {
    const now = Date.now()
    const human = this.humanPvp()
    // 人っぽいときは、次に殴るまでの間と届く距離を、殴るたびに決め直す
    if (human && this.humanAttackFor !== this.lastAttack) {
      this.humanAttackFor = this.lastAttack
      this.humanInterval = ATTACK_INTERVAL + random(0, 200)
      this.humanReach = random(2.8, 3.0)
    }
    // 練習 bot の強さ: 殴る間を、殴るたびに決め直す
    const lv = this.pvpLevelInfo()
    if (lv?.name === 'dummy') return
    if (lv && this.levelAttackFor !== this.lastAttack) {
      this.levelAttackFor = this.lastAttack
      this.levelInterval = random(lv.interval[0], lv.interval[1])
    }
    // 落ちながらのメイスの一撃(スマッシュ、1.5ブロック以上落ちている): 届いた瞬間に殴る。
    // (高さの追加ダメージはクールダウンで減らないので待たない。落ちてきて手が届くのは最後の数 tick だけで、待つと逃していた)
    const smash = this.inventory.name(this.inventory.held()) === 'mace' && !this.body.onGround && (this.body.fallDistance || 0) >= 1.5
    if (!smash && now - this.lastAttack < (lv ? this.levelInterval : human ? this.humanInterval : ATTACK_INTERVAL)) return
    if (smash && now - this.lastAttack < 450) return // (相手の無敵時間より短く連打しない)
    // Java 版のサーバーでは、持っている武器のクールダウンをためきってから殴る(持ち替えてからも)
    if (!smash && this.inventory.stripStackIds && process.env.JAVA_COOLDOWN !== '0') {
      const cd = javaCooldownMs(this.inventory.name(this.inventory.held()) || '') * 0.95
      if (now - this.lastAttack < cd || now - (this.inventory.selectedAt || 0) < cd) return
    }
    if (target.deadAt && now - target.deadAt < 3000) return
    // 相手が殴られたばかり(無敵時間 10 tick = 0.5秒)のうちは殴らない(当たっても無効か、ダメージが減る)。
    // 殴られた合図は少し遅れて届き、こちらの攻撃もサーバーに少し遅れて着くので、合図から 0.5秒待てば足りる
    // (仲間と一緒に殴るとき・相手が火や落下で傷ついたときに、無敵時間の中へ空振りしていた)
    if (!smash && target.lastHurt && now - target.lastHurt < INVULNERABLE_WAIT) return
    // DEBUG: 殴れなかった理由を数えて、10秒ごとに出す
    const why = this.attackWhy ||= { far: 0, aim: 0, wall: 0, ok: 0, at: now }
    if (process.env.DEBUG && now - why.at > 10000) {
      console.log(`[debug] 殴れなかった理由 遠い=${why.far} 狙いがずれ=${why.aim} 壁=${why.wall} 殴った=${why.ok}`)
      this.attackWhy = { far: 0, aim: 0, wall: 0, ok: 0, at: now }
    }
    // 自分が移された後は、相手の新しい位置が届くまで殴らない(ロビーに戻された後、古い位置のまま距離0で殴っていた)
    if (this.movedAt && now - this.movedAt < 3000 && (target.lastUpdate || 0) < this.movedAt) return
    if (reach > (lv ? lv.reach : human ? this.humanReach : ATTACK_REACH)) return void why.far++

    // 公式BDSは、相手の方を向いていない攻撃を無効にする
    // (サーバーに最後に送った向きで判定されるので、それで確かめる)
    // 人っぽいときは、視線(最後に送った向き)が相手の体に当たっているときだけ
    // Java 版のサーバー(GrimAC など)も、視線が相手の当たり判定を通っているかを見るので、同じく視線で確かめる
    // (向きの角度だけで決めていて、近くでジャンプしながら殴ると視線が体から外れ、空振りになっていた)
    const rayCheck = human || (this.javaServer && process.env.JAVA_RAY !== '0')
    if (rayCheck ? !this.lookRayHits(target, reach + 0.5) : !this.isFacing(target)) return void why.aim++
    if (!this.canSee(target)) return void why.wall++
    why.ok++

    // 人っぽいときは、ときどき空振りする(腕は振るが当てない)
    if (lv ? Math.random() < lv.miss : human && Math.random() < 0.05) {
      this.lastAttack = now
      this.swingArm()
      return
    }

    const crit = !this.body.onGround && this.body.vel.y < 0 && !this.body.inWater

    this.lastAttack = now
    this.critJump = false

    this.swingArm()
    this.sendAttack(target)

    // ここまで来たら(届く・向いている・見えている)当たる。
    // 走りながら当てると、サーバーは自分の速さを0.6倍にして、ダッシュを止める(バニラと同じ)。
    // 合わせないと、こちらだけ走っているつもりで速く動き、何度も位置を戻される。
    // Wタップ: 一瞬ダッシュを止めて、次の攻撃でまたダッシュのノックバックを出す
    // (相手が光った知らせ(hurt_animation)で確かめると、0.7秒くらい遅れて届くので使えない)
    if (this.wasSprinting) {
      this.body.vel.x *= 0.6
      this.body.vel.z *= 0.6
      this.wasSprinting = false
      this.wtapTicks = 2
    }

    if (target.name === 'creeper') this.retreatTicks = 20

    console.log(
      crit ? '💥 CRIT' : '⚔️ ATTACK',
      target.name,
      'reach=' + reach.toFixed(2),
      'hp=' + this.health.toFixed(0),
      ...(this.inventory.name(this.inventory.held()) === 'mace' ? ['落下=' + (this.body.fallDistance || 0).toFixed(1)] : [])
    )
  }

  // 目から相手の体(足元・胴・頭のどこか)まで、ブロックに遮られていないか
  canSee(target) {
    const eye = this.eyePos()

    for (const ratio of [0.5, 0.85, 0.15]) {
      const point = { x: target.pos.x, y: target.pos.y + target.height * ratio, z: target.pos.z }
      const distance = distance3(eye, point)
      const steps = Math.max(1, Math.ceil(distance / 0.2))
      let clear = true

      for (let i = 1; i < steps; i++) {
        const t = i / steps
        if (this.world.isSolid(eye.x + (point.x - eye.x) * t, eye.y + (point.y - eye.y) * t, eye.z + (point.z - eye.z) * t)) {
          clear = false
          break
        }
      }

      if (clear) return true
    }

    return false
  }

  // 最後にサーバーへ送った向きが、相手の体の方を向いているか
  isFacing(target) {
    const eye = this.eyePos()
    const center = { x: target.pos.x, y: target.pos.y + target.height * 0.5, z: target.pos.z }
    const dx = center.x - eye.x
    const dy = center.y - eye.y
    const dz = center.z - eye.z
    const length = Math.hypot(dx, dy, dz)
    if (length < 0.5) return true

    const yaw = this.sentYaw * Math.PI / 180
    const pitch = this.sentPitch * Math.PI / 180
    const look = { x: -Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) }

    return (look.x * dx + look.y * dy + look.z * dz) / length > 0.9
  }

  // 最後に送った向きの視線が、相手の当たり判定(少し広げた箱)に当たるか
  lookRayHits(target, maxDist) {
    const eye = this.eyePos()
    const yaw = this.sentYaw * Math.PI / 180
    const pitch = this.sentPitch * Math.PI / 180
    const dir = { x: -Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) }
    const r = (target.width || 0.6) / 2 + 0.1
    const min = { x: target.pos.x - r, y: target.pos.y - 0.1, z: target.pos.z - r }
    const max = { x: target.pos.x + r, y: target.pos.y + (target.height || 1.8) + 0.1, z: target.pos.z + r }
    let near = 0
    let far = maxDist
    for (const k of ['x', 'y', 'z']) {
      if (Math.abs(dir[k]) < 1e-9) {
        if (eye[k] < min[k] || eye[k] > max[k]) return false
        continue
      }
      let t1 = (min[k] - eye[k]) / dir[k]
      let t2 = (max[k] - eye[k]) / dir[k]
      if (t1 > t2) [t1, t2] = [t2, t1]
      near = Math.max(near, t1)
      far = Math.min(far, t2)
      if (near > far) return false
    }
    return true
  }

  // 手で動かす入力を体に伝える(前後左右・ジャンプ・しゃがみ・ダッシュ・向き・叩く・置く/使う・捨てる・持ち替え)
  applyManual(input) {
    this.target = null
    this.path = null
    const inv = this.inventory
    if (input.slot !== null && input.slot !== undefined) inv.select(input.slot)
    // ジャンプを2回で飛ぶ・やめる(クリエイティブ・飛べるときだけ)
    if (input.flyToggle && (this.mayFly || this.isCreative())) {
      this.setFlying(!this.flying)
      this.manualFly = this.flying
    }
    Object.assign(this.controls, {
      forward: input.forward, back: input.back, left: input.left, right: input.right,
      jump: input.jump, sneak: input.sneak, sprint: input.sprint && input.forward
    })
    if (input.yaw !== null) this.yaw = wrapDegrees(input.yaw)
    if (input.pitch !== null) this.pitch = input.pitch
    if (input.attack) {
      // 視線の先 3.5 ブロック以内の相手を殴る(いなければ腕を振るだけ)
      this.swingArm()
      let best = null
      for (const e of this.entities.values()) {
        if (e.id === this.runtimeId || e.type === 'item' || !e.pos) continue
        const d = distance3(e.pos, this.pos)
        if (d > 4.5 || (best && d >= best.d)) continue
        if (this.lookRayHits(e, 3.5)) best = { e, d }
      }
      if (best) this.sendAttack(best.e)
    }

    // 叩く(押しているあいだ): 視線の先に相手がいれば殴る(0.45秒に1回)、いなければ視線の先のブロックを掘る
    const hit = this.raycastBlock(REACH_BLOCKS)
    if (input.mine) {
      const enemy = this.entityInSight(3.5)
      if (enemy) {
        this.stopManualDig()
        if (Date.now() - (this.manualHitAt || 0) > 450) {
          this.manualHitAt = Date.now()
          this.swingArm()
          this.sendAttack(enemy)
        }
      } else if (hit) {
        this.manualDigStep(hit)
      } else {
        // 何もない所: 腕を振る(アドオンの「左クリックで使う」アイテムも、腕を振るのを合図にしている)
        this.stopManualDig()
        if (!this.manualSwingHeld || this.ticks % 5 === 0) this.swingArm()
      }
      this.manualSwingHeld = true
    } else {
      this.manualSwingHeld = false
      this.stopManualDig()
    }

    // 右クリック(押した時に1回): 普通のプレイヤーと同じ順に
    //   1. 視線の先の相手(NPC・村人・防具立て・アドオンの相手など)に「使う」(サーバーのキット選びの NPC もこれ)
    //   2. ブロックを向いていれば、その面に手の物を使う・置く(チェスト・ドアなどは開く)
    //   3. 何もない所なら手の物を使う(食べ物は食べる。弓・クロスボウ・トライデント・盾・望遠鏡は押しているあいだ構える)
    const heldName = inv.name(inv.held()) || ''
    // タップ(Bedrock のタッチ): 照準の先の相手が 敵・動物・プレイヤーなら攻撃、それ以外の相手(NPC・村人・防具立てなど)は話しかける
    if (input.tap) {
      const target = this.entityInSight(3.5)
      const attackable = target && (target.type === 'player' || ['hostile', 'animal'].includes(this.category(target)))
      if (attackable) {
        this.swingArm()
        this.sendAttack(target)
      } else {
        input.use = true
      }
    }
    if (input.use && !this.eating) {
      const target = this.entityInSight(3.5)
      if (target && target.type !== 'item') {
        this.interactEntity(target)
      } else if (FOODS[heldName] !== undefined && (!hit || !/chest|barrel|door|furnace|table|bed|lever|button/.test(hit.name))) {
        inv.useHeldItem(this.eyePos())
        this.startUsingItem = true
        this.eating = { since: this.ticks, slot: inv.selected, manual: true }
      } else if (hit) {
        this.survival.skills.clickBlock(hit.pos, hit.face, hit.click)
      } else {
        this.swingArm()
        inv.useHeldItem(this.eyePos())
        this.startUsingItem = true
        if (CHARGED_ITEMS.test(heldName)) this.manualUsing = true
      }
    }
    // 構えていた物は、右クリックを離したら放つ(弓を引く・盾を構える など)
    if (this.manualUsing && !input.useHold) {
      this.manualUsing = false
      inv.releaseHeldItem(this.eyePos())
    }
    // 食べている途中(1.6秒で食べ終わる)
    if (this.eating?.manual && this.ticks - this.eating.since >= (inv.stripStackIds ? 42 : 33)) {
      inv.consumeHeldItem(this.eyePos())
      this.eating = null
    }

    if (input.drop) inv.dropSlot(inv.selected, 1)
  }

  // ---------- クリエイティブ ----------

  isCreative() {
    return this.gamemode === 'creative' || this.gamemode === 1 || this.gamemode === 'creative_spectator'
  }

  // サーバーから「できること」が届いた(base の層: 飛べる・飛んでいる・一瞬で壊せる)
  onAbilities(p) {
    const base = (p.abilities || []).find(l => l.type === 'base')
    if (!base) return
    const on = base.enabled || {}
    const before = `${this.mayFly}/${this.instantBuild}`
    this.mayFly = !!on.may_fly
    this.instantBuild = !!on.instant_build
    if (before !== `${this.mayFly}/${this.instantBuild}`) console.log(`🎮 できること: 飛べる=${this.mayFly} 一瞬で壊せる=${this.instantBuild}`)
    if (Number.isFinite(base.fly_speed) && base.fly_speed > 0) this.flySpeed = base.fly_speed
    if (!this.mayFly && this.flying) this.setFlying(false)
  }

  // 飛ぶ・やめる(次の入力で start_flying / stop_flying を送る)
  setFlying(on) {
    if (!!this.flying === !!on) return
    this.flying = !!on
    if (on) this.startFly = true
    else this.stopFly = true
    // 本物のクライアントと同じく、飛ぶ・やめるを request_ability でも頼む(入力の印だけでは、BDS は飛んでいると認めず重力をかけてきた)
    try {
      this.client?.queue('request_ability', { ability: 'flying', value_type: 'bool', bool_value: !!on, float_val: 0 })
    } catch (err) {
      if (process.env.DEBUG) console.log(`[debug] request_ability を送れない: ${err.message}`)
    }
    console.log(on ? '🕊️ 飛ぶ' : '🕊️ 飛ぶのをやめる')
  }

  // 飛んでいるあいだの動き(重力なし。前後左右は向きに合わせて、ジャンプで上・しゃがみで下。着地したらやめる)
  // 本物と同じく慣性がある: 横は毎 tick fly_speed(0.05、ダッシュで2倍)× 0.98 ずつ加速して 0.91 倍に減る
  // (いちばん速くて 0.546 ブロック/tick)。上下は fly_speed × 3 ずつ足して 0.6 倍(いちばん速くて 0.375)
  // (前はいきなり最高速で動いて、止まるのも一瞬だったので、フレンドのワールドで先に進みすぎ、0.5〜0.75 ずつ戻されていた)
  flyStep(c = this.controls, yaw = this.yaw, replay = false) {
    const v = this.body.vel
    const rad = yaw * Math.PI / 180
    const fx = -Math.sin(rad), fz = Math.cos(rad), rx = -fz, rz = fx
    let f = (c.forward ? 1 : 0) - (c.back ? 1 : 0), s = (c.right ? 1 : 0) - (c.left ? 1 : 0)
    const len = Math.hypot(f, s)
    if (len > 1) { f /= len; s /= len }
    const flySpeed = this.flySpeed || 0.05
    const accel = flySpeed * (c.sprint && f > 0 ? 2 : 1) * 0.98
    v.x += (fx * f + rx * s) * accel
    v.z += (fz * f + rz * s) * accel
    v.y += ((c.jump ? 1 : 0) - (c.sneak ? 1 : 0)) * flySpeed * 3
    const want = { ...v }
    const r = physics.move(this.world, this.body.pos, want.x, want.y, want.z)
    if (process.env.DEBUG_FLY) console.log(`[fly] ${replay ? 'やり直し ' : ''}pos=${this.body.pos.x.toFixed(2)},${this.body.pos.y.toFixed(2)} want=${want.x.toFixed(2)},${want.y.toFixed(2)} r=${r.x.toFixed(2)},${r.y.toFixed(2)}`)
    this.body.pos.x += r.x
    this.body.pos.y += r.y
    this.body.pos.z += r.z
    this.body.collidedHorizontally = Math.abs(r.x - want.x) > 1e-6 || Math.abs(r.z - want.z) > 1e-6
    this.body.onGround = want.y < 0 && r.y > want.y + 1e-6
    v.x = Math.abs(r.x - want.x) > 1e-6 ? 0 : v.x * 0.91
    v.z = Math.abs(r.z - want.z) > 1e-6 ? 0 : v.z * 0.91
    v.y = Math.abs(r.y - want.y) > 1e-6 ? 0 : v.y * 0.6
    if (this.body.onGround && !replay) this.setFlying(false)
  }

  // 相手を右クリックする(NPC・村人・防具立てなど)
  interactEntity(entity) {
    this.swingArm()
    console.log(`🖱️ 右クリック: ${entity.name || entity.type}`)
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: BigInt(entity.id),
          action_type: 'interact',
          hotbar_slot: this.inventory.selected,
          held_item: this.inventory.held(),
          player_pos: this.eyePos(),
          click_pos: { x: 0, y: 0, z: 0 }
        }
      }
    })
  }

  // 視線(今の向き)の先にいる、いちばん近い相手(アイテムは除く)
  entityInSight(maxDist) {
    let best = null
    for (const e of this.entities.values()) {
      if (e.id === this.runtimeId || e.type === 'item' || !e.pos) continue
      const d = distance3(e.pos, this.pos)
      if (d > maxDist + 1 || (best && d >= best.d)) continue
      if (this.lookRayHits(e, maxDist)) best = { e, d }
    }
    return best?.e || null
  }

  // 視線(今の向き)の先の最初のブロック(空気・水・溶岩は通り抜ける)。マス目を1つずつたどる
  // → { pos, face(0 下・1 上・2 北・3 南・4 西・5 東), click(面の上の当たった点), name } / null
  raycastBlock(maxDist) {
    const eye = this.eyePos()
    const yaw = this.yaw * Math.PI / 180
    const pitch = this.pitch * Math.PI / 180
    const dir = { x: -Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) }
    const pos = { x: Math.floor(eye.x), y: Math.floor(eye.y), z: Math.floor(eye.z) }
    const step = {}, tMax = {}, tDelta = {}
    for (const k of ['x', 'y', 'z']) {
      step[k] = dir[k] > 0 ? 1 : -1
      tDelta[k] = dir[k] === 0 ? Infinity : Math.abs(1 / dir[k])
      const edge = dir[k] > 0 ? pos[k] + 1 - eye[k] : eye[k] - pos[k]
      tMax[k] = dir[k] === 0 ? Infinity : edge * tDelta[k]
    }
    // 入った面: x に進んだら西/東、y なら下/上、z なら北/南(進んだ向きの反対の面)
    const FACE = { x: [5, 4], y: [1, 0], z: [3, 2] }
    let face = -1
    let t = 0
    while (t <= maxDist) {
      const block = this.world.getBlock(pos.x, pos.y, pos.z)
      if (block === null) return null // まだ届いていない所
      if (face >= 0 && block.name !== 'air' && !/^(cave_air|void_air)$|water|lava|bubble_column/.test(block.name)) {
        const point = { x: eye.x + dir.x * t, y: eye.y + dir.y * t, z: eye.z + dir.z * t }
        return { pos: { ...pos }, face, name: block.name, click: { x: point.x - pos.x, y: point.y - pos.y, z: point.z - pos.z } }
      }
      const axis = tMax.x < tMax.y ? (tMax.x < tMax.z ? 'x' : 'z') : (tMax.y < tMax.z ? 'y' : 'z')
      t = tMax[axis]
      tMax[axis] += tDelta[axis]
      pos[axis] += step[axis]
      face = FACE[axis][step[axis] > 0 ? 1 : 0]
    }
    return null
  }

  // 手で掘る: 同じブロックを叩き続けているあいだ進め、ちがうブロックになったらやめて掘り直す
  manualDigStep(hit) {
    const key = `${hit.pos.x},${hit.pos.y},${hit.pos.z}`
    const d = this.manualDig
    if (!d || d.key !== key || d.ticks > d.need + 12) {
      this.stopManualDig()
      // (クリエイティブは一瞬で壊せる)
      const need = this.isCreative() || this.instantBuild ? 1 : this.survival.skills.breakTicks(hit.name) + 1
      if (!isFinite(need)) return // 壊せない(岩盤など)
      this.manualDig = { key, pos: hit.pos, face: hit.face, ticks: 0, need }
      this.blockActions.push({ action: 'start_break', position: hit.pos, face: hit.face })
      this.survival.skills.legacyBreak('start_break', hit.pos, hit.face)
      this.swingArm()
      return
    }
    d.ticks++
    if (d.ticks % 4 === 0) this.swingArm()
    if (d.ticks <= d.need) this.blockActions.push({ action: d.ticks >= d.need ? 'predict_break' : 'continue_break', position: d.pos, face: d.face })
    if (d.ticks === d.need) this.survival.skills.legacyBreak('break', d.pos, d.face)
  }

  stopManualDig() {
    if (!this.manualDig) return
    this.blockActions.push({ action: 'abort_break', position: this.manualDig.pos, face: this.manualDig.face })
    this.manualDig = null
  }

  swingArm() {
    this.client.queue('animate', {
      action_id: 'swing_arm',
      runtime_entity_id: BigInt(this.runtimeId),
      data: 0,
      has_swing_source: false
    })
  }

  sendAttack(target) {
    target.hitByMeAt = Date.now() // !pvp で「倒した」を数えるため
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: BigInt(target.id),
          action_type: 'attack',
          hotbar_slot: this.inventory.selected,
          held_item: this.inventory.held(),
          player_pos: this.eyePos(),
          click_pos: { x: 0, y: 0, z: 0 }
        }
      }
    })
  }

  // 逃げる: 相手と反対方向へ
  flee(threat, { fightBack = true } = {}) {
    const away = yawTo(threat.pos, this.pos) * Math.PI / 180

    // 体力が少なく相手が近いときは、パールで相手と反対の方向へ逃げる
    if (this.health <= 8 && distance3(threat.pos, this.pos) < 6 && this.inventory.count('ender_pearl') > 0) {
      const spot = { x: this.pos.x - Math.sin(away) * 20, y: this.pos.y, z: this.pos.z + Math.cos(away) * 20 }
      const ground = this.pathfinder.groundOf(spot)
      if (this.throwPearl({ x: spot.x, y: ground.y, z: spot.z })) return
    }
    // 逃げる先: 相手と反対の方から、斜め・横の順に、水でも崖でもない地面がある所を選ぶ
    // (選んだ先は2秒使い回す。毎tick選び直すと、そのたびに道を探し直して重くなる)
    const now = Date.now()
    const kept = this.fleeGoal
    let goal = kept && now < kept.until && horizontalDistance(kept, this.pos) > 2 && horizontalDistance(kept, threat.pos) > 8 ? kept : null
    if (!goal) this.fleeGoal = null
    for (const turn of goal ? [] : [0, 45, -45, 90, -90]) {
      const a = away + turn * Math.PI / 180
      const x = this.pos.x - Math.sin(a) * 12
      const z = this.pos.z + Math.cos(a) * 12
      const y = this.safeGroundY(x, z, this.pos.y)
      if (y !== null) { goal = this.fleeGoal = { x, y, z, until: now + 2000 }; break }
    }

    if (!goal || !this.navigate(goal, { sprint: true, range: 3 })) {
      // 逃げ道がないなら戦う(戦わない相手なら、その場で待つ。やみくもに走ると水や崖に落ちる)
      if (fightBack) this.fight(threat)
      else this.lookAt(threat, 0.6)
    }
  }

  // (x, z) の、高さ near の上下3ブロックにある、水・溶岩でない立てる地面の高さ(なければ null)
  safeGroundY(x, z, near) {
    const bx = Math.floor(x)
    const bz = Math.floor(z)
    const y0 = Math.floor(near + 0.01)
    for (const y of [y0, y0 + 1, y0 - 1, y0 + 2, y0 - 2, y0 + 3, y0 - 3]) {
      if (!this.pathfinder.standable(bx, y, bz)) continue
      const feet = this.world.getBlock(bx, y, bz)?.name || ''
      const below = this.world.getBlock(bx, y - 1, bz)?.name || ''
      if (/water|lava/.test(feet) || /water|lava/.test(below)) continue
      return y
    }
    return null
  }

  // ==========================================================
  // 食事
  // ==========================================================

  shouldEat(threat) {
    if (this.inventory.isBusy()) return false

    // プレイヤーと戦う前(相手がまだ11〜20ブロック先): 先に金リンゴ(衝撃吸収と再生)。効き目が切れる20秒ごと
    // (食べるのに1.6秒かかる。走ってくる相手はその間に9ブロックくらい来るので、それより遠いときだけ)
    const away = threat ? horizontalDistance(threat.pos, this.pos) : Infinity
    if (threat && threat.type === 'player' && away > 11 && away < 20 && Date.now() - (this.gappleAt || 0) > 20000 && this.inventory.find('golden_apple') >= 0) return true
    // 戦っていて体力が減ってきたら、金リンゴ(とても危ないときはエンチャント金リンゴ)。
    // 殴り合いの最中(3ブロック以内)に食べると、その間ずっと殴られるので、体力8以下のときだけ
    if (threat && threat.type === 'player' && this.health <= 14 && (away > 3 || this.health <= 8) && this.goldenApple() >= 0) return true

    // ピンチなら金リンゴ
    if (this.health <= FLEE_HEALTH && this.inventory.findFood({ urgent: true }) >= 0) return true

    // 満腹度が20だと食べられない(金リンゴ以外)
    if (this.hunger >= 20) return false
    if (this.inventory.findFood() < 0) return false

    // ふつうの食べ物は、すぐには回復しない(満腹度が戻るだけ)のに1.6秒かかる。プレイヤーが近いときは食べない
    if (threat && threat.type === 'player' && away < 10) return false
    if (this.health <= EAT_HEALTH) return true
    if (!threat && this.hunger <= EAT_HUNGER) return true

    return false
  }

  // ポーション。何かしたら true
  //  ・スプラッシュポーション: 体力 10 以下で、真下を向いて投げる(足もとに割れて自分にかかる)。1.2秒に1本まで
  //  ・飲むポーション: プレイヤーと戦っていて 8 ブロック以上離れている間に、1本ずつ飲む(1.6秒。食べるのと同じ流れ)
  //  (中身(回復・スピードなど)は見分けていない。Duel のキットのポーションは、ふつう回復・強化なので)
  potionStep(threat) {
    const inv = this.inventory
    const now = Date.now()
    // 投げている途中: 下を向けたら投げて、武器に持ち替える
    if (this.splashing) {
      this.mode = 'potion'
      this.wantPitch = 90
      if (this.sentPitch > 75) {
        inv.useHeldItem(this.eyePos())
        console.log(`🧪 ${this.splashWhy || ''}のスプラッシュポーションを足もとに投げた(体力 ${this.health.toFixed(0)})`)
        this.splashing = null
        this.splashAt = now
        setTimeout(() => this.inventory.holdBestWeapon(), 150)
      } else if (now - this.splashing > 1500) this.splashing = null
      return true
    }
    if (this.eating || this.dead) return false
    // 統合版のポーションの番号(metadata): 21・22 = 回復、14・15・16 = スピード、31・32・33 = 力、12・13 = 耐火
    // (npot のキットは 力 II(33)・スピード II(16)・回復 II(22)。種類を見ずに投げて、体力が減っても力とスピードばかり投げていた)
    const splashOf = ids => inv.slots.findIndex(it => it.network_id && /splash_potion/.test(inv.name(it) || '') && ids.includes(it.metadata))
    const heals = inv.slots.filter(it => it.network_id && /splash_potion/.test(inv.name(it) || '') && [21, 22].includes(it.metadata)).length
    // 回復: たくさん持っている(4本以上)なら早めに(体力13)、少なければ体力10で
    const heal = splashOf([21, 22])
    const throwSplash = (slot, why) => {
      if (!inv.hold(slot)) return true
      this.splashing = now
      this.splashWhy = why
      this.wantPitch = 90
      this.mode = 'potion'
      return true
    }
    if (heal >= 0 && this.health <= (heals >= 4 ? 13 : 10) && now - (this.splashAt || 0) > 1200) return throwSplash(heal, '回復')
    // 強化(スピード・力・耐火): プレイヤーと戦っている間、種類ごとに90秒に1回(戦いの始めにまず投げる)
    if (threat && threat.type === 'player' && now - (this.splashAt || 0) > 1200) {
      this.buffAt ||= {}
      for (const [kind, ids] of [['スピード', [14, 15, 16]], ['力', [31, 32, 33]], ['耐火', [12, 13]]]) {
        if (now - (this.buffAt[kind] || 0) < 90000) continue
        const slot = splashOf(ids)
        if (slot < 0) continue
        this.buffAt[kind] = now
        return throwSplash(slot, kind)
      }
    }
    // 飲む: 戦っている(FFA の会場・Duel の試合中も)とき、殴り合っていない(相手が4ブロックより遠い)間に、
    // 種類(番号)ごとに3分に1回(ソードキットのスピード・力のポーション)。前は8ブロック以上離れたときだけで、ほとんど飲めなかった
    const fighting = (threat && threat.type === 'player') || this.ffaFighting?.() || this.duel?.phase === 'fight'
    this.drankKinds ||= new Map()
    const drinkable = it => it.network_id && inv.name(it) === 'potion' && it.metadata !== 0
    // 回復(21・22)は、体力が減ったら飲む(体力12以下。8以下なら相手が近くても、下がりながら飲む)
    // (前は回復も種類ごとに3分に1回で、体力が減っても飲まずにやられていた)
    const healDrink = inv.slots.findIndex(it => drinkable(it) && [21, 22].includes(it.metadata))
    const far = !threat || distance3(threat.pos, this.pos) > 3
    let potion = -1
    if (healDrink >= 0 && (this.health <= 8 || (this.health <= 12 && far))) potion = healDrink
    // 強化(力・スピードなど)は、種類ごとに効き目が切れる90秒に1回。殴り合っていない(相手が4ブロックより遠い)間に
    else if (fighting && (!threat || distance3(threat.pos, this.pos) > 4)) {
      potion = inv.slots.findIndex(it => drinkable(it) && ![21, 22].includes(it.metadata) && now - (this.drankKinds.get(it.metadata) || 0) > 90000)
    }
    if (potion >= 0 && now - (this.drankAt || 0) > 3000) {
      if (!inv.hold(potion)) return true
      console.log(`🧪 ポーションを飲む(番号 ${inv.slots[inv.selected]?.metadata}、体力 ${this.health.toFixed(0)}、残り ${inv.slots[inv.selected]?.count})`)
      this.startUsingItem = true // (Geyser のサーバーは、使い始めの印がないと飲み始めにならない)
      this.drankKinds.set(inv.slots[inv.selected]?.metadata, now)
      this.drankAt = now
      inv.useHeldItem(this.eyePos())
      this.eating = { since: this.ticks, slot: inv.selected }
      this.mode = 'eating'
      return true
    }
    return false
  }

  // 今食べるべき金リンゴのスロット(なければ -1)
  // 体力8以下はエンチャント金リンゴを優先、それ以外は普通の金リンゴを優先(貴重なので)
  goldenApple() {
    const inv = this.inventory
    const normal = inv.find('golden_apple')
    const enchanted = inv.find('enchanted_golden_apple')
    if (this.health <= 8) return enchanted >= 0 ? enchanted : normal
    return normal >= 0 ? normal : (this.health <= 10 ? enchanted : -1)
  }

  startEating() {
    // スプラッシュポーションがあって、相手(プレイヤー)が8ブロック以内なら食べない(1.6秒止まって殴られていた。回復はポーションで)
    if (this.inventory.slots.some(it => it.network_id && /splash_potion/.test(this.inventory.name(it) || '') && [21, 22].includes(it.metadata)) && this.target?.type === 'player' && distance3(this.target.pos, this.pos) < 8) return
    const urgent = this.health <= FLEE_HEALTH
    const fightingPlayer = this.target && this.target.type === 'player'
    const apple = urgent || fightingPlayer ? (this.health <= 14 || urgent ? this.goldenApple() : this.inventory.find('golden_apple')) : -1
    const slot = apple >= 0 ? apple : this.inventory.findFood({ urgent })
    if (slot < 0) return

    // ホットバーに持ってくる途中なら次のtickで
    if (!this.inventory.hold(slot)) return

    console.log('🍖 食べる:', this.inventory.name(this.inventory.held()))
    if (/golden_apple/.test(this.inventory.name(this.inventory.held()) || '')) this.gappleAt = Date.now()

    this.inventory.useHeldItem(this.eyePos())
    this.startUsingItem = true // (入力に「アイテムを使い始めた」の印を付ける。Geyser のサーバーでは、ないと食べ始めにならなかった)
    this.eating = { since: this.ticks, slot: this.inventory.selected }
  }

  continueEating(threat) {
    // 食べている間は相手から下がる
    if (threat) {
      this.lookAt(threat, 0.6)
      if (horizontalDistance(threat.pos, this.pos) < 6) {
        this.moveToward(yawTo(threat.pos, this.pos), { sprint: false })
      }
    }

    const eaten = this.ticks - this.eating.since

    // 32tick(1.6秒)で食べ終わる。Java 版(Geyser)のサーバーは、通信の遅れの分も待ってから手を離す
    // (33tick で離していて、サーバーではまだ食べている途中で取り消され、金リンゴを49回食べようとして1個も減らなかった)
    if (eaten >= (this.inventory.stripStackIds ? 42 : 33)) {
      this.inventory.consumeHeldItem(this.eyePos())
      this.eating = null
      this.inventory.holdBestWeapon()
    }
  }

  // ==========================================================
  // 移動
  // ==========================================================

  // 目的地へ向かう。行けなければ false
  navigate(goal, { sprint = true, range = 1.5, lookTarget = null, parkour = true } = {}) {
    // 遠くへはエリトラで飛ぶ(サーバーに滑空を認めてもらえず、位置を戻されるので、今は FLY=1 のときだけ)
    if (process.env.FLY && this.fly(goal)) return true

    const straight = horizontalDistance(goal, this.pos) < 16 && this.pathfinder.canWalkStraight(this.pos, goal)

    let waypoint = goal

    if (!straight) {
      const needNewPath =
        !this.path ||
        this.ticks - this.path.createdAt > 20 ||
        horizontalDistance(this.path.goal, goal) > 2 ||
        this.path.index >= this.path.nodes.length

      if (needNewPath) {
        // 道が見つからなかった目的地は、1秒は探し直さない
        // (見つからないたびに毎tick 3000マス探し直していて、とても重く、動きがカクカクになっていた)
        const fail = this.pathFail
        if (fail && this.ticks - fail.tick < 20 && horizontalDistance(fail.goal, goal) <= 2 && Math.abs(fail.goal.y - goal.y) <= 2) {
          this.path = null
          return false
        }
        // (お腹が減って走れない(6以下)と遠くへ跳べないので、穴を跳んで越える道は使わない。PARKOUR=0 でいつも使わない)
        // (ぶらぶら歩き(wander)では跳ばない)
        this.pathfinder.parkour = parkour && process.env.PARKOUR !== '0' && this.hunger > 6
        const result = this.pathfinder.find(this.pos, goal, { maxNodes: 3000, range })

        if (result.path.length === 0 && !result.complete) {
          this.pathFail = { goal: { ...goal }, tick: this.ticks }
          this.path = null
          return false
        }
        this.pathFail = null

        this.path = { nodes: result.path, index: 0, goal: { ...goal }, createdAt: this.ticks }
      }

      // 次の地点に着いたら、その先へ
      let node = this.path.nodes[this.path.index]
      while (node && horizontalDistance(node, this.pos) < 0.45 && Math.abs(node.y - this.pos.y) < 1.2) {
        this.path.index++
        node = this.path.nodes[this.path.index]
      }

      // この先(3地点まで)に穴を跳ぶ所があれば、走りながらの「着地するたびに跳ぶ」は止める(ふちの手前で跳ばない)
      if (this.path.nodes.slice(this.path.index, this.path.index + 3).some(n => n.parkour)) this.noSprintJumpUntil = this.ticks + 3

      // 道の終わりまで来た: まだ目的地でなければ、この tick は目的地へ向かって歩き続ける(次の tick で道を探し直す)
      // (前はここで止まって、道の区切りごとに1 tick 操作が空になり、走るのが切れてはまたついて、サーバーとずれていた)
      if (!node) {
        if (horizontalDistance(goal, this.pos) <= range) return true
        waypoint = goal
      } else {
        waypoint = node
        // 穴を跳んで越える地点(パルクール): 踏み切りのマスの真ん中を通って、向きをそろえて走り、ふちで跳ぶ
        if (node.parkour) {
          // (走りながらの「着地するたびに跳ぶ」は止める。ふちの手前で跳んで、穴に落ちていた)
          this.noSprintJumpUntil = this.ticks + 3
          const from = node.parkour.from
          const along = (this.pos.x - from.x) * Math.sign(node.x - from.x) + (this.pos.z - from.z) * Math.sign(node.z - from.z)
          const side = Math.abs((this.pos.x - from.x) * Math.sign(node.z - from.z)) + Math.abs((this.pos.z - from.z) * Math.sign(node.x - from.x))
          const yaw = yawTo(from, node)
          this.wantYaw = yaw
          if (this.body.onGround && along < -0.2) {
            // まだ踏み切りのマスの手前: 真ん中へ
            waypoint = from
          } else if (this.body.onGround) {
            // 2マス以上の穴は、走る速さがないと届かない: ふちまで来ても遅ければ跳ばずに戻り、助走し直す
            const speed = Math.hypot(this.body.vel.x, this.body.vel.z)
            if (node.parkour.gap >= 2 && (along > 0.3 || node.parkour.runup) && speed < 0.13) {
              node.parkour.runup = true
              const back = { x: from.x - Math.sign(node.x - from.x) * 1.2, y: from.y, z: from.z - Math.sign(node.z - from.z) * 1.2 }
              if (horizontalDistance(back, this.pos) > 0.3) {
                this.moveToward(yawTo(this.pos, back), { sprint: false })
                return true
              }
            }
            if (node.parkour.runup && speed >= 0.13) node.parkour.runup = false
            this.moveToward(yaw, { sprint: true })
            this.controls.sprint = true
            // ふち(真ん中から 0.3 より先)で、横にずれておらず、向きがそろっていれば跳ぶ
            if (along > 0.3 && side < 0.35 && Math.abs(wrapDegrees(yaw - this.yaw)) < 12) this.controls.jump = true
            if (process.env.DEBUG_PARKOUR) console.log(`[parkour] ground along=${along.toFixed(2)} side=${side.toFixed(2)} yawdiff=${wrapDegrees(yaw - this.yaw).toFixed(0)} v=${Math.hypot(this.body.vel?.x || 0, this.body.vel?.z || 0).toFixed(3)} jump=${this.controls.jump} sprint=${this.controls.sprint}`)
            return true
          } else {
            // 空中: そのまま着地点へ走り続ける
            if (process.env.DEBUG_PARKOUR) console.log(`[parkour] air x=${this.pos.x.toFixed(2)} y=${this.pos.y.toFixed(2)} v=${Math.hypot(this.body.vel?.x || 0, this.body.vel?.z || 0).toFixed(3)}`)
            this.moveToward(yawTo(this.pos, node), { sprint: true })
            this.controls.sprint = true
            return true
          }
        } else if (node.y > this.pos.y + 0.5 && horizontalDistance(node, this.pos) < 1.5) {
          this.controls.jump = true
        } else if (node.climb && node.y > this.pos.y + 0.05) {
          this.controls.jump = true
        }
      }
    }

    const moveYaw = yawTo(this.pos, waypoint)
    this.openDoorAhead(moveYaw)

    if (lookTarget) {
      this.lookAt(lookTarget, 0.8)
    } else {
      // 次の地点がすぐ足もと(0.8ブロック以内)なら、向きは変えない。縦の向きもときどきだけ変える
      // (走って跳ぶと地点を少し通り過ぎ、毎tick 前後に向きが振れて、首を細かく振り続けて見えた)
      if (horizontalDistance(waypoint, this.pos) > 0.8) this.wantYaw = moveYaw
      if (Math.random() < 0.05 || Math.abs(this.wantPitch - 2) > 10) this.wantPitch = random(-2, 6)
    }

    this.moveToward(moveYaw, { sprint })

    // 壁にぶつかったらジャンプ(1段の段差で、上に頭が入る空きがあるときだけ)
    if (this.body.collidedHorizontally && this.body.onGround && this.canStepUp(moveYaw)) {
      this.controls.jump = true
    }

    // 水の中では泳いで浮く
    if (this.body.headInWater || (this.body.inWater && this.body.collidedHorizontally)) this.controls.jump = true

    return true
  }

  // 遠くへ確実に行く(仲間に届けるときなど)。
  // ふつうに歩いて行き、15秒近づけなければ(穴の底・崖・サーバーに押し戻される)
  // 20秒のあいだ掘って進む。目的地の方へ掘れなければ、どこか1方向に階段を掘って穴から出る。
  // どちらにも掘れなければ20秒は歩くだけにする。道が見つからないときは false
  // ---- !goto: 目的地へ向かう(着いたら知らせて終わる)。目的地はつなぎ直しても・死んでも消えない(this.orders) ----
  gotoStep() {
    const g = this.orders.goto
    if (!g || this.dead) return false
    const goal = { x: g.x, y: g.y ?? this.pos.y, z: g.z }
    const d = g.y === undefined ? horizontalDistance(goal, this.pos) : distance3(goal, this.pos)
    // (quiet: 「やること」(!go !come)が決めた目的地。着いたかどうかは「やること」の方で決めて知らせるので、
    //  ここでは目的地を消さず、持ち主にも送らない。すぐそば(1.5)なら、その場で待つ。
    //  前は3ブロックで消していて、「やること」がすぐ決め直す → また消す、を毎回くり返して進めなかった)
    if (g.quiet) {
      if (d < 1.5) { this.mode = 'goto'; return true }
    } else if (d < 3) {
      console.log(`📍 目的地(${g.x}, ${g.y ?? '-'}, ${g.z})に着いた`)
      if (!g.quiet) this.tellOwner(`着いた: (${g.x}, ${g.y ?? '-'}, ${g.z})`, { important: true })
      if (g.by && !g.quiet) this.say(`(${g.x}, ${g.z}) に着きました`)
      this.orders.goto = null
      return false
    }
    if (!g.loggedAt || Date.now() - g.loggedAt > 60000) {
      g.loggedAt = Date.now()
      console.log(`📍 目的地(${g.x}, ${g.y ?? '-'}, ${g.z})へ向かう。あと ${Math.round(d)} ブロック(今 ${Math.round(this.pos.x)}, ${Math.round(this.pos.y)}, ${Math.round(this.pos.z)})`)
      if (!g.quiet) this.tellOwner(`(${g.x}, ${g.z}) まで あと ${Math.round(d)} ブロック(今 ${Math.round(this.pos.x)}, ${Math.round(this.pos.y)}, ${Math.round(this.pos.z)})`)
    }
    this.mode = 'goto'
    if (g.y === undefined) {
      // 高さを決めていなければ、そちらの地面へ(遠ければ goFar が中継点を決める)
      goal.y = this.pos.y
    }
    this.goFar(goal, { range: 2, sprint: true })
    return true
  }

  // ---- !mine: 決めたブロックを決めた数(無限ならずっと)掘る。近く(24ブロック)になければ、遠くへ探しに行く ----
  mineStep() {
    const job = this.orders.mine
    if (!job || this.dead) return false
    if (job.count !== Infinity && job.mined >= job.count) {
      console.log(`⛏️ ${job.label} を ${job.mined} 個掘り終えた`)
      if (job.by) this.say(`${job.label} を ${job.mined} 個掘りました`)
      this.orders.mine = null
      return false
    }
    const skills = this.survival.skills
    this.mode = 'mine'
    skills.beginTick()
    if (skills.job) return true
    if (skills.continueDig()) return true
    const now = Date.now()
    // 掘っていたブロックがなくなっていたら数える
    if (job.current) {
      const name = this.world.getBlock(job.current.x, job.current.y, job.current.z)?.name || ''
      if (!job.match(name)) {
        job.mined++
        job.current = null
        if (job.mined % 8 === 0 || job.count !== Infinity) console.log(`⛏️ ${job.label}: ${job.mined}${job.count === Infinity ? '' : ' / ' + job.count} 個`)
      }
    }
    if (!job.current || now - (job.currentSince || 0) > 60000) {
      const found = this.world.findBlocks(this.pos, { radius: 24, below: 24, above: 12, match: n => job.match(n), limit: 40 })
        .filter(b => !skills.isUnreachable(b) && !skills.isProtected(b))
      job.current = found[0] || null
      job.currentSince = now
      if (!job.current) {
        // 近くにない: 遠く(40ブロック先の向き)へ探しに行く
        if (!job.wander || now - job.wander.at > 30000) {
          const a = Math.random() * Math.PI * 2
          job.wander = { x: this.pos.x + Math.cos(a) * 40, y: this.pos.y, z: this.pos.z + Math.sin(a) * 40, at: now }
          console.log(`⛏️ 近くに ${job.label} がないので、探しに行く`)
        }
        this.goFar(job.wander, { range: 3, sprint: false })
        return true
      }
    }
    if (!skills.mine(job.current)) {
      skills.markUnreachable?.(job.current)
      job.current = null
    }
    return true
  }

  // 近づけないとき、ブロックを掘って進んでよいか(DIG_TO_MOVE=1/0 で決められる)
  mayDigToMove() {
    if (process.env.DIG_TO_MOVE) return process.env.DIG_TO_MOVE === '1'
    return TRANSPORT === 'raknet' && !this.isCreative()
  }

  // 飛んで目的地へ(クリエイティブ): 上が空いていれば少し高く飛んで、壁は上へよける。真上に来たら、しゃがんで降りる(着地で飛ぶのをやめる)
  flyToward(goal, range = 2) {
    this.setFlying(true)
    this.flyTick = this.ticks
    const c = this.controls
    const h = horizontalDistance(goal, this.pos)
    const yaw = yawTo(this.pos, goal)
    this.wantYaw = yaw
    if (h > range) {
      this.moveToward(yaw, { sprint: h > 8 })
      const cruise = Math.max(goal.y, this.groundHeightBelow()) + 2
      if (this.body.collidedHorizontally || this.pos.y < cruise - 0.5) c.jump = true
      else if (this.pos.y > cruise + 1.5) c.sneak = true
    } else if (this.pos.y > goal.y + 0.5) {
      c.sneak = true // 降りる
    }
    return true
  }

  // 真下のいちばん近い地面の高さ(16ブロック下まで。なければ今の高さ - 16)
  groundHeightBelow() {
    for (let y = Math.floor(this.pos.y); y > Math.floor(this.pos.y) - 16; y--) {
      if (this.world.isSolid(this.pos.x, y - 1, this.pos.z)) return y
    }
    return Math.floor(this.pos.y) - 16
  }

  goFar(goal, { range = 2, sprint = true } = {}) {
    const now = Date.now()
    const skills = this.survival.skills
    // 掘っている途中・ブロックを置いている途中なら、それを続ける(survival が動いていない間も)
    skills.beginTick()
    if (skills.job) return true
    if (skills.continueDig()) return true
    const d = distance3(goal, this.pos)
    let t = this.farState
    // (相手が動いていても、掘って進んでいる途中はそのまま続ける)
    if (!t || now - t.last > 5000) {
      t = this.farState = { goal: { ...goal }, best: d, bestAt: now, digUntil: 0, escape: null, waypoint: null, giveUpUntil: 0 }
    }
    t.goal = { ...goal }
    t.last = now
    if (d < t.best - 1) {
      t.best = d
      t.bestAt = now
    }

    // 遠ければ、そちらへ24ブロック先の地面を中継点にして進む(まだ読み込んでいない場所への道は探せないので)
    // (中継点は着くか30秒たつまで変えない。毎tick変えると道を探し直してばかりになる)
    let target = goal
    const far = horizontalDistance(goal, this.pos)
    if (far > 32) {
      const w = t.waypoint
      if (!w || horizontalDistance(w, this.pos) < 4 || now - w.at > 30000 || horizontalDistance(w, goal) > far) {
        const k = 24 / far
        const x = this.pos.x + (goal.x - this.pos.x) * k
        const z = this.pos.z + (goal.z - this.pos.z) * k
        t.waypoint = { x, y: this.surfaceAt(x, z, this.pos.y), z, at: now }
      }
      target = t.waypoint
    } else {
      t.waypoint = null
    }
    const block = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) }

    // 掘っても出られなかった: しばらくは歩くだけにする(同じ失敗をくり返さない)
    if (now < t.giveUpUntil) return this.navigate(target, { sprint, range }) || this.unstickMove(now)

    // 人のワールド(フレンド・LAN)とクリエイティブでは、掘って進まない。飛べれば飛んで越える(本物の人と同じ)
    // (フレンドのワールドで持ち主についていくとき、近づけないと持ち主の家を掘って進もうとしていた)
    if (!this.mayDigToMove()) {
      if (this.flying || (this.mayFly && now - t.bestAt > 3000)) return this.flyToward(target, range)
      if (!this.navigate(target, { sprint, range })) this.unstickMove(now)
      return true
    }

    if (now < t.digUntil) {
      // 階段を掘って穴から出ている途中
      if (t.escape) {
        const status = skills.digPathStep(t.escape)
        if (status === 'arrived') t.digUntil = 0
        else if (status === 'failed') t.escape = this.escapeGoal(t.escape)
        if (!t.escape && t.digUntil) this.giveUpDigging(t, now)
        return true
      }
      const status = skills.digPathStep(block)
      if (status === 'arrived') t.digUntil = 0
      else if (status === 'failed') {
        t.escape = this.escapeGoal()
        if (t.escape) console.log('⛏️ 目的地の方へ掘れないので、階段を掘って上に出る')
        else this.giveUpDigging(t, now)
      }
      return true
    }

    // 5秒近づけない・ブロックを持っている: 上なら足もとに積んで上がる、前が穴・谷なら橋を架けて渡る(掘るより先に試す)
    if ((now - t.bestAt > 5000 || t.bridging) && skills.hasBuildingBlocks()) {
      const up = target.y - this.pos.y
      const flat = horizontalDistance(target, this.pos)
      if (up >= 2 && flat < 2.5) {
        // 真上がふさがっている(相手が立っている足場の真下など): 上が空いている隣の列へずれてから積む
        // (真下で積むと天井で止まり、頭上を掘ると相手の足場を壊してしまう)
        const f = { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y + 0.01), z: Math.floor(this.pos.z) }
        if (this.columnBlocked(f, target.y)) {
          // (隣を探すのは地面に立っているとき。跳んでいる間は、隣の足もとに地面がないので見つからない)
          if (this.body.onGround) t.pillarSpot = this.pillarSpotNear(f, target)
          const sp = t.pillarSpot
          if (sp && (f.x !== sp.x || f.z !== sp.z)) {
            this.moveToward(yawTo(this.pos, { x: sp.x + 0.5, y: sp.y, z: sp.z + 0.5 }), { sprint: false })
            return true
          }
          if (!sp && this.body.onGround && !t.pillarNoSpot) { t.pillarNoSpot = true; console.log('🧱 上がふさがっていて、積める隣の場所もない(ここでは積まない)') }
        } else {
          if (!t.pillarLogged) { t.pillarLogged = true; console.log(`🧱 ${Math.round(up)} ブロック上へ、足もとに積んで上がる`) }
          if (skills.pillarStep()) return true
        }
      } else if (flat > 2 && Math.abs(up) < 3) {
        const yaw = yawTo(this.pos, target) * Math.PI / 180
        const ax = Math.floor(this.pos.x - Math.sin(yaw) * 1.2)
        const az = Math.floor(this.pos.z + Math.cos(yaw) * 1.2)
        const fy = Math.floor(this.pos.y + 0.01)
        const gap = !this.world.isSolid(ax, fy - 1, az) && !this.world.isSolid(ax, fy - 2, az) && !this.world.isSolid(ax, fy, az)
        // 渡りきった(前に地面がある): ふつうに歩く
        if (t.bridging && !gap && this.world.isSolid(ax, fy - 1, az) && this.world.isSolid(this.pos.x, fy - 1, this.pos.z)) { t.bridging = false; console.log('🌉 渡りきった') }
        if (gap || t.bridging) {
          if (!t.bridging) console.log(`🌉 前が穴なので、橋を架けて渡る(あと${Math.round(flat)}ブロック)`)
          t.bridging = true
          if (this.bridgeStep({ x: Math.floor(target.x), y: fy, z: Math.floor(target.z) }) !== false) return true
          t.bridging = false
        }
      }
    }

    // 15秒近づけない: 掘って進む
    if (now - t.bestAt > 15000) {
      console.log(`⛏️ 近づけないので、掘って進む(あと${Math.round(d)}ブロック)`)
      this.path = null
      t.digUntil = now + 20000
      t.bestAt = now + 20000 // 掘っている間は数えない
      t.escape = null
      return true
    }

    if (!this.navigate(target, { sprint, range }) && skills.walkTo(block, 3) === false) {
      t.bestAt = Math.min(t.bestAt, now - 15000) // 道がない: すぐ掘る
    }
    return true
  }

  // 道が見つからず掘っても進めないとき、とにかくその場から動く。
  // 水の中なら近くの陸(足の高さ±1、6ブロック以内)へ泳いで跳び上がる。陸なら決めた向きへ歩く(3秒ごとに向きを変える)
  // (水の溜まった穴で、何分も同じ場所に浮いていた)
  unstickMove(now) {
    const u = this.unstick
    if (!u || now > u.until) {
      let goal = null
      if (this.body.inWater) {
        const fx = Math.floor(this.pos.x)
        const fy = Math.floor(this.pos.y)
        const fz = Math.floor(this.pos.z)
        let best = Infinity
        for (let dx = -6; dx <= 6; dx++) {
          for (let dz = -6; dz <= 6; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
              if (!this.pathfinder.standable(fx + dx, fy + dy, fz + dz)) continue
              if (/water|lava/.test(this.world.getBlock(fx + dx, fy + dy, fz + dz)?.name || '')) continue
              const d = Math.hypot(dx, dz) + Math.abs(dy)
              if (d < best) { best = d; goal = { x: fx + dx + 0.5, y: fy + dy, z: fz + dz + 0.5 } }
            }
          }
        }
      }
      this.unstick = { until: now + 3000, goal, yaw: goal ? null : random(-180, 180) }
      if (process.env.DEBUG) console.log(`[debug] その場から動く: ${goal ? `陸 ${goal.x},${goal.y},${goal.z}` : `向き ${this.unstick.yaw.toFixed(0)}`}`)
    }
    const yaw = this.unstick.goal ? yawTo(this.pos, this.unstick.goal) : this.unstick.yaw
    this.moveToward(yaw, { sprint: false })
    if (this.body.headInWater || this.body.collidedHorizontally) this.controls.jump = true
    return true
  }

  giveUpDigging(t, now) {
    const why = { 1: '足もとが危ない', '1b': '足もとの下が空洞', 2: '足もとが自然のブロックでない', p: '人のそば・掘らない場所', 7: '溶岩', 8: '足場のブロックがない', 9: '足場を置けない', 3: '水・溶岩', 4: '掘ると水や溶岩が流れる・砂利が落ちる', 5: '前に行けなかった所', 6: '人が置いたブロック' }[this.survival.skills.lastDigFail] || this.survival.skills.lastDigFail || '?'
    console.log(`⛏️ どちらにも掘って進めないので、しばらく歩いて探す(理由: ${why})`)
    t.digUntil = 0
    t.escape = null
    t.giveUpUntil = now + 20000
    t.bestAt = now + 20000
    this.path = null
  }

  // その列の地面の高さ(near の上下24ブロックで一番高い、木の上でない立てる場所。分からなければ near)
  surfaceAt(x, z, near) {
    const bx = Math.floor(x)
    const bz = Math.floor(z)
    const y0 = Math.floor(near + 0.01)
    for (let y = y0 + 24; y >= y0 - 24; y--) {
      if (!this.pathfinder.standable(bx, y, bz)) continue
      const below = this.world.getBlock(bx, y - 1, bz)
      if (below && /leaves|_log$/.test(below.name)) continue
      return y
    }
    return y0
  }

  // 穴から出るため、階段を掘る先(4方向のうち、まだ試していない方。上に4段)
  escapeGoal(failed) {
    const t = this.farState
    t.tried = failed ? [...(t.tried || []), failed.dir] : []
    const f = this.survival.skills.feet()
    const toward = ([dx, dz]) => horizontalDistance({ x: f.x + dx, z: f.z + dz }, t.goal)
    // 目的地に近い方から
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].sort((a, b) => toward(a) - toward(b))
    for (const dir of dirs) {
      if (t.tried.includes(dir.join())) continue
      return { x: f.x + dir[0] * 5 + 0.5, y: f.y + 4, z: f.z + dir[1] * 5 + 0.5, dir: dir.join() }
    }
    return null
  }

  // 弓で射る(引いて、20tick以上で放す)。弓を使っていたら true
  shootBow(target) {
    const inv = this.inventory
    if (inv.count('arrow') === 0) return false
    const bow = inv.find('bow')
    if (bow < 0) return false
    if (this.bowDraw && this.ticks - this.bowDraw > 60) this.bowDraw = null // 途中でやめていた
    if (!this.bowDraw && !inv.hold(bow)) return true

    // 矢は落ちるので、遠いほど少し上を狙う
    const d = horizontalDistance(target.pos, this.pos)
    this.lookAt(target, 0.6)
    this.wantPitch -= Math.min(15, d * 0.6)

    if (!this.bowDraw) {
      inv.useHeldItem(this.eyePos())
      this.bowDraw = this.ticks
      return true
    }
    if (this.ticks - this.bowDraw >= 22) {
      inv.releaseHeldItem(this.eyePos())
      this.bowDraw = null
      if (process.env.DEBUG) console.log(`[debug] 弓で射った → ${target.name} (距離 ${d.toFixed(1)})`)
    }
    return true
  }

  // クリーパーとの間(自分の隣のマス、足元と頭の高さ)にブロックを置く。置いている途中なら true
  wallOff(creeper) {
    const skills = this.survival.skills
    if (!skills.hasBuildingBlocks() || this.inventory.isBusy()) return false
    if (skills.job) return true // 置いている最中

    const dx = creeper.pos.x - this.pos.x
    const dz = creeper.pos.z - this.pos.z
    const step = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)]
    const fx = Math.floor(this.pos.x) + step[0]
    const fz = Math.floor(this.pos.z) + step[1]
    const fy = Math.floor(this.pos.y + 0.01)

    for (const y of [fy, fy + 1]) {
      const cell = { x: fx, y, z: fz }
      if (!skills.isAir(cell) || skills.overlapsBody(cell)) continue
      // クリーパーがそのマスにいたら置けない
      if (Math.floor(creeper.pos.x) === fx && Math.floor(creeper.pos.z) === fz) return false
      const result = skills.placeAt(cell, skills.buildingBlock())
      if (result === false) return false
      if (result) {
        console.log('🧱 クリーパーとの間に壁を置く')
        return 'placed'
      }
      return true
    }
    return false // もう壁がある(それでも見えている = 横から回り込まれた)
  }

  // 頭が水に入っていたら、上へ泳いで出る。何かしたら true
  escapeWater() {
    const eye = this.eyePos()
    const x = Math.floor(eye.x)
    const y = Math.floor(eye.y)
    const z = Math.floor(eye.z)
    // 水の中で、殴られてもいないのに体力が減っている: サーバーから見ると頭が水に入っている(溺れている)。
    const now = Date.now()
    const attacked = this.lastAttacker && now - this.lastAttacker.time < 3000
    if (this.body.inWater && this.lastHurt && now - this.lastHurt < 1500 && !attacked) {
      if (!this.drowningUntil || now > this.drowningUntil) console.log(`🫧 水の中で体力が減っている(溺れているかも)。陸へ上がる(体力 ${this.health.toFixed(0)})`)
      this.drowningUntil = now + 8000
    }
    if (this.drowningUntil && now < this.drowningUntil && this.body.inWater) {
      this.mode = 'swim'
      this.controls.jump = true
      // 頭の上がふさがっている(凍った海の氷の下など): 上のブロックを割って出る(人と同じ)
      // (氷の下の水に落ちて、上がれずに溺れ死んでいた)
      const skills = this.survival.skills
      const head = { x: Math.floor(this.pos.x), y: Math.floor(this.pos.y + 1.8), z: Math.floor(this.pos.z) }
      if (this.world.isSolid(head.x, head.y, head.z) && !/bedrock|barrier/.test(this.world.getBlock(head.x, head.y, head.z)?.name || '')) {
        if (!skills.continueDig()) {
          if (!this.ceilingLogged || now - this.ceilingLogged > 5000) { this.ceilingLogged = now; console.log(`🧊 頭の上の ${this.world.getBlock(head.x, head.y, head.z)?.name} を割って水から出る`) }
          skills.startDig(head)
        }
        return true
      }
      if (!this.shoreGoal || now - this.shoreGoal.at > 4000) {
        const land = this.world.findBlocks(this.pos, { radius: 16, below: 4, above: 4, limit: 60, match: (n, bx, by, bz) => {
          const b = this.world.getBlock(bx, by, bz)
          return b && b.boxes.length > 0 && !/water|lava/.test(n) && !this.world.isSolid(bx, by + 1, bz) && !/water/.test(this.world.getBlock(bx, by + 1, bz)?.name || '') && !this.world.isSolid(bx, by + 2, bz)
        } })
        this.shoreGoal = land[0] ? { x: land[0].x + 0.5, y: land[0].y + 1, z: land[0].z + 0.5, at: now } : { at: now }
      }
      if (this.shoreGoal.x !== undefined) {
        this.wantYaw = yawTo(this.pos, this.shoreGoal)
        this.moveToward(this.wantYaw, { sprint: false })
      }
      this.wantPitch = -30
      return true
    }
    if (!/water/.test(this.world.getBlock(x, y, z)?.name || '')) {
      this.underwaterSince = null
      return false
    }
    this.underwaterSince = this.underwaterSince ?? this.ticks
    // 少しの間なら(泳いでいるだけなら)ほかのことを続ける
    if (this.ticks - this.underwaterSince < 60) {
      this.controls.jump = true
      return false
    }

    this.mode = 'swim'
    const skills = this.survival.skills
    // 真上に空気がある所まで、ふさいでいるブロックを壊す
    for (let dy = 1; dy <= 3; dy++) {
      const block = this.world.getBlock(x, y + dy, z)
      if (!block || /water/.test(block.name)) continue
      if (block.boxes.length === 0) break
      if (!skills.dig) skills.startDig({ x, y: y + dy, z })
      skills.continueDig()
      return true
    }
    this.controls.jump = true
    this.wantPitch = -60
    return true
  }

  // エリトラと花火で飛ぶ。飛んでいる(飛ぶ準備をしている)間は true
  fly(goal) {
    const inv = this.inventory
    const dist = horizontalDistance(goal, this.pos)
    const flying = this.body.gliding
    if (!flying) {
      if (dist < 60 || inv.count('firework_rocket') === 0) return false
      const wearing = inv.name(inv.armor[1]) === 'elytra'
      if (!wearing && inv.find('elytra') < 0) return false
      if (this.survival.isUnderground() || this.body.inWater) return false
      // 頭の上(10段)が空いていないと飛べない
      for (let dy = 2; dy <= 10; dy++) if (this.world.isSolid(this.pos.x, this.pos.y + dy, this.pos.z)) return false
      if (!wearing) {
        if (!inv.isBusy()) {
          inv.holdArmorUntil = Date.now() + 10 * 60000 // 飛んでいる間はチェストプレートに着替えない
          inv.equipArmor(inv.find('elytra'), 1)
        }
        return true
      }
      inv.holdArmorUntil = Date.now() + 10 * 60000
      // 花火を先に手に持っておく
      const rocket = inv.find('firework_rocket')
      if (!inv.hold(rocket)) return true
      // 跳んで、頂点で滑空を始め、すぐ花火で上がる
      if (this.body.onGround) {
        this.controls.jump = true
        this.wantPitch = -45
        return true
      }
      if (this.body.vel.y < 0.1) {
        this.body.gliding = true
        this.startGlide = true
        this.glideStart = this.ticks
        this.wantPitch = -45
        this.lastRocket = -1000
        this.useRocket()
        console.log(`🪂 エリトラで飛ぶ(${Math.round(dist)} ブロック先へ)`)
      }
      return true
    }

    // 飛んでいる: 目的地の方を向いて、高さと速さを見ながら花火を使う
    this.wantYaw = yawTo(this.pos, goal)
    let ground = Math.floor(this.pos.y)
    while (ground > this.pos.y - 60 && !this.world.isSolid(this.pos.x, ground - 1, this.pos.z) && this.world.getBlock(this.pos.x, ground - 1, this.pos.z) !== null) ground--
    const height = this.pos.y - ground
    const speed = Math.hypot(this.body.vel.x, this.body.vel.z)
    if (process.env.DEBUG && this.ticks % 20 === 0) console.log(`[debug] 飛行中: 高さ ${height.toFixed(0)} 速さ ${speed.toFixed(2)} 上下 ${this.body.vel.y.toFixed(2)} 残り ${dist.toFixed(0)} pitch ${this.pitch.toFixed(0)}`)
    if (this.ticks - this.glideStart < 30) {
      this.wantPitch = -45 // 飛び始め: 上がる
    } else if (dist < 30) {
      this.wantPitch = 30 // 降りる
    } else if (height < 20) {
      this.wantPitch = -25 // 上がる
      if (this.rocketTicks <= 0) this.useRocket()
    } else {
      this.wantPitch = 5
      if (speed < 0.8 && this.rocketTicks <= 0) this.useRocket()
    }
    return true
  }

  useRocket() {
    const inv = this.inventory
    const slot = inv.find('firework_rocket')
    if (slot < 0 || this.ticks - (this.lastRocket || 0) < 30) return
    if (!inv.hold(slot)) return
    inv.useHeldItem(this.eyePos())
    this.lastRocket = this.ticks
    this.rocketTicks = 30
  }

  // 進む向きの目の前が1段の段差で、登れるか(登れない高い壁ならジャンプしない)
  canStepUp(yaw) {
    const rad = yaw * Math.PI / 180
    const x = Math.floor(this.pos.x - Math.sin(rad) * 0.8)
    const z = Math.floor(this.pos.z + Math.cos(rad) * 0.8)
    const y = Math.floor(this.pos.y + 0.01)
    const w = this.world
    if (w.getBlock(x, y, z) === null) return false
    // 目の前が1段(足元が固くて、その上2つが空いている)、自分の頭の上も空いている
    return w.isSolid(x, y, z) && !w.isSolid(x, y + 1, z) && !w.isSolid(x, y + 2, z) &&
      !w.isSolid(Math.floor(this.pos.x), y + 2, Math.floor(this.pos.z))
  }

  // 進む先(足元・頭の高さ)に閉じたドアがあれば開ける
  openDoorAhead(yaw) {
    if (this.ticks - (this.lastDoorClick || 0) < 10) return
    const rad = yaw * Math.PI / 180
    const footY = Math.floor(this.pos.y + 0.01)

    for (const dist of [0.5, 1.1]) {
      const x = Math.floor(this.pos.x - Math.sin(rad) * dist)
      const z = Math.floor(this.pos.z + Math.cos(rad) * dist)
      for (const y of [footY, footY + 1]) {
        const block = this.world.getBlock(x, y, z)
        if (!block?.door && !block?.gate) continue // (木のドアとフェンスゲート)
        const base = block.upper ? { x, y: y - 1, z } : { x, y, z }
        if (this.world.getBlock(base.x, base.y, base.z)?.open) return

        this.lastDoorClick = this.ticks
        this.survival.skills.clickBlock(base, 1)
        this.openedDoors.push({ ...base, tick: this.ticks })
        return
      }
    }
  }

  // 自分で開けたドアは、通り抜けたら閉める(敵が入らないように)
  closeDoorsBehind() {
    this.openedDoors = this.openedDoors.filter(door => {
      const center = { x: door.x + 0.5, y: door.y, z: door.z + 0.5 }
      const d = distance3(center, this.pos)
      if (d > 6) return false // 遠くに行ってしまった
      if (this.ticks - door.tick < 20 || d < 2) return true
      if (this.ticks - (this.lastDoorClick || 0) < 10) return true

      if (this.world.getBlock(door.x, door.y, door.z)?.open) {
        this.lastDoorClick = this.ticks
        this.survival.skills.clickBlock(door, 1)
      }
      return false
    })
  }

  // 向いている方向とは別の方向へ動く(横移動・後退も組み合わせる)
  // 足もと f から、目標の高さ(+頭の分)まで、上に固いブロックがあるか
  columnBlocked(f, targetY) {
    for (let y = f.y + 2; y <= Math.floor(targetY) + 1; y++) if (this.world.isSolid(f.x, y, f.z)) return true
    return false
  }

  // 積んで上がれる隣の列(地面があり、目標の高さまで上が空いている)。目標に近い順
  pillarSpotNear(f, target) {
    const spots = []
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue
      const c = { x: f.x + dx, y: f.y, z: f.z + dz }
      if (!this.world.isSolid(c.x, c.y - 1, c.z) || this.world.isSolid(c.x, c.y, c.z) || this.world.isSolid(c.x, c.y + 1, c.z)) continue
      if (this.columnBlocked(c, target.y)) continue
      spots.push(c)
    }
    spots.sort((a, b) => Math.hypot(a.x + 0.5 - target.x, a.z + 0.5 - target.z) - Math.hypot(b.x + 0.5 - target.x, b.z + 0.5 - target.z))
    return spots[0] || null
  }

  moveToward(worldYaw, { sprint }) {
    const diff = wrapDegrees(worldYaw - this.yaw)
    const abs = Math.abs(diff)

    if (abs < 67.5) this.controls.forward = true
    if (abs > 112.5) this.controls.back = true
    if (abs > 22.5 && abs < 157.5) {
      if (diff > 0) this.controls.right = true
      else this.controls.left = true
    }

    this.controls.sprint = sprint && this.controls.forward && abs < 45 && this.wtapTicks <= 0
  }

  // 仲間(自分以外のプレイヤーで、最近殴ってきていない人)
  isFriend(entity) {
    if (entity.type !== 'player' || isSelfName(entity.name)) return false
    const attacked = this.lastAttacker && this.lastAttacker.id === entity.id && Date.now() - this.lastAttacker.time < 60000
    return !attacked
  }

  nearestFriend(range) {
    return this.nearestEntity(e => this.isFriend(e), range)
  }

  // 近づけない所からトライデントを投げてくるドラウンドか(水の中にいる)
  // (陸に上がったドラウンドは、離れると投げ続けられるので、走って近づいて倒す)
  isTridentThrower(entity) {
    return entity.name === 'drowned' && this.inWaterAt(entity.pos)
  }

  // その場所が水の中か
  inWaterAt(pos) {
    const block = this.world.getBlock(pos.x, pos.y + 0.3, pos.z)
    return !!block && /water/.test(block.name)
  }

  nearestEntity(match, range) {
    let best = null
    let bestDistance = range

    for (const entity of this.entities.values()) {
      if (!match(entity)) continue
      const d = distance3(entity.pos, this.pos)
      if (d < bestDistance) {
        best = entity
        bestDistance = d
      }
    }

    return best
  }

  nearestItem() {
    let best = null
    let bestDistance = 12

    for (const entity of this.entities.values()) {
      if (entity.type !== 'item') continue
      // 自分で落とした物(掘った・倒した)か、死んだ場所に落とした物だけ拾う
      const death = this.survival.deathSpot
      // (仲間が届けに来た物も拾う)
      if (!entity.mine && !(death && distance3(death, entity.pos) < 8) && !(this.team.incoming(entity.name) && distance3(entity.pos, this.pos) < 12)) continue
      if (this.survival.enabled && this.survival.isJunk(entity.name)) continue
      // 自分で捨てた物・渡した物は拾わない
      if ((this.inventory.droppedNames.get(entity.name) || 0) > Date.now()) continue
      // 持ち物がいっぱいなら、安い物は拾わない
      if (this.inventory.freeSlots() < 3 && this.survival.isCheap(entity.name)) continue

      const d = distance3(entity.pos, this.pos)
      if (d < bestDistance && (this.unreachable.get(entity.id) || 0) < Date.now()) {
        best = entity
        bestDistance = d
      }
    }

    return best
  }

  // auto AFK(AFK=1): 決めた範囲(AFK_RANGE=100 なら中心から ±100 = 200×200)の中を、自動で歩き回る。
  // 中心は AFK_CENTER="x,z"、なければ歩き始めた所。行き先は範囲の中で 10〜40 ブロック先、ときどき休む
  afkGoal() {
    const range = Number(process.env.AFK_RANGE || 100)
    if (!this.afkCenter) {
      const [cx, cz] = (process.env.AFK_CENTER || '').split(',').map(Number)
      this.afkCenter = Number.isFinite(cx) && Number.isFinite(cz) ? { x: cx, z: cz } : { x: this.pos.x, z: this.pos.z }
      console.log(`🚶 auto AFK: (${this.afkCenter.x.toFixed(0)}, ${this.afkCenter.z.toFixed(0)}) のまわり ±${range} を歩き回る`)
    }
    for (let i = 0; i < 8; i++) {
      const angle = Math.random() * Math.PI * 2
      const distance = random(10, 40)
      let x = this.pos.x + Math.cos(angle) * distance
      let z = this.pos.z + Math.sin(angle) * distance
      // 範囲の外に出そうなら、中心の方へ向け直す
      x = Math.max(this.afkCenter.x - range, Math.min(this.afkCenter.x + range, x))
      z = Math.max(this.afkCenter.z - range, Math.min(this.afkCenter.z + range, z))
      const ground = this.pathfinder.groundOf({ x, y: this.pos.y, z })
      if (!this.pathfinder.standable(ground.x, ground.y, ground.z)) continue
      const target = { x: ground.x + 0.5, y: ground.y, z: ground.z + 0.5 }
      if (!this.pathfinder.find(this.pos, target, { maxNodes: 1500, range: 1.5 }).complete) continue
      return { ...target, until: this.ticks + 900, rest: false }
    }
    return null
  }


  wander() {
    // auto AFK: 遠くへ(範囲の中)。3割は休む
    if (process.env.AFK === '1' && (!this.wanderGoal || this.ticks > this.wanderGoal.until || horizontalDistance(this.wanderGoal, this.pos) < 1.5)) {
      const goal = Math.random() < 0.3 ? null : this.afkGoal()
      this.wanderGoal = goal || { ...this.pos, until: this.ticks + Math.floor(random(40, 160)), rest: true }
    }
    if (!this.wanderGoal || this.ticks > this.wanderGoal.until || horizontalDistance(this.wanderGoal, this.pos) < 1.5) {
      // たまに立ち止まる
      if (Math.random() < 0.4) {
        this.wanderGoal = { ...this.pos, until: this.ticks + Math.floor(random(30, 80)), rest: true }
      } else {
        // 行ける(経路が最後までつながる)場所だけを選ぶ。狭い所で壁に向かって歩き続けない
        this.wanderGoal = { ...this.pos, until: this.ticks + Math.floor(random(40, 100)), rest: true }
        for (let i = 0; i < 6; i++) {
          const angle = Math.random() * Math.PI * 2
          const distance = random(4, 12)
          const goal = { x: this.pos.x + Math.cos(angle) * distance, y: this.pos.y, z: this.pos.z + Math.sin(angle) * distance }
          const ground = this.pathfinder.groundOf(goal)
          if (!this.pathfinder.standable(ground.x, ground.y, ground.z)) continue
          const target = { x: ground.x + 0.5, y: ground.y, z: ground.z + 0.5 }
          this.pathfinder.parkour = false
          if (!this.pathfinder.find(this.pos, target, { maxNodes: 400, range: 1.5 }).complete) continue
          this.wanderGoal = { ...target, until: this.ticks + 200, rest: false }
          break
        }
      }
    }

    if (this.wanderGoal.rest) {
      this.lookAround()
      return
    }

    if (!this.navigate(this.wanderGoal, { sprint: false, range: 1.5, parkour: false })) {
      this.wanderGoal = null
    }
  }

  // ==========================================================
  // 視点
  // ==========================================================

  // 相手の体のどこを見るか(0 = 足、1 = 頭)。lead = 何tick先を予測するか
  lookAt(entity, heightRatio = 0.7, lead = 0) {
    // 人っぽいときは、少し遅れて追いかける(先読みを減らす)・狙う所が少しぶれる(体の真ん中あたりを、ゆっくり動きながら)
    const human = this.humanPvp() && entity.type === 'player'
    const point = this.predict(entity, human ? Math.max(0, lead - 1) : lead)
    point.y += (entity.height || 1.8) * heightRatio
    if (human && process.env.AIM_NOISE !== '0') {
      if (!this.aimNoise || this.ticks - this.aimNoise.at > 10) this.aimNoise = { at: this.ticks, x: random(-0.06, 0.06), y: random(-0.1, 0.08), z: random(-0.06, 0.06) }
      point.x += this.aimNoise.x
      point.y += this.aimNoise.y
      point.z += this.aimNoise.z
    }

    const eye = this.eyePos()
    const horizontal = Math.hypot(point.x - eye.x, point.z - eye.z)

    this.wantYaw = yawTo(eye, point)
    this.wantPitch = -Math.atan2(point.y - eye.y, horizontal) * 180 / Math.PI
  }

  lookAround() {
    if (--this.idleLookTicks <= 0) {
      // (FFA・Duel の最中は小さく、ゆっくり。大きく振ると、くるくる回って見えた)
      const calm = process.env.FFA === '1' || this.duel
      this.wantYaw = this.yaw + (calm ? random(-40, 40) : random(-90, 90))
      this.wantPitch = random(-10, 15)
      this.idleLookTicks = Math.floor(calm ? random(40, 100) : random(20, 70))
    }
  }

  // 人間のように少しずつ首を回す(速さに上限、少しブレる)。
  // ・見たい向きにほぼ向いたら、首は止める(止まっているのに毎 tick 少し揺れるのは、人の手ではありえない)
  // ・回す量はマウスの刻み(ROT_STEP 度、感度 50% の Java と同じ 0.15)の倍数にする
  //   (Java のアンチチートは、マウスの刻みに合わない回り方を「自動で狙っている」と見る)
  turnHead() {
    const yawDiff = wrapDegrees(this.wantYaw - this.yaw)
    const pitchDiff = this.wantPitch - this.pitch

    let dYaw = 0
    let dPitch = 0
    if (Math.abs(yawDiff) > 1.2) {
      const maxTurn = this.humanPvp() ? 40 : 30 + Math.abs(yawDiff) * 0.4
      dYaw = Math.max(-maxTurn, Math.min(maxTurn, yawDiff * 0.7)) + random(-0.6, 0.6)
    }
    if (Math.abs(pitchDiff) > 1.2) dPitch = pitchDiff * 0.6 + random(-0.4, 0.4)
    // 横に回しているときは、縦もほんの少し動く(マウスはまっすぐ横には動かない)
    else if (dYaw && Math.random() < 0.3) dPitch = random(-0.5, 0.5)

    this.yaw = wrapDegrees(this.yaw + quantizeTurn(dYaw))
    this.pitch = Math.max(-90, Math.min(90, this.pitch + quantizeTurn(dPitch)))

    // DEBUG: 2秒で同じ向きに1周以上回ったら、そのときの様子を出す(「なぞの回転」を調べる)
    if (process.env.DEBUG) {
      const s = (this.spinStat ||= { since: this.ticks, sum: 0, abs: 0 })
      s.sum += dYaw
      s.abs += Math.abs(dYaw)
      ;(s.wants ||= []).push(Math.round(this.wantYaw))
      if (this.ticks - s.since >= 40) {
        if (Math.abs(s.sum) >= 360 || s.abs >= 720) {
          const t = this.target
          console.log(`[spin] 2秒で ${s.sum.toFixed(0)}度(合計 ${s.abs.toFixed(0)}) mode=${this.mode} target=${t ? `${t.name || t.type}(${distance3(t.pos, this.pos).toFixed(1)}, dy ${(t.pos.y - this.pos.y).toFixed(1)})` : '-'} ground=${this.body.onGround} 操作=${['forward', 'back', 'left', 'right', 'jump'].filter(k => this.controls[k]).join('+')} ffaDrop=${this.ffaDrop ? this.ffaDrop.yaw : '-'} 向けたい向き=${(s.wants || []).filter((_, i) => i % 2 === 0).join(',')}`)
        }
        this.spinStat = { since: this.ticks, sum: 0, abs: 0 }
      }
    }
  }

  // ==========================================================
  // 送信
  // ==========================================================

  sendInput() {
    // 入った直後・ディメンションが変わった直後は、サーバーから本当の位置が届くまで(最長5秒)何も送らない。
    // Geyser は最初に仮の位置(0, 69, 0)を伝えてくるので、そのまま送ると、サーバーには
    // 「仮の位置から本当の位置まで一瞬で動いた」に見えて moved too quickly になり、何度も引き戻される
    if (this.awaitingPosition) {
      if (Date.now() - this.awaitingPosition < 5000) return
      console.log('⚠️ 入って5秒たっても本当の位置が届かないので、今の位置を送り始める')
      this.awaitingPosition = 0
    }
    const c = this.controls
    const flags = []

    if (c.forward) flags.push('up')
    if (c.back) flags.push('down')
    if (c.left) flags.push('left')
    if (c.right) flags.push('right')

    // 浅い水の中(頭が出ている)では走れない(バニラと同じ。走っていると送ると、アンチチートに見られる)
    const sprinting = c.sprint && c.forward && !(this.body.inWater && !this.body.headInWater)
    if (sprinting) flags.push('sprinting', 'sprint_down')
    // サーバーが思っている走りの状態(serverSprinting)と違えば、必ず走り始め/走りやめの印を送る。
    // (殴って走りをやめたとき wasSprinting だけ false にしていて、サーバーには伝えておらず、
    //  Boar はずっと走っていると思って毎 tick 位置を直してきた)
    if (process.env.DEBUG_SPRINT && sprinting !== !!this.serverSprinting) console.log(`[debug] 走る ${sprinting ? 'ON' : 'OFF'} mode=${this.mode} 操作=${Object.keys(c).filter(k => c[k]).join('+')} 地面=${this.body.onGround} 道=${this.path ? this.path.index + '/' + this.path.nodes.length : '-'}`)
    if (sprinting && !this.serverSprinting) flags.push('start_sprinting')
    if (!sprinting && this.serverSprinting) flags.push('stop_sprinting')
    this.serverSprinting = sprinting
    this.wasSprinting = sprinting

    if (c.jump) flags.push('jump_down', 'jumping', 'want_up')
    if (c.jump && !this.wasJumping) flags.push('start_jumping')
    this.wasJumping = c.jump

    if (c.sneak) flags.push('sneaking', 'sneak_down')
    // 飛んでいる間の上下(本物と同じ印。sneaking だけでは BDS は下ろしてくれず、高さが止まったままだった)
    if (this.flying && c.jump) flags.push('ascend')
    if (this.flying && c.sneak) flags.push('descend', 'want_down')
    if (this.body.collidedHorizontally) flags.push('horizontal_collision')
    if (this.body.onGround) flags.push('vertical_collision')

    // 飛ぶ(クリエイティブ)
    if (this.startFly) { flags.push('start_flying'); this.startFly = false }
    if (this.stopFly) { flags.push('stop_flying'); this.stopFly = false }
    // エリトラ
    if (this.startGlide) { flags.push('start_gliding'); this.startGlide = false }
    if (this.stopGlide) { flags.push('stop_gliding'); this.stopGlide = false }

    if (this.startUsingItem) {
      flags.push('start_using_item')
      this.startUsingItem = false
    }

    if (this.handledTeleport) {
      flags.push('handled_teleport')
      this.handledTeleport = false
    }

    const blockActions = this.blockActions.length > 0 ? this.blockActions : undefined
    if (blockActions) flags.push('block_action')
    // 1.26.30 までのサーバーは、掘る操作を player_action でも送らないと受け付けない(1.26.52 で送るとキックされる)
    if (blockActions && LEGACY_BLOCK_ACTIONS()) {
      for (const a of blockActions) this.client.queue('player_action', { runtime_entity_id: BigInt(this.runtimeId), action: a.action, position: a.position, result_position: a.position, face: a.face })
    }
    this.blockActions = []

    const strafe = (c.left ? 1 : 0) - (c.right ? 1 : 0)
    const forward = (c.forward ? 1 : 0) - (c.back ? 1 : 0)
    const moveVector = { x: strafe, z: forward }

    const rad = this.yaw * Math.PI / 180

    this.sentYaw = this.yaw
    this.sentPitch = this.pitch

    // 送った入力を覚えておく(サーバーに位置を補正されたら、その後の分をやり直す)
    this.inputHistory = this.inputHistory || []
    this.inputHistory.push({ tick: this.tickCount, controls: { ...c }, yaw: this.yaw, pos: { ...this.body.pos }, vel: { ...this.body.vel }, ground: this.body.onGround, kb: this.lastKnockbackTick, flying: !!this.flying })
    if (this.inputHistory.length > 60) this.inputHistory.shift()

    if (process.env.DEBUG && this.sentLogLeft > 0) { this.sentLogLeft--; console.log(`[debug] 送る位置 ${['x', 'y', 'z'].map(k => this.eyePos()[k].toFixed(3)).join(',')} 受け取った印=${!!this.handledTeleport} tick=${this.tickCount}`) }
    // DEBUG_GAZE=1: 視線(yaw・pitch)と狙っている相手を1秒おきに出す(観察用)
    if (process.env.DEBUG_GAZE && this.ticks % 20 === 0) console.log(`[gaze] yaw=${this.yaw.toFixed(0)} pitch=${this.pitch.toFixed(0)} 狙い=${this.target?.name || this.forcedTarget?.name || '-'}`)
    // DEBUG: 位置を送る間隔(ほかの人から見て、ばらつくとカクカク動いて見える)を10秒ごとに出す
    if (process.env.DEBUG) {
      const t = Date.now()
      const st = this.sendTiming ||= { last: t, max: 0, sum: 0, n: 0, over: 0, at: t }
      const gap = t - st.last
      st.last = t
      st.max = Math.max(st.max, gap); st.sum += gap; st.n++
      if (gap > 75) st.over++
      if (t - st.at > 10000) {
        console.log(`[debug] 送る間隔 平均${(st.sum / st.n).toFixed(1)}ms 最大${st.max}ms 75ms超え${st.over}回/${st.n}回`)
        this.sendTiming = { last: t, max: 0, sum: 0, n: 0, over: 0, at: t }
      }
    }
    // 向きは送る形(32ビットの小数)にしてから、左右は -180 以上 180 未満、上下は -90〜90 に収める。
    // (179.99999 は丸めると 180.0 になり、Boar に「ありえない向き」として Invalid auth input packet で蹴られた)
    // 位置・速さに数でない値(NaN)があれば、送らずに直す(これも同じく蹴られる)
    const f32 = Math.fround
    let sendYaw = f32(wrapDegrees(this.yaw))
    if (sendYaw >= 180) sendYaw = f32(sendYaw - 360)
    if (sendYaw < -180) sendYaw = f32(sendYaw + 360)
    const sendPitch = Math.max(-90, Math.min(90, f32(this.pitch)))
    const eye = this.eyePos()
    if (![sendYaw, sendPitch, eye.x, eye.y, eye.z, this.body.vel.x, this.body.vel.y, this.body.vel.z].every(Number.isFinite)) {
      console.log('⚠️ 送る値に数でないもの(NaN)があったので、止まって直す')
      this.body.vel = { x: 0, y: 0, z: 0 }
      if (!Number.isFinite(this.yaw)) this.yaw = 0
      if (!Number.isFinite(this.pitch)) this.pitch = 0
      return
    }
    this.yaw = sendYaw
    this.pitch = sendPitch
    this.sentYaw = sendYaw
    this.sentPitch = sendPitch
    this.client.queue('player_auth_input', {
      pitch: this.pitch,
      yaw: this.yaw,
      position: this.eyePos(),
      move_vector: moveVector,
      head_yaw: this.yaw,
      input_data: flags,
      input_mode: 'game_pad', // ログインで伝えた入力(ゲームパッド)と合わせる
      play_mode: 'normal',
      interaction_model: 'classic',
      interact_rotation: { x: this.pitch, z: this.yaw },
      tick: this.tickCount,
      delta: { ...this.body.vel },
      block_action: blockActions,
      analogue_move_vector: moveVector,
      camera_orientation: { x: -Math.sin(rad) * Math.cos(this.pitch * Math.PI / 180), y: -Math.sin(this.pitch * Math.PI / 180), z: Math.cos(rad) * Math.cos(this.pitch * Math.PI / 180) },
      raw_move_vector: moveVector
    })

    this.tickCount++
  }

  printBanner() {
    console.log('')
    console.log('======================================')
    console.log('🤖 Bedrock PvP Bot (BDS版) 起動')
    console.log('Minecraft: Bedrock ' + VERSION)
    console.log('Name: ' + USERNAME)
    console.log('Target: ' + [TARGET_PLAYERS && 'players', TARGET_HOSTILE_MOBS && 'hostile', TARGET_ANIMALS && 'animals'].filter(Boolean).join(', '))
    console.log('コマンド: !tell !go !stop !let !come !info !pvp')
    console.log('======================================')
    console.log('')
  }
}

// ============================================================
// 起動
// ============================================================

let bot = null
// LAN のワールド(NetherNet)は、ワールドの ID とバージョンを LAN のお知らせから知る
let NETHERNET_ID = process.env.NETHERNET_ID || null
// Realms の招待コード(招待リンクの最後の部分)。あれば Realms に入る
const REALM = (process.env.REALM_INVITE || '').trim()
// フレンドのワールドを Xbox に聞いて、そのワールドの版を決める。開いていなければ、開くまで待つ
// (前は版を見ずに既定の版で入っていて、ホストの Minecraft と版が違うと入れなかった)
// ---------- 待ち(入り直すまで・ワールドを探し直すまで)----------
// 管理画面の「今すぐ入る」(!cmd now)で、待ちを打ち切ってすぐ次へ進む。
// 今どうしているか(つないでいる・待っている(あと何秒・なぜ)・入った)は <名前>.status.json に書き、管理画面が読む
let wakeWait = null
function napUntil(ms, why) {
  writeStatus({ phase: 'waiting', until: Date.now() + ms, why })
  return new Promise(resolve => {
    const timer = setTimeout(done, ms)
    function done() { clearTimeout(timer); if (wakeWait === done) wakeWait = null; resolve() }
    wakeWait = done
  })
}
function wakeNow() {
  if (!wakeWait) return false
  console.log('⏩ 待つのをやめて、今すぐ入る')
  wakeWait()
  return true
}
function writeStatus(status) {
  try {
    require('fs').writeFileSync(require('../paths').root(USERNAME.toLowerCase() + '.status.json'), JSON.stringify({ ...status, transport: TRANSPORT, host: HOST, port: PORT, friend: FRIEND || '', at: Date.now() }))
  } catch (_) {}
}

async function waitFriendWorld() {
  let lastNote = ''
  for (let wait = 15000; ; wait = Math.min(wait * 2, 60000)) {
    try {
      const found = await findFriendWorld(USERNAME, FRIEND)
      if (found.version) return { version: process.env.MC_VERSION || found.version, note: found.note }
      if (found.note !== lastNote) console.log(`🌍 ${found.note}`)
      lastNote = found.note
    } catch (e) {
      // Xbox に聞けない(ログイン前など)ときは、ライブラリに任せて既定の版で試す
      console.log(`🌍 フレンドのワールドを調べられなかった(${String(e.message).split('\n')[0]})。${DEFAULT_VERSION} で試す`)
      return { version: process.env.MC_VERSION || DEFAULT_VERSION, note: `フレンドのワールド${FRIEND ? `(${FRIEND})` : ''}` }
    }
    console.log(`🌍 ${wait / 1000}秒後にまた探す`)
    await napUntil(wait, 'friendWorld')
  }
}

// 外のサーバーに NetherNet でつなぐか(家の BDS・LAN はいつもの RakNet。NETHERNET=0 で使わない・1 で家でも使う)
function wantsNetherHttp() {
  if (TRANSPORT !== 'raknet' || REALM || process.env.NETHERNET === '0') return false
  if (HOME_NETHER) return true
  return process.env.NETHERNET === '1' || !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost$)/.test(HOST)
}

async function findVersion() {
  if (TRANSPORT === 'friend') return waitFriendWorld()
  // (Realms は、いつも最新の版で動いている)
  if (REALM) return { version: process.env.MC_VERSION || DEFAULT_VERSION, note: `Realms(招待コード ${REALM})` }
  // 外のサーバー: 26.60 からの本物のつなぎ方(NetherNet)に答えるか先に聞く。答えれば、そこに書いてある版を使う
  if (wantsNetherHttp()) {
    const probed = await probeNetherHttp(HOST, PORT)
    if (probed.ok && probed.info?.protocol) {
      const { pick, warning } = require('./version')
      const ad = { protocol: Number(probed.info.protocol), version: probed.info.version }
      // (版名と番号が食い違って版を選べなくても、知らない新しい番号なら、一番新しいデータでその番号を名乗る)
      const version = process.env.MC_VERSION || pick(ad) || (newerProtocol(ad) ? DEFAULT_VERSION : null)
      if (version) return { version, protocol: newerProtocol(ad), note: `サーバー ${ad.version}(プロトコル ${ad.protocol}・NetherNet)` + warning(version, ad) }
    }
  }
  if (TRANSPORT !== 'nethernet') {
    const found = await detectVersion(HOST, PORT, DEFAULT_VERSION)
    // 1.26.66 からの BDS は NetherNet だけで、RakNet の問い合わせ(ping)に答えない。家・LAN のサーバーでも、
    // NetherNet の入口(/v1/join)に答えれば NetherNet でつなぐ(前は NETHERNET=1 を書かないと RakNet で待ち続けた)
    // (MC_VERSION を書いていると detectVersion は ping しないので、ここで RakNet に答えるかだけ確かめる)
    const mayTryNether = TRANSPORT === 'raknet' && !REALM && process.env.NETHERNET !== '0'
    const unreachable = mayTryNether && (process.env.MC_VERSION
      ? await require('./version').ping(HOST, PORT).then(() => false, () => true)
      : found.unreachable)
    if (unreachable) {
      const probed = await probeNetherHttp(HOST, PORT)
      if (probed.ok) {
        HOME_NETHER = true
        // 入口が版を教えてくれれば、それで決める(BDS は空で返すので、そのときは既定の版)
        if (probed.info?.protocol) {
          const { pick, warning } = require('./version')
          const ad = { protocol: Number(probed.info.protocol), version: probed.info.version }
          const version = process.env.MC_VERSION || pick(ad) || (newerProtocol(ad) ? DEFAULT_VERSION : null)
          if (version) return { version, protocol: newerProtocol(ad), note: `サーバー ${ad.version}(プロトコル ${ad.protocol}・NetherNet)` + warning(version, ad) }
        }
        return { ...found, note: `RakNet に答えず、NetherNet の入口に答えた(1.26.66 からの BDS)。版は教えてくれないので ${found.version} で試す` + (found.protocol ? `(番号は ${found.protocol} を名乗る)` : '') }
      }
    }
    return found
  }
  const lanHost = HOST === '127.0.0.1' ? '255.255.255.255' : HOST
  for (;;) {
    const ad = await discoverNethernet(lanHost)
    if (ad && (!NETHERNET_ID || String(ad.networkId) === String(NETHERNET_ID))) {
      NETHERNET_ID = String(ad.networkId)
      // (返事があった宛先でつなぐ。255.255.255.255 では届かない通り道もある)
      if (ad.via && ad.via !== '255.255.255.255') { HOST = ad.via; if (process.env.DEBUG) console.log(`[debug] LAN のワールドは ${ad.via} への合図で見つかった`) }
      const { pick } = require('./version')
      const version = process.env.MC_VERSION || pick({ protocol: ad.protocol, version: ad.gameVersion }) || DEFAULT_VERSION
      return { version, protocol: newerProtocol({ protocol: ad.protocol }), note: `LAN のワールド「${ad.levelName}」(${ad.motd}、${ad.gameVersion}、${ad.playerCount}/${ad.playersMax}人)` }
    }
    if (!findVersion.lanHintShown) {
      findVersion.lanHintShown = true
      console.log('💡 LAN のワールドはポートを入れなくても bot が自分で探す。ワールドの設定で「LAN プレイヤーに表示」をオンにし、bot を動かす機械とワールドを開く機械を同じ Wi-Fi(同じルーター)につなぐ。' +
        (process.platform === 'win32' ? 'Windows では、初めて起動したときの「Windows セキュリティの重要な警告」で「プライベート ネットワーク」を許可する(許可していないと返事が届かない。あとからは「ファイアウォールによるアプリケーションの許可」で node を許可)。' : ''))
    }
    console.log('🔎 LAN のワールドが見つからない。「LAN プレイヤーに表示」をオンにしてワールドを開いてください(5秒後にまた探す)')
    await napUntil(5000, 'lanWorld')
  }
}

// Microsoft アカウントの bot: 自動フレンド申請(FRIEND_ADD)と、フォローしてきた人へのフォロー返し
// (フレンドのワールドが見つかるまで待つ間にもフレンドになれるよう、ワールドを探す前から動かす)
if (AUTH === 'microsoft' || TRANSPORT === 'friend') {
  const { Friends } = require('./xbox-friends')
  const add = (process.env.FRIEND_ADD || '').split(',').map(s => s.trim()).filter(Boolean)
  // フレンドのワールドの相手(FRIEND)とフレンドでないと入れないので、その人にも申請する(ワールド名なら、見つからないだけ)
  if (TRANSPORT === 'friend' && FRIEND && !/^\d+$/.test(FRIEND) && !add.some(a => a.toLowerCase() === FRIEND.toLowerCase())) add.push(FRIEND)
  console.log(`🤝 フレンド機能: ${add.length ? `${add.join(', ')} に申請、` : ''}フォロー返し${process.env.FRIEND_AUTO_ACCEPT === '0' ? 'しない' : 'する'}`)
  // bot のログインが済んでから動かす(同時に動き出すと、まだログインが保存されていないので、bot とフレンド機能が別々に
  // ログインのコードを出していた。片方を入れても、もう片方のコードが切れるたびに出し直して、長いエラーが流れ続けた)
  const authDir = require('../paths').root('auth', USERNAME)
  const signedIn = () => { try { return require('fs').readdirSync(authDir).some(f => f.endsWith('xbl-cache.json')) } catch (_) { return false } }
  const startFriends = () => new Friends(USERNAME, { add, autoAccept: process.env.FRIEND_AUTO_ACCEPT !== '0' }).start()
  if (signedIn()) startFriends()
  else {
    const wait = setInterval(() => { if (signedIn()) { clearInterval(wait); startFriends() } }, 3000)
  }
}

// フレンド・LAN のワールド: WebRTC の部品(werift など、ファイルが数百ある)を先に読んでおく。
// 初めてつなぐ瞬間に読むと、スマホ・proot では 3秒近く止まり、ホストとのやりとりが遅れていた
if (TRANSPORT !== 'raknet') {
  setTimeout(() => {
    try { require('nethernet/src/webrtc').getWebRTC(); require('bedrock-protocol/src/nethernet') } catch (_) {}
  }, 0)
}

findVersion().then(({ version, note, protocol }) => {
  VERSION = version
  // (Realms・フレンドのワールドなど、番号を返さない道でも MC_PROTOCOL は効かせる)
  PROTOCOL = protocol || newerProtocol(null)
  console.log(`🧭 ${L('connectVersion', { version: VERSION, note })}`)
  if (OWNERS.length === 0 && OWNER_ANYONE) console.log('⚠️ OWNER="" なので、誰のコマンドでも聞きます(bot.conf に OWNER="名前" と書くと持ち主だけにできます)')
  else if (OWNERS.length === 0) console.log('👑 持ち主が決まっていないので、チャットのコマンドは誰のも聞きません(管理画面の設定・owners.txt・bot.conf の OWNER に自分のゲーマータグを書く)')
  else console.log(`👑 コマンドを聞く相手: ${OWNERS.join(', ')}`)
  bot = new Bot()
  forwardErrorsToChat()
  bot.start()
})

// アプリ(管理画面)から動かす部分(チャット欄・!cmd・オウム返し・攻撃など)は src/app/。
// サーバーに入る前(バージョンを調べている間)から受け取る
const app = createApp({
  username: USERNAME,
  getBot: () => bot,
  wakeNow: () => wakeNow(),
  isSelf: isSelfName,
  isOwner,
  team: TEAM,
  owners: OWNERS
})
app.start()

// エラーのログ(⚠️ ❌ 👢 で始まる行・console.error)を、マイクラのチャットにも出す(!エラーログ オン/オフ。ふだんは出さない。ERRORS_TO_CHAT=1 で出す)。
// 切断中に出たもの(蹴られた理由など)は取っておいて、入り直してから出す。
// 5秒に1つまで・同じ内容は10分に1回まで・取っておくのは10個まで(チャットがあふれないように)
function forwardErrorsToChat() {
  const pending = []
  const recent = new Map()
  const ERROR_LINE = /^(⚠️|❌|👢|🚨)/
  const keep = text => {
    if (!bot.errorsToChat) return
    // 家以外のサーバーでは、持ち主に /tell で送る
    if (bot.quiet()) { bot.tellOwner?.(text.replace(/\s+/g, ' ').trim().slice(0, 120)); return }
    text = text.replace(/\s+/g, ' ').trim().slice(0, 120)
    const now = Date.now()
    if (!text || now - (recent.get(text) || 0) < 600000) return
    recent.set(text, now)
    if (pending.length < 10) pending.push(text)
  }
  const join = args => args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : String(a))).join(' ')
  const log = console.log
  const error = console.error
  console.log = (...args) => {
    log(...args)
    const text = join(args)
    if (ERROR_LINE.test(text)) keep(text)
  }
  console.error = (...args) => {
    error(...args)
    keep('❌ ' + join(args))
  }
  setInterval(() => {
    if (!pending.length || !bot.spawned || bot.dead) return
    bot.say(`[エラー] ${pending.shift()}`)
    for (const [text, at] of recent) if (Date.now() - at > 600000) recent.delete(text)
  }, 5000)
}

process.on('SIGINT', () => {
  console.log('🛑 Bot停止')

  if (bot) {
    clearInterval(bot.loop)
    try { bot.client.disconnect() } catch (_) {}
  }

  process.exit(0)
})
