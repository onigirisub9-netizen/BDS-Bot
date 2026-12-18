// /connect(WebSocket): Minecraft の代わりの試験用クライアントでつないで、! の文がコマンドになるか
const os = require('os')
const fs = require('fs')
const path = require('path')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-test-'))
process.env.BOT_LANG_FIXED = 'ja'
process.env.WS_PORT = String(19400 + Math.floor(Math.random() * 400))
const assert = require('assert')
const WebSocket = require('ws')
const { createSettings } = require('../src/app/settings')
const { startWsServer } = require('../src/app/wsserver')
const { L } = require('../src/i18n/lang')

const logs = []
const origLog = console.log
console.log = (...a) => logs.push(a.join(' '))
const botHandled = []
const ctx = { username: 'Tester', bot: { online: new Set(['Me', 'Alice', 'Bob']) }, L, settings: createSettings('Tester') }
const state = startWsServer(ctx, { handleBot: t => botHandled.push(t) })

// 試験用の「Minecraft」: コマンドを受けたら返事をする
const crypto = require('crypto')
function fakeMinecraft({ encrypt = true } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${process.env.WS_PORT}`)
  const commands = []
  let subscribed = false
  let cipher = null, decipher = null
  const reply = obj => ws.send(cipher ? cipher.update(Buffer.from(JSON.stringify(obj))) : JSON.stringify(obj))
  ws.on('message', (data, isBinary) => {
    const m = JSON.parse(decipher && isBinary ? decipher.update(data).toString() : String(data))
    // 暗号化の申し出: 鍵を交換して返事をし、ここから先を暗号化する(本物の Minecraft と同じ)
    const enc = /^enableencryption "([^"]+)" "([^"]+)"$/.exec(m.body?.commandLine || '')
    if (enc) {
      if (!encrypt) return reply({ header: { requestId: m.header.requestId, messagePurpose: 'commandResponse', version: 1 }, body: { statusCode: -1 } })
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
      const peer = crypto.createPublicKey({ key: Buffer.from(enc[1], 'base64'), format: 'der', type: 'spki' })
      const secret = crypto.diffieHellman({ privateKey, publicKey: peer })
      const key = crypto.createHash('sha256').update(Buffer.concat([Buffer.from(enc[2], 'base64'), secret])).digest()
      reply({ header: { requestId: m.header.requestId, messagePurpose: 'commandResponse', version: 1 }, body: { statusCode: 0, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } })
      cipher = crypto.createCipheriv('aes-256-cfb8', key, key.subarray(0, 16))
      decipher = crypto.createDecipheriv('aes-256-cfb8', key, key.subarray(0, 16))
      encrypted = true
      return
    }
    if (m.header.messagePurpose === 'subscribe') { subscribed = m.body.eventName === 'PlayerMessage'; return }
    const line = m.body.commandLine
    commands.push(line)
    let body = { statusCode: 0, statusMessage: 'ok' }
    if (line === 'getlocalplayername') body = { statusCode: 0, localplayername: 'Me' }
    if (line === 'list') body = { statusCode: 0, statusMessage: 'There are 3/10 players online:\nMe, Alice, Bob' }
    if (line.startsWith('badcommand')) body = { statusCode: -2147483648, statusMessage: '不明なコマンド' }
    reply({ header: { requestId: m.header.requestId, messagePurpose: 'commandResponse', version: 1 }, body })
  })
  let encrypted = false
  const say = (message, sender = 'Me') => reply({ header: { messagePurpose: 'event', eventName: 'PlayerMessage', version: 1 }, body: { message, sender, type: 'chat' } })
  return { ws, commands, say, subscribed: () => subscribed, encrypted: () => encrypted }
}
const wait = ms => new Promise(r => setTimeout(r, ms))
let ok = 0
const check = (label, cond) => { assert(cond, label); ok++; origLog(`✅ ${label}`) }

;(async () => {
  for (let i = 0; i < 50 && !state.port; i++) await wait(20)
  check('サーバーが立った', state.port === Number(process.env.WS_PORT))
  // 既定ではこの機械からだけ: LAN のアドレスからはつなげない(同じ Wi-Fi の人が !bot で bot を動かせない)
  const lan = Object.values(require('os').networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal)
  if (lan) {
    const refused = await new Promise(res => {
      const w = new WebSocket(`ws://${lan.address}:${process.env.WS_PORT}`)
      w.on('open', () => { w.close(); res(false) })
      w.on('error', () => res(true))
    })
    check(`ほかの機械(${lan.address})からはつなげない`, refused)
  }
  let mc = fakeMinecraft()
  await wait(400)
  check('つなぐと、暗号化してから、チャットを受け取る設定と自分の名前を聞く', mc.encrypted() && mc.subscribed() && mc.commands.includes('getlocalplayername') && state.player === 'Me')
  mc.say('!cmd /me やあ'); await wait(200)
  check('!cmd /コマンド を自分として打つ', mc.commands.includes('me やあ'))
  mc.say('!cmd /me ほかの人', 'Alice'); await wait(200)
  check('ほかの人の ! の文では打たない', !mc.commands.includes('me ほかの人'))
  mc.say('!cmd repeat 3 50ms /say れんぞく'); await wait(800)
  check('repeat で続けて3回', mc.commands.filter(c => c === 'say れんぞく').length === 3)
  mc.say('!cmd all /w やあ'); await wait(1000)
  check('all は自分以外の全員に(/list から)', mc.commands.includes('w "Alice" やあ') && mc.commands.includes('w "Bob" やあ') && !mc.commands.includes('w "Me" やあ'))
  mc.say('!cmd badcommand'); await wait(300)
  check('失敗したら自分にだけ知らせる', mc.commands.some(c => c.startsWith('tellraw @s') && c.includes('不明なコマンド')))
  mc.say('!bot !cmd scan'); await wait(200)
  check('!bot は bot に渡す', botHandled.includes('!cmd scan'))
  mc.say('!cmd auto /time set day'); await wait(200)
  mc.ws.close(); await wait(300)
  check('切れたら知らせる', !state.connected)
  mc = fakeMinecraft(); await wait(1200)
  check('つなぎ直すと auto のコマンドを打つ', mc.commands.includes('time set day'))
  mc.say('!cmd clear'); await wait(300)
  check('clear で auto が消える', JSON.parse(fs.readFileSync(path.join(process.env.BOT_DATA_DIR, 'wsauto-Tester.json'))).length === 0)
  mc.ws.close(); await wait(300)
  mc = fakeMinecraft({ encrypt: false }); await wait(800)
  mc.say('!cmd /say 暗号化なし'); await wait(300)
  check('暗号化しない Minecraft でも使える', !mc.encrypted() && mc.commands.includes('say 暗号化なし'))
  console.log = origLog
  console.log(`✅ WebSocket ${ok} 件 OK`)
  process.exit(0)
})().catch(e => { console.log = origLog; console.log('❌', e.message); process.exit(1) })
