// ============================================================
// Minecraft の /connect(WebSocket)のサーバー
//
// bot が起動すると、ここで WebSocket のサーバーを立てる(WS_PORT か 19140 から空いている番号)。
// つなぐのは: bot 自身(wsclient.js。自動でつなぐ)・自分の Minecraft(/connect 127.0.0.1:19140)。いくつでも同時につなげる。
// つないだ本人か持ち主(OWNER)のチャットの ! で始まる文を受け取り、そのつながりのプレイヤーとしてコマンドを打つ
// (bot 自身のつながりなら bot が打つ)。結果は本人にだけ見える文(tellraw)で返す。
//
//   !cmd /コマンド                 打つ(/ はなくてもよい。/me など、どのコマンドでも)
//   !cmd repeat 回数 [間隔ms] …     続けて何回も打つ(例: !cmd repeat 20 /me やあ)
//   !cmd all|random|to 名前 …      いる人に向けて打つ(名前はコマンドの最初に入る。{name} でも)
//   !cmd auto …                    つないだときに打つ(!cmd auto だけで一覧)
//   !cmd every 分 … / loop 秒 …     つないでいるあいだ、くり返し打つ
//   !cmd stop                      くり返し・続けて打つのを止める
//   !cmd clear                     auto・every・loop を全部消す
//   !bot …                         bot のアプリのチャット欄に渡す(例: !bot !cmd scan)
// 暗号化(Minecraft の「暗号化された WebSocket を要求する」)にも対応: つないだらまず enableencryption で鍵を交換する
// (ECDH P-384 → SHA-256(salt + 共有の秘密)が鍵、その頭 16 バイトが IV → AES-256-CFB8。以後は向きごとに続けて暗号化)。
// うまくいかなければ、次につないだときから暗号化なしにする
// ============================================================

const crypto = require('crypto')
const { withTarget, normalizeSpec } = require('./targets')

const DEFAULT_PORT = 19140
const MIN_GAP_MS = 50
const MAX_REPEAT = 1000

function startWsServer(ctx, { handleBot }) {
  let WebSocketServer
  try { ({ WebSocketServer } = require('ws')) } catch (_) { return null }

  const auto = ctx.settings.section('wsauto', [], v => (Array.isArray(v) ? v : []).filter(c => typeof c === 'string'))
  const every = ctx.settings.section('wsevery', [], v => (Array.isArray(v) ? v : []).filter(r => r && typeof r.spec === 'string' && r.minutes >= 1))
  const loops = ctx.settings.section('wsloop', [], v => (Array.isArray(v) ? v : []).filter(r => r && typeof r.spec === 'string' && r.seconds >= 1))
  // state.connected / player は、いちばん新しいつながり(画面の表示用)
  const state = { port: null, connected: false, player: null, sessions: 0 }
  const sessions = new Set()
  let active = null // くり返しを打つつながり(最後に ! を使ったつながり)
  let encryptionBroken = false
  let generation = 0 // stop で増やすと、続けて打っているものが止まる
  const recent = new Map() // 同じ発言が2つのつながりから届いたら1回だけ
  const log = text => console.log(`🔗 ${text}`)

  const refreshState = () => {
    const list = [...sessions]
    state.sessions = list.length
    state.connected = list.length > 0
    state.player = list.length ? list[list.length - 1].player : null
    if (active && !sessions.has(active)) active = list[list.length - 1] || null
  }

  // ---------- 送る(つながりごと) ----------
  const send = (s, purpose, body) => {
    if (!s || s.ws.readyState !== 1) return null
    const requestId = crypto.randomUUID()
    const text = JSON.stringify({ header: { version: 1, requestId, messageType: 'commandRequest', messagePurpose: purpose }, body })
    s.ws.send(s.cipher ? s.cipher.update(Buffer.from(text, 'utf8')) : text)
    return requestId
  }
  // コマンドを打って、返事を待つ({ statusCode, statusMessage, … })
  const command = (s, line) => new Promise(resolve => {
    line = String(line).replace(/^\//, '')
    const id = send(s, 'commandRequest', { version: 1, commandLine: line, origin: { type: 'player' } })
    if (!id) return resolve(null)
    const timer = setTimeout(() => { s.pending.delete(id); resolve(null) }, 5000)
    s.pending.set(id, body => { clearTimeout(timer); resolve(body) })
  })
  // 本人にだけ見える文
  const tell = (s, text) => command(s, `tellraw @s {"rawtext":[{"text":${JSON.stringify('§b[BDS Bot] §r' + text)}}]}`)

  // いる人(本人を除く)。/list の返事から読む。読めなければ bot が知っている人
  async function players(s) {
    const r = await command(s, 'list')
    let names = []
    const m = /:\s*\n?([\s\S]*)$/.exec(String(r?.statusMessage || ''))
    if (r && r.players) names = String(r.players).split(',')
    else if (m) names = m[1].split(',')
    names = names.map(n => n.trim()).filter(Boolean)
    if (!names.length) names = [...(ctx.bot?.online || [])]
    return names.filter(n => n !== s.player)
  }

  // 「all /w やあ」「random /me …」「to 名前 /w …」「/spawn」を打つ
  async function runSpec(s, spec, gen = generation) {
    const m = /^(all|random|to)\s+(.+)$/i.exec(spec)
    if (!m) {
      const r = await command(s, spec)
      if (r && r.statusCode < 0) await tell(s, `§c${r.statusMessage || 'コマンドが失敗しました'}`)
      return
    }
    let rest = m[2].trim()
    let names
    if (m[1].toLowerCase() === 'to') {
      const t = /^"([^"]+)"\s+(.+)$/.exec(rest) || /^(\S+)\s+(.+)$/.exec(rest)
      if (!t) return tell(s, '使い方: !cmd to 名前 /w メッセージ')
      names = t[1].split(',').map(n => n.trim()).filter(Boolean)
      rest = t[2].trim()
    } else {
      const list = await players(s)
      if (!list.length) return tell(s, '送る相手がいません')
      names = m[1].toLowerCase() === 'all' ? list.slice(0, 50) : [list[Math.floor(Math.random() * list.length)]]
    }
    for (const name of names) {
      if (gen !== generation) return
      await command(s, withTarget(rest, name))
      await new Promise(r => setTimeout(r, 200))
    }
  }

  // ---------- 受け取った ! の文 ----------
  async function handle(s, text) {
    // ここで扱うのは !bot と !cmd だけ(!come などは bot がチャットから聞く。ログに出すと2回受けたように見える)
    if (!/^!(bot|cmd)\b/i.test(text)) return
    active = s
    log(ctx.L('wsFrom', { text }))
    const bot = /^!bot\s+(.+)$/i.exec(text)
    if (bot) return handleBot(bot[1].trim())
    if (/^!cmd\s*(help)?$/i.test(text)) {
      return tell(s, '!cmd /コマンド ・ !cmd repeat 回数 [間隔ms] … ・ !cmd all|random|to 名前 … ・ !cmd auto … ・ !cmd every 分 … ・ !cmd loop 秒 … ・ !cmd stop ・ !cmd clear ・ !bot …')
    }
    if (/^!cmd\s+stop$/i.test(text)) {
      generation++
      loops.set([])
      return tell(s, 'くり返し・続けて打つのを止めました')
    }
    if (/^!cmd\s+clear$/i.test(text)) {
      generation++
      auto.set([]); every.set([]); loops.set([])
      return tell(s, 'auto・every・loop を全部消しました')
    }
    // (!cmd ws … は bot のアプリのほうで受ける)
    if (/^!cmd\s+ws\b/i.test(text)) return handleBot(text)
    let m
    if ((m = /^!cmd\s+auto(?:\s+(.+))?$/i.exec(text))) {
      if (m[1]) auto.set([...auto.get(), normalizeSpec(m[1])])
      return tell(s, `つないだときに打つ(${auto.get().length}個): ${auto.get().join(' / ') || 'なし'}`)
    }
    if ((m = /^!cmd\s+every(?:\s+(\d+(?:\.\d+)?)\s+(.+))?$/i.exec(text))) {
      if (m[1] && Number(m[1]) >= 1) every.set([...every.get(), { minutes: Number(m[1]), spec: normalizeSpec(m[2]) }])
      return tell(s, `くり返し打つ(${every.get().length}個): ${every.get().map(r => `${r.minutes}分ごと ${r.spec}`).join(' / ') || 'なし'}`)
    }
    if ((m = /^!cmd\s+loop(?:\s+(\d+(?:\.\d+)?)\s+(.+))?$/i.exec(text))) {
      if (m[1] && Number(m[1]) >= 1) loops.set([...loops.get(), { seconds: Number(m[1]), spec: normalizeSpec(m[2]) }])
      return tell(s, `言い続ける(${loops.get().length}個): ${loops.get().map(r => `${r.seconds}秒ごと ${r.spec}`).join(' / ') || 'なし'}`)
    }
    if ((m = /^!cmd\s+repeat\s+(\d+)(?:\s+(\d+)ms)?\s+(.+)$/i.exec(text))) {
      const times = Math.min(MAX_REPEAT, Math.max(1, Number(m[1])))
      const gap = Math.max(MIN_GAP_MS, Number(m[2] || 100))
      const spec = normalizeSpec(m[3])
      const gen = generation
      await tell(s, `${times}回続けて打ちます(${gap}ミリ秒おき。!cmd stop でやめる)`)
      for (let i = 0; i < times && gen === generation && sessions.has(s); i++) {
        await runSpec(s, spec, gen)
        await new Promise(r => setTimeout(r, gap))
      }
      return
    }
    if ((m = /^!cmd\s+(.+)$/i.exec(text))) return runSpec(s, normalizeSpec(m[1]))
  }

  // ---------- くり返し(every・loop。最後に ! を使ったつながりで打つ) ----------
  const lastRun = new Map()
  setInterval(() => {
    const s = active && sessions.has(active) ? active : [...sessions].pop()
    if (!s) return
    const now = Date.now()
    for (const r of loops.get()) {
      const key = `loop ${r.seconds} ${r.spec}`
      if (now - (lastRun.get(key) || 0) < r.seconds * 1000) continue
      lastRun.set(key, now)
      runSpec(s, r.spec)
    }
    for (const r of every.get()) {
      const key = `every ${r.minutes} ${r.spec}`
      if (!lastRun.has(key)) lastRun.set(key, now)
      if (now - lastRun.get(key) < r.minutes * 60000) continue
      lastRun.set(key, now)
      runSpec(s, r.spec)
    }
  }, 1000)

  // 鍵を交換して、ここから先を暗号化する(返事がなければ暗号化なしのまま)
  async function enableEncryption(s) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
    const salt = crypto.randomBytes(16)
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const r = await command(s, `enableencryption "${spki}" "${salt.toString('base64')}"`)
    if (!r?.publicKey) return
    const peer = crypto.createPublicKey({ key: Buffer.from(r.publicKey, 'base64'), format: 'der', type: 'spki' })
    const secret = crypto.diffieHellman({ privateKey, publicKey: peer })
    const key = crypto.createHash('sha256').update(Buffer.concat([salt, secret])).digest()
    const iv = key.subarray(0, 16)
    s.cipher = crypto.createCipheriv('aes-256-cfb8', key, iv)
    s.decipher = crypto.createDecipheriv('aes-256-cfb8', key, iv)
    log('WebSocket: 暗号化した')
  }

  // ---------- つなぐ ----------
  function onConnection(ws) {
    const s = { ws, cipher: null, decipher: null, player: null, pending: new Map() }
    sessions.add(s)
    refreshState()
    ws.on('message', (data, isBinary) => {
      let msg
      try { msg = JSON.parse(s.decipher && (isBinary || Buffer.isBuffer(data)) ? s.decipher.update(data).toString('utf8') : String(data)) } catch (_) { return }
      const h = msg.header || {}
      if (h.messagePurpose === 'commandResponse') {
        const done = s.pending.get(h.requestId)
        if (done) { s.pending.delete(h.requestId); done(msg.body || {}) }
        return
      }
      const event = h.eventName || msg.body?.eventName
      if (h.messagePurpose === 'event' && event === 'PlayerMessage') {
        const b = msg.body || {}
        const props = b.properties || {}
        const sender = b.sender ?? props.Sender
        const message = String(b.message ?? props.Message ?? '').trim()
        const type = b.type ?? props.MessageType ?? 'chat'
        // 本人か持ち主のチャットの ! で始まる文だけ
        if (type !== 'chat' || !message.startsWith('!')) return
        if (s.player && sender !== s.player && !ctx.isOwner?.(sender)) return
        // (自分の Minecraft と bot の両方がつないでいると、同じ発言が2回届く)
        const key = `${sender}\n${message}`
        const now = Date.now()
        if (now - (recent.get(key) || 0) < 2000) return
        recent.set(key, now)
        for (const [k, at] of recent) if (now - at > 10000) recent.delete(k)
        handle(s, message).catch(e => log(`エラー: ${e.message}`))
      }
    })
    ws.on('close', () => {
      sessions.delete(s)
      refreshState()
      log(ctx.L('wsClosed'))
    })
    // (暗号化) → チャットを受け取る・本人の名前を聞く・auto のコマンドを打つ
    ;(async () => {
      if (!encryptionBroken) await enableEncryption(s)
      send(s, 'subscribe', { eventName: 'PlayerMessage' })
      const r = await command(s, 'getlocalplayername')
      if (!r && s.cipher) {
        // 暗号化してから返事がない: 次からは暗号化しない
        encryptionBroken = true
        log('WebSocket: 暗号化がうまくいかなかったので、次につないだときは暗号化しない')
        ws.close()
        return
      }
      s.player = r?.localplayername || null
      refreshState()
      log(ctx.L('wsConnected', { player: s.player || '?' }))
      await tell(s, `つながりました(${ctx.username})。!cmd help で使い方`)
      for (const spec of auto.get()) {
        await runSpec(s, spec)
        await new Promise(r => setTimeout(r, 300))
      }
    })().catch(() => {})
  }

  function listen(port, tries = 0) {
    // 既定は同じ機械からだけ(127.0.0.1)。管理画面(WEB_HOST)と同じ。同じ Wi-Fi のほかの人がつないで !bot で bot を動かせないように。
    // ほかの機械の Minecraft からつなぎたいときだけ WS_HOST=0.0.0.0
    const server = new WebSocketServer({ port, host: process.env.WS_HOST || '127.0.0.1' })
    server.on('error', e => {
      if (e.code === 'EADDRINUSE' && tries < 20) return listen(port + 1, tries + 1)
      log(`WebSocket のサーバーを立てられない: ${e.message}`)
    })
    server.on('listening', () => {
      state.port = port
      log(ctx.L('wsReady', { port }))
    })
    server.on('connection', onConnection)
  }
  listen(Number(process.env.WS_PORT) || DEFAULT_PORT)
  return state
}

module.exports = { startWsServer }
