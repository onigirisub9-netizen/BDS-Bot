// ============================================================
// bot 自身が WebSocket につなぐ(Minecraft の /connect と同じ動きを、bot がする)
//
// 起動すると自動でつなぐ。つなぎ先は、ふつうは bot 自身の WebSocket のサーバー(wsserver.js)。
// !cmd ws connect ws://アドレス:ポート でほかの WebSocket のツールにもつなげる(覚えておく)。切れたら 5 秒後につなぎ直す。
//
// つながったら、本物の Minecraft と同じように:
//   commandRequest(コマンドの依頼)→ bot がサーバーで打つ(getlocalplayername・list は bot が答える。tellraw @s はアプリのチャット欄に出す)
//   subscribe PlayerMessage → bot が見たプレイヤーのチャットを、PlayerMessage の知らせとして送る
//   enableencryption → 断る(暗号化なしでつなぐ)
//
//   !cmd ws                 今の様子
//   !cmd ws connect URL     つなぎ先を変える(空・own なら bot 自身のサーバー)
//   !cmd ws off / on        つながない・つなぐ
// ============================================================

const crypto = require('crypto')

function startWsClient(ctx, { ownPort }) {
  let WebSocket
  try { WebSocket = require('ws') } catch (_) { return null }
  const settings = ctx.settings.section('wsconnect', { on: true, url: '' })
  const status = { url: null, connected: false }
  const subscribed = new Set()
  let ws = null
  let retry = null
  const log = text => console.log(`🔗 ${text}`)

  const target = () => settings.get().url || (ownPort() ? `ws://127.0.0.1:${ownPort()}` : null)

  function connect() {
    clearTimeout(retry)
    if (!settings.get().on) return
    const url = target()
    if (!url) { retry = setTimeout(connect, 1000); return }
    status.url = url
    let socket
    try { socket = new WebSocket(url) } catch (e) {
      log(ctx.L('wsClientFail', { url, error: e.message }))
      retry = setTimeout(connect, 5000)
      return
    }
    ws = socket
    subscribed.clear()
    socket.on('open', () => {
      status.connected = true
      log(ctx.L('wsClientOpen', { url }))
    })
    socket.on('message', data => {
      let msg
      try { msg = JSON.parse(String(data)) } catch (_) { return }
      onMessage(socket, msg)
    })
    const closed = () => {
      if (ws !== socket) return
      ws = null
      if (status.connected) log(ctx.L('wsClientClosed', { url }))
      status.connected = false
      if (settings.get().on) retry = setTimeout(connect, 5000)
    }
    socket.on('close', closed)
    socket.on('error', () => {})
  }

  const reply = (socket, requestId, body) => {
    if (socket.readyState !== 1) return
    socket.send(JSON.stringify({ header: { version: 1, requestId, messagePurpose: 'commandResponse', messageType: 'commandResponse' }, body }))
  }

  function onMessage(socket, msg) {
    const h = msg.header || {}
    const body = msg.body || {}
    if (h.messagePurpose === 'subscribe') { subscribed.add(body.eventName); return }
    if (h.messagePurpose === 'unsubscribe') { subscribed.delete(body.eventName); return }
    if (h.messagePurpose !== 'commandRequest') return
    const line = String(body.commandLine || '').replace(/^\//, '').trim()
    const bot = ctx.bot
    const me = bot?.gameName || ctx.username
    // 暗号化は断る(暗号化なしでつなぐ)
    if (/^enableencryption\b/i.test(line)) return reply(socket, h.requestId, { statusCode: -1, statusMessage: 'encryption not supported' })
    if (/^getlocalplayername$/i.test(line)) return reply(socket, h.requestId, { statusCode: 0, localplayername: me })
    if (/^list$/i.test(line)) {
      const names = [me, ...[...(bot?.online || [])].filter(n => !ctx.isSelf(n))]
      return reply(socket, h.requestId, { statusCode: 0, statusMessage: `There are ${names.length} players online:\n${names.join(', ')}`, players: names.join(', ') })
    }
    // 本人にだけ見える文は、アプリのチャット欄に出す(サーバーには送らない)
    const tellraw = /^tellraw\s+@s\s+(.+)$/i.exec(line)
    if (tellraw) {
      try { log((JSON.parse(tellraw[1]).rawtext || []).map(r => r.text || '').join('').replace(/§./g, '')) } catch (_) {}
      return reply(socket, h.requestId, { statusCode: 0 })
    }
    if (!bot?.spawned) return reply(socket, h.requestId, { statusCode: -1, statusMessage: ctx.L('notSpawned') })
    bot.runCommand('/' + line)
    reply(socket, h.requestId, { statusCode: 0, statusMessage: '' })
  }

  // bot が見たプレイヤーのチャット → PlayerMessage
  function onChat(sender, message) {
    if (!ws || ws.readyState !== 1 || !subscribed.has('PlayerMessage') || !sender) return
    ws.send(JSON.stringify({
      header: { version: 1, requestId: crypto.randomUUID(), messagePurpose: 'event', messageType: 'event', eventName: 'PlayerMessage' },
      body: { message, sender, type: 'chat', receiver: '' }
    }))
  }

  // !cmd ws …
  function command(text) {
    const m = /^!cmd\s+ws(?:\s+(\S+)(?:\s+(\S+))?)?$/i.exec(text)
    if (!m) return false
    const what = (m[1] || '').toLowerCase()
    if (what === 'off') {
      settings.update({ on: false })
      if (ws) ws.close()
    } else if (what === 'on') {
      settings.update({ on: true })
      connect()
    } else if (what === 'connect') {
      const url = !m[2] || /^own$/i.test(m[2]) ? '' : (/^wss?:\/\//.test(m[2]) ? m[2] : `ws://${m[2]}`)
      settings.set({ on: true, url })
      if (ws) ws.close()
      connect()
    }
    ctx.info(settings.get().on ? ctx.L('wsClientStatus', { url: target() || '?', state: status.connected ? ctx.L('wsOn') : ctx.L('wsOff') }) : ctx.L('wsClientDisabled'))
    return true
  }

  setTimeout(connect, 1500)
  return { status, onChat, command }
}

module.exports = { startWsClient }
