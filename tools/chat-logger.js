// ============================================================
// チャットの見張り役: サーバーに入って、届いたメッセージを全部ログに書くだけ
// (BDS はチャットを server.log に出さないため)
//
// 使い方: node chat-logger.js >> chat.log
//   CHATLOG_NAME で名前を変えられる(既定は ChatLog)
// ============================================================

const { createClient } = require('../src/core/bedrock-client')
const { detectVersion } = require('../src/core/version')

const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 19132)
const USERNAME = process.env.CHATLOG_NAME || 'ChatLog'

const time = () => new Date().toLocaleTimeString('ja-JP', { hour12: false })
const clean = s => String(s ?? '').replace(/§./g, '')

// tellraw などの {"rawtext":[...]} を文字にする
function rawText(message) {
  try {
    const walk = parts => (parts || []).map(r => r.text ?? (r.translate ? `${r.translate}${r.with ? '(' + (Array.isArray(r.with) ? r.with.join(', ') : walk(r.with.rawtext)) + ')' : ''}` : '')).join('')
    return walk(JSON.parse(message).rawtext)
  } catch (_) {
    return message
  }
}

function format(p) {
  switch (p.type) {
    case 'chat': return `💬 <${clean(p.source_name)}> ${clean(p.message)}`
    case 'whisper': return `🤫 ${clean(p.source_name)} → ${clean(p.message)}`
    case 'announcement': return `📢 [${clean(p.source_name)}] ${clean(p.message)}`
    case 'json': case 'json_whisper': case 'json_announcement': return `📜 (${p.type}) ${clean(rawText(p.message))}`
    case 'translation': case 'popup': case 'jukebox_popup':
      return `📝 (${p.type}) ${clean(p.message)}${p.parameters?.length ? ' [' + p.parameters.map(clean).join(', ') + ']' : ''}`
    default: return `📝 (${p.type}) ${clean(p.message)}`
  }
}

let version
function connect() {
  console.log(`[${time()}] 🔌 接続中 (${USERNAME}, ${version})`)
  const client = createClient({ host: HOST, port: PORT, username: USERNAME, version })
  let done = false
  const retry = why => {
    if (done) return
    done = true
    console.log(`[${time()}] 🔌 切断(${why}) → 10秒後に再接続`)
    try { client.close() } catch (_) {}
    setTimeout(connect, 10000)
  }
  const watchdog = setTimeout(() => retry('入れない'), 60000)
  client.on('spawn', () => { clearTimeout(watchdog); console.log(`[${time()}] ✅ 入った`) })
  client.on('text', p => {
    // tip(画面下の小さい表示)は毎秒出るアドオンもあるので、同じものは続けて書かない
    const line = format(p)
    if (p.type === 'tip' && line === client.lastTip) return
    if (p.type === 'tip') client.lastTip = line
    console.log(`[${time()}] ${line}`)
  })
  client.on('kick', p => console.log(`[${time()}] 👢 キック: ${clean(p.message || p.reason)}`))
  client.on('error', err => { console.log(`[${time()}] ❌ ${err.message}`); retry('エラー') })
  client.on('close', () => retry('close'))
}

detectVersion(HOST, PORT, '1.26.51').then(r => { version = r.version; connect() })
