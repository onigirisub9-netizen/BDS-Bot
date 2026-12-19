// サポート AI の Groq 版(Claude の鍵が無く、GROQ_API_KEY があるときに使う)
// Groq の OpenAI 互換の受け口に送り、返事の文を標準出力に出すだけ。モデルは GROQ_MODEL で変えられる
import { systemFor, title, body, userText } from './ai-helper-prompt.mjs'
if (!title && !body) process.exit(0)

const model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b'
// 無料の枠は 1 分あたりのトークンが少ない(8000)ので、関係のある説明書だけを短くして送る
const system = systemFor(Number(process.env.GROQ_DOC_CHARS || 7000))
const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.GROQ_API_KEY },
  body: JSON.stringify({ model, max_tokens: 1500, messages: [{ role: 'system', content: system }, { role: 'user', content: userText }] }),
})
if (!r.ok) { console.error('Groq', r.status, (await r.text()).slice(0, 500)); process.exit(1) }
const j = await r.json()
const text = (j.choices?.[0]?.message?.content || '').trim()
if (text) process.stdout.write(text)
