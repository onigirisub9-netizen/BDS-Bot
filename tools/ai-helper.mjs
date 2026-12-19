// サイト・GitHub に来た質問やリクエストに、AI(Claude)が最初の返事を書く
// GitHub Actions(.github/workflows/ai-helper.yml)から動かす。返事の文を標準出力に出すだけで、コードは変えない
// 使い方: TITLE=... BODY=... KIND=issue|discussion node tools/ai-helper.mjs
import Anthropic from '@anthropic-ai/sdk'

import { SYSTEM, title, body, userText } from './ai-helper-prompt.mjs'
if (!title && !body) process.exit(0)

const client = new Anthropic()
const res = await client.beta.messages.create({
  model: 'claude-opus-5-5',
  max_tokens: 4000,
  output_config: { effort: 'low' },
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
  messages: [{ role: 'user', content: userText }],
})
if (res.stop_reason === 'refusal') process.exit(0)
const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
if (text) process.stdout.write(text)
