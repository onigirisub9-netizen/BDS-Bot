// Discord・AI の中継(features/bridge.js)を、通信をにせものにして確かめる
//   node test/bridge.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'))
const { createSettings } = require('../src/app/settings')
const { L } = require('../src/i18n/lang')
const bridge = require('../src/app/features/bridge')

const sent = []
const said = []
const handled = []
global.fetch = async (url, opt) => {
  const body = JSON.parse(opt.body)
  sent.push({ url, body })
  if (/groq/.test(url)) return { ok: true, json: async () => ({ choices: [{ message: { content: 'こんにちは!' } }] }) }
  return { ok: true, json: async () => ({}) }
}
const ctx = {
  username: 'T', L, settings: createSettings('T'), info: () => {}, isSelf: n => n === 'Bot',
  bot: { spawned: true, chat: m => said.push(m) }, handle: t => handled.push(t)
}
const f = bridge(ctx)
const run = text => { for (const c of f.commands) { const m = c.pattern.exec(text); if (m) return c.run(m, text) } throw new Error('合わない: ' + text) }
const wait = () => new Promise(r => setTimeout(r, 20))

;(async () => {
  let ok = 0
  const check = (label, cond) => { assert.ok(cond, label); ok++; console.log('✅', label) }

  f.onIncoming('Alex', 'やあ')
  check('設定がなければ何も送らない', sent.length === 0)

  run('!cmd bridge webhook https://example.com/api/webhooks/1/x')
  check('Discord 以外の Webhook は受け付けない', !ctx.settings.section('bridge', {}).get().webhook)
  run('!cmd bridge webhook https://discord.com/api/webhooks/123/abc')
  f.onIncoming('Alex', 'やあ')
  f.onIncoming('Bot', '自分の発言')
  f.onIncoming(null, 'お知らせ')
  check('ゲームの発言を Webhook に送る(自分・お知らせは送らない)', sent.length === 1 && sent[0].body.username === 'Alex (MC)' && sent[0].body.content === 'やあ')
  check('メンションは鳴らさない', sent[0].body.allowed_mentions.parse.length === 0)

  f.onPlayer('Steve', true)
  f.onDeath('Steve', 'zombie', 'death.attack.mob')
  check('入退室・死亡も送る', sent[1].body.content === '🟢 Steve' && /💀 Steve ← zombie/.test(sent[2].body.content))

  sent.length = 0
  f.onIncoming('Alex', '!ai 元気?')
  await wait()
  check('鍵がなければ AI は答えない', said.length === 0)
  run('!cmd bridge groq gsk_test')
  f.onIncoming('Alex', '!ai 元気?')
  await wait()
  check('!ai に AI が答えて、ゲームと Discord に出す', said[0] === 'こんにちは!' && sent.some(s => /groq/.test(s.url)) && sent.some(s => s.body.content === '🤖 こんにちは!'))
  const groqCall = sent.find(s => /groq/.test(s.url))
  check('AI に質問の本文を渡す(だれが言ったかも)', groqCall.body.messages.at(-1).content === 'Alex: 元気?')
  check('考える部分の字数も見込む(本文が空にならない)', groqCall.body.reasoning_effort === 'low' && groqCall.body.max_tokens >= 600)
  said.length = 0
  f.onIncoming('Alex', 'ふつうの発言')
  await wait()
  check('ふつうの発言には、ai on にしないと答えない', said.length === 0)

  // 名前を呼ばれたときだけ答える
  run('!cmd bridge ai mention')
  await new Promise(r => setTimeout(r, 3100)) // (続けて聞かない待ち)
  said.length = 0
  f.onIncoming('Alex', 'だれかいる?')
  await wait()
  check('mention: 名前がなければ答えない', said.length === 0)
  f.onIncoming('Alex', 'ねえ T、元気?')
  await wait()
  check('mention: 名前を呼ばれたら答える', said.length === 1)
  const ctxCall = sent.filter(s => /groq/.test(s.url)).at(-1)
  check('mention: 最近のチャットも AI に渡す', ctxCall.body.messages.some(m => /だれかいる/.test(m.content)))
  run('!cmd bridge ai off')

  // Discord から
  run('!cmd bridge discord TOKEN 555')
  ctx.bot.chat = m => said.push(m)
  const msg = (content, extra = {}) => ({ channel_id: '555', content, author: { id: '9', username: 'dan' }, ...extra })
  const onMsg = f.__onDiscordMessage
  check('Discord のメッセージを受け取る関数がある(テスト用)', typeof onMsg === 'function')
  onMsg(msg('こんにちは'))
  check('Discord の発言をゲームに出す', said.at(-1) === '[Discord] dan: こんにちは')
  onMsg(msg('!cmd /kill @a'))
  check('admin でない人の !cmd は打たない', handled.length === 0)
  run('!cmd bridge admin 9')
  onMsg(msg('!cmd /time set day'))
  check('admin の人の !cmd は打つ', handled[0] === '!cmd /time set day')
  const before = said.length
  onMsg(msg('別のチャンネル', { channel_id: '1' }))
  onMsg(msg('bot の発言', { author: { id: '2', username: 'x', bot: true } }))
  onMsg(msg('自分の Webhook', { webhook_id: '123' }))
  check('ほかのチャンネル・bot・自分の Webhook は出さない', said.length === before)

  run('!cmd bridge off')
  check('off で設定を全部消す', Object.keys(ctx.settings.section('bridge', {}).get()).length === 0)
  console.log(`✅ Discord・AI の中継 ${ok} 個 OK`)
  process.exit(0)
})()
