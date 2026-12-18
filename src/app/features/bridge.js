// ============================================================
// Discord・AI(Groq)とつなぐ(!cmd bridge …)
//
//   !cmd bridge                          様子
//   !cmd bridge webhook <URL>            ゲームのチャット・入退室・死亡を Discord に送る(チャンネルの Webhook)
//   !cmd bridge discord <トークン> <チャンネルID>  Discord のそのチャンネルの発言を、bot がゲームのチャットに出す(Discord の bot)
//   !cmd bridge admin <DiscordのユーザーID>   その人だけ、Discord から !cmd … でコマンドを打てる(何度でも足せる。off で消す)
//   !cmd bridge groq <キー> [モデル]        ゲームで「!ai 質問」と書くと、AI(Groq)が答える
//   !cmd bridge ai on|mention|off         ふつうの発言にも AI が答える(mention は名前を呼ばれたときだけ。既定は off)
//   !cmd bridge off                       全部やめる(設定を消す)
//
// 鍵やトークンは bot の設定ファイル(autocmd の隣)にだけ置き、ログ・画面には出さない。
// Discord から打てるのは、ふつうの発言(bot が言う)と、admin の人の !cmd だけ(だれでもコマンドを打てると、荒らされる)。
// Discord の bot は追加の部品なしで、Gateway(WebSocket)に直接つなぐ(ws は bot がもう使っている)
// ============================================================

const AI_GAP_MS = 3000 // AI に続けて聞かない
const MAX_MC_TEXT = 200 // ゲームのチャットに出す長さ

module.exports = function bridge(ctx) {
  const settings = ctx.settings.section('bridge', {}, v => (v && typeof v === 'object' ? v : {}))
  const conf = () => settings.get()
  const set = patch => settings.set({ ...conf(), ...patch })
  let gateway = null
  let aiBusy = false
  let aiLastAt = 0

  // ---------- Discord に送る(Webhook) ----------
  const toDiscord = (username, content) => {
    const url = conf().webhook
    if (!url) return
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: String(username).slice(0, 80), content: String(content).slice(0, 1900), allowed_mentions: { parse: [] } })
    }).catch(e => console.log(`⚠️ ${ctx.L('bridgeSendFail', { error: e.message })}`))
  }

  // ---------- AI(Groq) ----------
  // 最近のチャット(AI に話の流れを渡す)
  const recent = []
  async function askAi(question, sender) {
    const { groqKey, groqModel } = conf()
    if (!groqKey) return null
    const me = ctx.bot?.gameName || ctx.username
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
      body: JSON.stringify({
        model: groqModel || 'openai/gpt-oss-20b',
        messages: [
          { role: 'system', content: `You are "${me}", a friendly player in Minecraft (Bedrock) chat. Reply in the same language as the last message, briefly (1-2 short sentences), naturally like a player. No quotes or explanations.` },
          ...(recent.length ? [{ role: 'user', content: 'Recent chat:\n' + recent.join('\n') }] : []),
          { role: 'user', content: sender ? `${sender}: ${question}` : question }
        ],
        // (gpt-oss は考える部分にも字数を使う。少ないと本文が空で返ってくる(bedrock-bots の ai.log で 39回中 33回空だった))
        reasoning_effort: 'low',
        max_tokens: 800
      })
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    return (data.choices?.[0]?.message?.content || '').trim() || null
  }

  function answer(sender, question) {
    if (!conf().groqKey || aiBusy || Date.now() - aiLastAt < AI_GAP_MS) return
    aiBusy = true
    aiLastAt = Date.now()
    askAi(question, sender).then(text => {
      if (!text) return
      const line = text.replace(/\s+/g, ' ').slice(0, MAX_MC_TEXT)
      if (ctx.bot?.spawned) ctx.bot.chat(line)
      toDiscord('AI', `🤖 ${line}`)
    }).catch(e => console.log(`⚠️ ${ctx.L('bridgeAiFail', { error: e.message })}`)).finally(() => { aiBusy = false })
  }

  // ---------- Discord から受け取る(Gateway) ----------
  function startGateway() {
    stopGateway()
    const { discordToken, channelId } = conf()
    if (!discordToken || !channelId) return
    let WebSocket
    try { WebSocket = require('ws') } catch (_) { return }
    const g = { ws: null, seq: null, beat: null, closed: false, retry: 5000 }
    gateway = g
    const open = () => {
      if (g.closed) return
      const ws = new WebSocket('wss://gateway.discord.gg/?v=10&encoding=json')
      g.ws = ws
      ws.on('message', raw => {
        let p
        try { p = JSON.parse(raw) } catch (_) { return }
        if (p.s !== null && p.s !== undefined) g.seq = p.s
        if (p.op === 10) {
          clearInterval(g.beat)
          g.beat = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ op: 1, d: g.seq })), p.d.heartbeat_interval)
          // 送る中身: サーバー(1) + メッセージ(1<<9) + メッセージの本文(1<<15。開発者ページで Message Content Intent をオンにする)
          ws.send(JSON.stringify({ op: 2, d: { token: conf().discordToken, intents: 1 | (1 << 9) | (1 << 15), properties: { os: 'linux', browser: 'bds-bot', device: 'bds-bot' } } }))
        } else if (p.op === 1) {
          ws.send(JSON.stringify({ op: 1, d: g.seq }))
        } else if (p.op === 7 || p.op === 9) {
          ws.close()
        } else if (p.op === 0 && p.t === 'READY') {
          g.retry = 5000
          ctx.info(ctx.L('bridgeDiscordReady', { name: p.d.user?.username || '?' }))
        } else if (p.op === 0 && p.t === 'MESSAGE_CREATE') {
          onDiscordMessage(p.d)
        }
      })
      ws.on('close', code => {
        clearInterval(g.beat)
        if (g.closed) return
        // 4004 = トークンがちがう、4014 = Message Content Intent がオフ: つなぎ直しても同じなのでやめる
        if (code === 4004 || code === 4014) return ctx.info(ctx.L('bridgeDiscordRejected', { code }))
        setTimeout(open, g.retry)
        g.retry = Math.min(g.retry * 2, 5 * 60000)
      })
      ws.on('error', () => {})
    }
    open()
  }

  function stopGateway() {
    if (!gateway) return
    gateway.closed = true
    clearInterval(gateway.beat)
    try { gateway.ws?.close() } catch (_) {}
    gateway = null
  }

  function onDiscordMessage(m) {
    const { channelId, admins = [], webhook } = conf()
    if (m.channel_id !== channelId || m.author?.bot || !m.content) return
    if (webhook && m.webhook_id && webhook.includes(`/${m.webhook_id}/`)) return // 自分が Webhook で送ったもの
    const name = (m.member?.nick || m.author.global_name || m.author.username || '?').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 24)
    const text = m.content.replace(/\s+/g, ' ').trim()
    // admin の人の !cmd …: アプリのチャット欄に打ったのと同じに扱う
    if (/^!cmd\b/i.test(text)) {
      if (!admins.includes(m.author.id)) return
      ctx.info(ctx.L('bridgeFromDiscord', { name, text }))
      return ctx.handle?.(text)
    }
    if (!ctx.bot?.spawned) return
    ctx.bot.chat(`[Discord] ${name}: ${text}`.slice(0, MAX_MC_TEXT))
  }

  // ---------- 様子 ----------
  const status = () => {
    const c = conf()
    return ctx.L('bridgeStatus', {
      webhook: c.webhook ? 'on' : 'off',
      discord: c.discordToken && c.channelId ? 'on' : 'off',
      admins: (c.admins || []).length,
      groq: c.groqKey ? (c.groqModel || 'openai/gpt-oss-20b') : 'off',
      ai: c.aiReply === 'mention' ? 'mention' : c.aiReply ? 'on' : 'off'
    })
  }

  return {
    commands: [{
      pattern: /^!cmd\s+bridge(?:\s+(\S+))?(?:\s+(\S+))?(?:\s+(\S+))?$/i,
      run(m) {
        const [, what = '', a = '', b = ''] = m
        const w = what.toLowerCase()
        if (w === 'webhook' && /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(a)) set({ webhook: a })
        else if (w === 'discord' && a && /^\d+$/.test(b)) { set({ discordToken: a, channelId: b }); startGateway() }
        else if (w === 'admin' && /^\d+$/.test(a)) set({ admins: [...new Set([...(conf().admins || []), a])] })
        else if (w === 'admin' && /^off$/i.test(a)) set({ admins: [] })
        else if (w === 'groq' && a) set({ groqKey: a, groqModel: b || undefined })
        else if (w === 'ai' && /^(on|off|mention)$/i.test(a)) set({ aiReply: /^on$/i.test(a) ? 'all' : /^mention$/i.test(a) ? 'mention' : false })
        else if (w === 'off') { stopGateway(); settings.set({}) }
        else if (w) return ctx.info(ctx.L('bridgeUsage'))
        ctx.info(status())
      }
    }],
    onSpawn() { if (!gateway) startGateway() },
    // ゲームのチャット → Discord。「!ai 質問」には AI が答える
    onIncoming(sender, text) {
      if (!sender || ctx.isSelf(sender)) return
      toDiscord(`${sender} (MC)`, text)
      recent.push(`${sender}: ${text}`.slice(0, 200))
      if (recent.length > 8) recent.shift()
      const ai = /^!ai\s+(.+)/i.exec(text)
      if (ai) return answer(sender, ai[1])
      if (text.startsWith('!')) return
      // ai on: どの発言にも / ai mention: 名前を呼ばれたときだけ(@名前・名前が入っている)
      const reply = conf().aiReply
      const names = [ctx.username, ctx.bot?.gameName].filter(Boolean).map(n => n.toLowerCase())
      if (reply === true || reply === 'all' || (reply === 'mention' && names.some(n => text.toLowerCase().includes(n)))) answer(sender, text)
    },
    onPlayer(name, joined) { toDiscord('Minecraft', `${joined ? '🟢' : '🔴'} ${name}`) },
    __onDiscordMessage: onDiscordMessage, // (テスト用)
    onDeath(victim, killer, key) { toDiscord('Minecraft', `💀 ${victim}${killer ? ` ← ${killer}` : ''} (${key})`) }
    // (!cmd clear では消さない。鍵を入れ直すのが大変なので。消すのは !cmd bridge off)
  }
}
