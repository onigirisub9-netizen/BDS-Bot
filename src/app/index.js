// ============================================================
// アプリ(管理画面)から bot を動かす部分のまとめ役
//
// 機能は features/ に1つずつある。どれも同じ形で、ここで順に並べるだけで使えるようになる:
//   commands: [{ pattern, needsSpawn?, run(match, text) }]  チャット欄に打った文の受け持ち(上から順に見る)
//   clear()                 !cmd clear で設定を消す
//   tick()                  1秒ごと
//   onSpawn(client)         サーバーに入った
//   decorateChat(message)   bot が言う文を、送る前に変える(→ 変えた文を返す)
//   afterChat(message)      bot が言った
//   onIncoming(sender, text) チャットに何か出た(お知らせは sender = null)
//   onPlayer(name, joined)  だれかが入った・抜けた
//   onDeath(victim, killer, key)  だれかが死んだ(key は death.attack.… の翻訳キー)
//   wantsTarget(entity, category, distance)  狙うか(true/false。決めないなら undefined)
//   gameTick()              1 tick(0.05秒)ごと、bot が入力を送る直前
//   stillInput()            止まっていてほしいときの入力(null ならいつもどおり)
//   remote: { 名前: req => 返事 }  視点・操作の画面などからの受け口(管理画面の /api/bots/<名前>/<名前>)
//
// 視点・操作の画面は remote.js(<名前>.sock)を通して view.js の形でまわりを渡し、features/control.js で手で動かす。
//
// 新しい機能を足すとき: features/○○.js を作って、下の FEATURES に足す。言葉は src/i18n/lang.js に4言語で足す。
// ============================================================

const paths = require('../paths')
const { L } = require('../i18n/lang')
const { createSettings } = require('./settings')
const { createTargets } = require('./targets')
const { watchInbox } = require('./inbox')
const { startRemote } = require('./remote')
const { startWsServer } = require('./wsserver')
const { startWsClient } = require('./wsclient')
const view = require('./view')

const FEATURES = [
  require('./features/suffix'),
  require('./features/attack'),
  require('./features/mention'),
  require('./features/echo'),
  require('./features/repeat'),
  require('./features/loop'),
  require('./features/schedule'),
  require('./features/rejoin'),
  require('./features/skin'),
  require('./features/scan'),
  require('./features/autochat'),
  require('./features/bridge'),
  // (🎵 演奏は「動き方」より前: 演奏中は、止まったままでも音ブロックの方を向く)
  require('./features/music'),
  require('./features/behavior'),
  require('./features/server')
]

// options: { username, getBot, isSelf, isOwner, team, owners }
function createApp(options) {
  const ctx = {
    username: options.username,
    get bot() { return options.getBot() },
    isSelf: options.isSelf,
    isOwner: options.isOwner,
    team: options.team,
    owners: options.owners,
    L,
    info: message => console.log(`📱 ${message}`),
    settings: createSettings(options.username)
  }
  ctx.handle = text => handle(text)
  ctx.targets = createTargets(ctx)
  // 視点・操作の画面から手で動かす
  const control = require('./features/control')(ctx)
  const features = [...FEATURES.map(create => create(ctx)), control]
  const commands = features.flatMap(f => f.commands || [])
  let viewOpenFn = () => false
  let wsState = null
  let wsClient = null

  // チャット欄に打った1行
  function handle(text) {
    // (鍵・トークンはログに残さない)
    ctx.info(L('fromAppSaid', { text: text.replace(/^(!cmd\s+bridge\s+(?:webhook|discord|groq)\s+).*/i, '$1***') }))
    if (/^!cmd\s+clear$/i.test(text)) {
      for (const f of features) f.clear?.()
      return ctx.info(L('cleared'))
    }
    // \!… : コマンドにせず、そのまま言う(! で始まる文を言いたいとき)
    if (text.startsWith('\\!')) {
      if (!ctx.bot?.spawned) return ctx.info(L('notSpawned'))
      return ctx.bot.chat(text.slice(1))
    }
    // !cmd now: 入り直す・ワールドを探し直すまでの待ちを打ち切って、今すぐ入る
    if (/^!cmd\s+now$/i.test(text)) {
      if (!options.wakeNow?.()) ctx.info(L('nothingToWake'))
      return
    }
    // !cmd ws …: bot 自身の WebSocket のつなぎ先
    if (/^!cmd\s+ws\b/i.test(text) && wsClient) { wsClient.command(text); return }
    // !cmd stop: 続けて打っているもの(repeat)も止める(loop の stop はこのあと)
    if (/^!cmd\s+stop$/i.test(text)) for (const f of features) f.stop?.()
    for (const c of commands) {
      const m = c.pattern.exec(text)
      if (!m) continue
      if (c.needsSpawn && !ctx.bot?.spawned) return ctx.info(L('notSpawned'))
      return c.run(m, text)
    }
    const bot = ctx.bot
    if (!bot?.spawned) return ctx.info(L('notSpawned'))
    // !cmd /コマンド・!cmd all|random|to …
    const cmd = /^!cmd(?:\s+(.+))?$/i.exec(text)
    if (cmd) return cmd[1] ? ctx.targets.runCommandSpec(cmd[1].trim()) : ctx.info(L('cmdUsage'))
    // !来て などは、持ち主(OWNER の1人目)が言ったのと同じに聞く
    if (text.startsWith('!')) {
      if (!bot.commands.handle(ctx.owners[0] || ctx.username, text)) ctx.info(L('unknownCommand'))
      return
    }
    ctx.targets.sayWithRandom(text)
  }

  // 受け取り・1秒ごとの仕事・重さの見張りを始める(サーバーに入る前から。!cmd auto などは入っていなくてもできる)
  function start() {
    watchInbox(paths.root(ctx.username.toLowerCase() + '.inbox'), handle, e => console.log(`⚠️ ${L('appError', { error: e.message })}`))
    // Minecraft の /connect(WebSocket)。自分のゲームからつなぐと、自分のプレイヤーとしてコマンドを打つ。!bot … は bot に渡す
    if (process.env.WS !== '0') {
      wsState = startWsServer(ctx, { handleBot: handle })
      // bot 自身も自動でつなぐ(Minecraft の /connect と同じ動き)。持ち主がゲームのチャットに !cmd … と書くと、bot が打つ
      wsClient = startWsClient(ctx, { ownPort: () => wsState?.port })
    }
    // 持ち物の操作を1つずつ順番に行う。結果: { ok, error: 'busy'(空かない)| 'invalid'(空の枠など)| 'rejected'(サーバーに断られた)}
    let inventoryQueue = Promise.resolve()
    const inventoryJob = job => {
      const run = async () => {
        const bot = ctx.bot
        if (!bot?.spawned) return { ok: false, error: 'notSpawned' }
        const inv = bot.inventory
        for (let i = 0; i < 60 && inv.isBusy(); i++) await new Promise(r => setTimeout(r, 100))
        if (inv.isBusy()) return { ok: false, error: 'busy' }
        const result = job(inv)
        if (result === false) return { ok: false, error: 'invalid' }
        const response = await result
        return response ? { ok: true } : { ok: false, error: 'rejected' }
      }
      const p = inventoryQueue.then(run, run)
      inventoryQueue = p.catch(() => {})
      return p
    }
    // 視点・操作の画面(管理画面のサーバーを通して)
    let lastView = null
    let lastPoseAt = 0
    viewOpenFn = () => Date.now() - lastPoseAt < 3000
    startRemote(paths.ipc(ctx.username.toLowerCase() + '.sock'), {
      view(req) {
        const bot = ctx.bot
        if (!bot?.spawned) return { spawned: false }
        // まわりを読むのは重い(bot の動きが一瞬止まる)ので、前に読んだ所から6ブロック以上動いたか、3秒たったときだけ読み直す
        const last = lastView
        const moved = last && Math.hypot(bot.pos.x - last.center.x, bot.pos.y - last.center.y, bot.pos.z - last.center.z)
        if (last && req.rev === last.snap.rev && moved < 6 && Date.now() - last.at < 3000) return { same: true, rev: last.snap.rev }
        const snap = view.snapshot(bot.world, bot.pos, { radius: Math.min(48, Math.max(8, Number(req.radius) || 24)) })
        lastView = { snap, center: { ...bot.pos }, at: Date.now() }
        return snap.rev === req.rev ? { same: true, rev: snap.rev } : snap
      },
      pose() {
        lastPoseAt = Date.now()
        const bot = ctx.bot
        if (!bot?.spawned) return { spawned: false }
        return view.pose(bot, { category: e => bot.category(e), isSelf: ctx.isSelf, manual: control.isManual() })
      },
      control(req) { control.setInput(req); return { ok: true } },
      // 持ち物の画面: 中身・動かす・捨てる・左右の持ち替え
      inventory() {
        const bot = ctx.bot
        if (!bot?.spawned) return { spawned: false }
        return bot.inventory.snapshot()
      },
      // (持ち物の操作は1つずつ順番に。bot が忙しければ空くまで待つ。前は忙しいと何も言わずに捨てていて、続けてタップすると動かなかった)
      invmove: req => inventoryJob(inv => inv.moveItem(req.from || {}, req.to || {})),
      invdrop: req => inventoryJob(inv => (req.index >= 0 && req.index < 36 && inv.slots[req.index]?.network_id ? inv.dropSlot(req.index, req.count) : false)),
      // 管理画面の「🎮 サーバー」: このサーバーの設定・開いているメニュー・サーバーが送ってきたコマンド
      menu() {
        const bot = ctx.bot
        return { spawned: !!bot?.spawned, server: bot?.serverInfo?.() || null, form: view.formOf(bot?.pendingForm), commands: bot?.serverCommands || [] }
      },
      menuopen() {
        const bot = ctx.bot
        if (!bot?.spawned) return { ok: false, why: 'notSpawned' }
        return bot.openServerMenu?.()
      },
      // サーバーのフォームに答える: index(ボタンの番号)、modal は true/false、null で閉じる
      formreply(req) {
        const bot = ctx.bot
        const pending = bot?.pendingForm
        if (!pending || pending.id !== req.id) return { ok: false }
        // (ふつうのメニュー・新しい形式の画面・NPC の会話で答え方が違う。bot.answerForm がまとめて受ける。送れたときだけ消す)
        const index = req.index === null || req.index === undefined ? null : req.index
        if (!bot.answerForm(pending, index, { manual: true })) return { ok: false }
        if (bot.pendingForm === pending) bot.pendingForm = null
        const data = index
        console.log(`📋 アプリで選んだ: ${data ?? '閉じる'}`)
        return { ok: true }
      },
      // 箱・メニューの画面: 中身を取る(本物の箱は持ち物へ、サーバーのメニュー(キット選びなど)はクリックになる)・入れる・閉じる
      async containertake(req) {
        const inv = ctx.bot?.inventory
        if (!inv?.window || !(req.slot >= 0)) return { ok: false }
        const type = inv.containerSlotType() || 'container'
        const got = await inv.withdraw(type, req.slot).catch(() => 0)
        if (got) return { ok: true, took: got }
        // 持ち物へ移せない(サーバーのメニューは断る): 本物のクライアントのタップと同じく、指で持ち上げる(= クリック)
        const res = await inv.clickMenuSlot(type, req.slot).catch(() => null)
        return { ok: !!res, clicked: true }
      },
      async containerput(req) {
        const inv = ctx.bot?.inventory
        if (!inv?.window || !(req.index >= 0 && req.index < 36)) return { ok: false }
        return { ok: (await inv.deposit(req.index).catch(() => 0)) > 0 }
      },
      containerclose() {
        ctx.bot?.inventory?.closeWindow()
        return { ok: true }
      },
      // クリエイティブの持ち物: 一覧(名前ごと1つ)・取り出す
      creativelist() {
        const bot = ctx.bot
        if (!bot?.spawned) return { spawned: false }
        const seen = new Set()
        const items = []
        for (const e of bot.creativeItems || []) {
          const name = bot.inventory.name(e.item)
          if (!name || seen.has(name)) continue
          seen.add(name)
          items.push({ entry: e.entry_id, name })
        }
        return { creative: !!bot.isCreative?.(), items }
      },
      creativetake: req => inventoryJob(inv => {
        const entry = (ctx.bot.creativeItems || []).find(e => e.entry_id === req.entry)
        return inv.takeCreative(entry, Number.isInteger(req.slot) ? req.slot : inv.selected)
      }),
      swaphands: () => inventoryJob(inv => {
        const from = { kind: 'slot', index: inv.selected }
        return inv.slots[inv.selected]?.network_id ? inv.moveItem(from, { kind: 'offhand' }) : inv.moveItem({ kind: 'offhand' }, from)
      }),
      release() { control.release(); return { ok: true } },
      // 機能ごとの受け口(features/○○.js の remote。例: 🎵 演奏の music・musicplay)
      ...Object.assign({}, ...features.map(f => f.remote || {}))
    })
    setInterval(() => { for (const f of features) f.tick?.() }, 1000)
    // bot が重くて止まっていたら(反応が遅れる原因)ログに出す
    let last = Date.now()
    setInterval(() => {
      const late = Date.now() - last - 1000
      last = Date.now()
      if (late > 1500) console.log(`🐢 ${L('slow', { sec: (late / 1000).toFixed(1) })}`)
    }, 1000)
  }

  return {
    handle,
    start,
    onSpawn: client => { for (const f of features) f.onSpawn?.(client) },
    decorateChat: message => features.reduce((m, f) => (f.decorateChat ? f.decorateChat(m) : m), message),
    afterChat: message => { for (const f of features) f.afterChat?.(message) },
    onPlayer: (name, joined) => { for (const f of features) f.onPlayer?.(name, joined) },
    onDeath: (victim, killer, key) => { for (const f of features) f.onDeath?.(victim, killer, key) },
    onIncoming: (sender, text) => {
      for (const f of features) f.onIncoming?.(sender, text)
      // bot が見たプレイヤーのチャットを、WebSocket にも PlayerMessage として送る
      if (sender && !ctx.isSelf(sender)) wsClient?.onChat(sender, text)
    },
    wantsTarget(entity, category, distance) {
      for (const f of features) {
        const want = f.wantsTarget?.(entity, category, distance)
        if (want !== undefined) return want
      }
      return undefined
    },
    // bot が自分から話してよいか(!cmd autochat off で止める)
    allowSay: () => features.every(f => (f.allowSay ? f.allowSay() : true)),
    // 自分から攻撃する距離か(武器が弱くても向かっていく)
    attackReach: distance => features.some(f => f.inReach?.(distance)),
    // 手で動かしている最中なら入力、そうでなければ null(bot はいつもどおり自分で考える)
    manualControl: () => {
      const manual = control.manualControl()
      if (manual) return manual
      // (止まっていてほしい機能のうち、最初に答えたもの。🎵 演奏中・動き方の「止まったまま」など)
      for (const f of features) {
        const still = f.stillInput?.()
        if (still) return still
      }
      return null
    },
    // 1 tick(0.05秒)ごと。bot が入力を送る直前(🎵 演奏が、ちょうどの時刻に音ブロックを叩く)
    gameTick: () => { for (const f of features) f.gameTick?.() },
    // 死んだら復活してよいか(動き方が「幽霊」なら復活しない)
    allowRespawn: () => features.every(f => (f.allowRespawn ? f.allowRespawn() : true)),
    // 動き方(!mode): 守る(protect)のときか・動き方を変える・今の動き方
    protecting: () => features.some(f => f.protecting?.()),
    setBehavior: m => features.find(f => f.protecting)?.set(m) ?? false,
    behaviorMode: () => features.find(f => f.protecting)?.mode(),
    // WebSocket(/connect)の様子 { port, connected, player }
    wsStatus: () => wsState,
    // アプリの視点・操作の画面を開いているか(位置を3秒以内に聞かれた)
    viewOpen: () => viewOpenFn()
  }
}

module.exports = { createApp }
