// チャットの返事の言語・話の種類(chat-lang.js)を調べる
//   node test/chat-lang.js
const { detectLang, detectIntent, phrase, LANGS } = require('../src/core/chat-lang')

let bad = 0
const check = (label, ok, detail = '') => {
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : detail)
}

const cases = [
  ['こんにちは', 'ja', 'greet'], ['hello there', 'en', 'greet'], ['are you a bot?', 'en', 'bot'],
  ['hola amigo', 'es', 'greet'], ['obrigado mano', 'pt', 'thanks'], ['bonjour tout le monde', 'fr', 'greet'],
  ['danke dir', 'de', 'thanks'], ['ciao come stai', 'it', 'greet'], ['merhaba nasılsın', 'tr', 'greet'],
  ['terima kasih ya', 'id', 'thanks'], ['xin chào bạn', 'vi', 'greet'], ['cześć wszystkim', 'pl', 'greet'],
  ['привет всем', 'ru', 'greet'], ['你好', 'zh', 'greet'], ['안녕하세요', 'ko', 'greet'], ['مرحبا', 'ar', 'greet'],
  ['สวัสดีครับ', 'th', 'greet'], ['नमस्ते', 'hi', 'greet'], ['你在干什么', 'zh', 'doing'], ['где база', 'ru', 'where'],
  ['jajaja', 'es', 'laugh'], ["It 's been a while! How have you been? I' m enjoying", 'en', 'howareyou'], ['como estás?', 'es', 'howareyou'], ['ㅋㅋㅋ', 'ko', 'laugh'], ['ok', null, 'other'], ['www', null, 'laugh']
]
for (const [text, lang, intent] of cases) {
  check(`${text} → ${lang}/${intent}`, detectLang(text) === lang && detectIntent(text) === intent, `${detectLang(text)}/${detectIntent(text)}`)
}

// どの言語にも、どの話にも返事がある(名前が入る)
const intents = ['howareyou', 'greet', 'bye', 'thanks', 'bot', 'doing', 'where', 'insult', 'laugh', 'praise', 'question', 'other', 'help', 'owner', 'welcome', 'leave']
let missing = []
for (const lang of LANGS) for (const intent of intents) {
  const text = phrase(lang, intent, { name: 'Steve', me: 'BotA', task: '木を集める' })
  if (!text || /\{\w+\}/.test(text)) missing.push(`${lang}/${intent}`)
}
check(`${LANGS.length} 言語すべてに返事がある`, missing.length === 0, missing.join(', '))
check('挨拶に名前が入る', phrase('es', 'greet', { name: 'Steve' }).includes('Steve'))
check('知らない言語(チェコ語)も日本語以外で返す', !['ja', null].includes(detectLang('Dobrý den, jak se máš')))
check('漢字だけの日本語(体力 満腹)は中国語にしない', detectLang('体力 20/20 満腹 20/20 防具 0') === null)
check('中国語にしかない字があれば中国語', detectLang('谢谢') === 'zh' && detectLang('好的吗') === 'zh')
check('知らない文字(ジョージア語)は英語', detectLang('გამარჯობა') === 'en')

if (bad) {
  console.log(`❌ ${bad} 件おかしい`)
  process.exit(1)
}
console.log('✅ チャットの言語 OK')
