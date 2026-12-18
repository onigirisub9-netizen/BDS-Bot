// bot 自身が WebSocket につなぐ(/connect と同じ動き): 持ち主のチャットの !cmd … を、WebSocket を通って bot が打つ
const os = require('os')
const fs = require('fs')
const path = require('path')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wsc-test-'))
process.env.BOT_LANG_FIXED = 'ja'
process.env.WS_PORT = String(19800 + Math.floor(Math.random() * 150))
const assert = require('assert')
const { createApp } = require('../src/app')

const ran = []
const logs = []
const origLog = console.log
console.log = (...a) => logs.push(a.join(' '))
const fakeBot = {
  spawned: true, spawnedAt: Date.now() - 60000, client: {}, gameName: 'BotA', online: new Set(['BotA', 'Alice', 'Bob', 'Boss']),
  runCommand(c) { ran.push(c) }, chat() {}, commands: { handle: () => true }
}
const app = createApp({ username: 'BotA', getBot: () => fakeBot, isSelf: n => n === 'BotA', isOwner: n => n === 'Boss', team: [], owners: ['Boss'] })
app.start()
const wait = ms => new Promise(r => setTimeout(r, ms))
let ok = 0
const check = (label, cond) => { assert(cond, label); ok++; origLog(`✅ ${label}`) }

;(async () => {
  for (let i = 0; i < 100 && !logs.some(l => /bot が WebSocket につないだ/.test(l)); i++) await wait(50)
  await wait(500)
  check('bot が自分で WebSocket につないだ(/connect をしなくてよい)', logs.some(l => /bot が WebSocket につないだ/.test(l)) && app.wsStatus().connected)
  check('つないだ相手は bot(名前を答えた)', app.wsStatus().player === 'BotA')
  app.onIncoming('Boss', '!cmd /me やあ'); await wait(300)
  check('持ち主の !cmd /コマンド を bot が打つ', ran.includes('/me やあ'))
  app.onIncoming('Alice', '!cmd /me ほかの人'); await wait(300)
  check('持ち主でない人の !cmd は打たない', !ran.includes('/me ほかの人'))
  app.onIncoming('Boss', '!cmd repeat 3 50ms /say れんぞく'); await wait(800)
  check('repeat で続けて3回', ran.filter(c => c === '/say れんぞく').length === 3)
  app.onIncoming('Boss', '!cmd all /w やあ'); await wait(1200)
  check('all は bot 以外の全員に', ['Alice', 'Bob', 'Boss'].every(n => ran.includes(`/w "${n}" やあ`)) && !ran.includes('/w "BotA" やあ'))
  check('本人にだけ見える文は、サーバーに送らずアプリのチャット欄に出す', !ran.some(c => c.startsWith('/tellraw')) && logs.some(l => /続けて打ちます/.test(l)))
  app.handle('!cmd ws off'); await wait(300)
  check('!cmd ws off でつながない', !app.wsStatus().connected)
  app.handle('!cmd ws on'); await wait(2500)
  check('!cmd ws on でつなぎ直す', app.wsStatus().connected)
  console.log = origLog
  console.log(`✅ bot の WebSocket ${ok} 件 OK`)
  process.exit(0)
})().catch(e => { console.log = origLog; console.log('❌', e.message); console.log(logs.slice(-10).join('\n')); process.exit(1) })
