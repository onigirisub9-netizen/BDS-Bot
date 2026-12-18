// ============================================================
// 「💬 チャット: オフ」のときに止めるもの
//
// オフ = bot からチャットとして外に出るものは全部止める(管理画面のボタン・!cmd autochat off・CHAT=0)。
//   - ふつうの発言(bot.chat): 自分から話す・返事・アプリから打った文・loop・オウム返し・mention・Discord から など全部
//   - チャットになるコマンド: /tell /msg /w /say /me など(人やみんなに文が届く)
// チャットにならないコマンド(/login・/server・/spawn など)は止めない(サーバーに入る・移るのに要る)
// ============================================================

// (/mail は送る mail send だけ。/mail read などは止めない。1文字の /t は Towny の町コマンドと重なるので入れない)
const NAMES = '(?:tell|msg|w|whisper|say|me|tellraw|teammsg|tm|r|reply|m|pm|dm|message|shout|broadcast|bc|mail\\s+send|party\\s+chat|p\\s+chat|pc|ac|sc|gc)'
// 名前空間付き(/minecraft:say など)も同じ
const CHAT_COMMANDS = new RegExp(`^(?:[a-z0-9_.-]+:)?${NAMES}(\\s|$)`, 'i')
const EXECUTE = /^(?:[a-z0-9_.-]+:)?execute$/i
const SECRET_NAMES = /^(?:[a-z0-9_.-]+:)?(?:login|l|log|register|reg|unregister|unreg|changepassword|changepass|cp|auth)$/i
const MAX_TOKENS = 400
const MAX_CHARS = 20000
// 座標の成分 1 つ(~ ~1 ^-2 10 -3.5 .5 など)。前から順に 1 つずつ読む(繰り返しの入れ子にすると、
// 数字が長く続いて最後が座標でない入力で、とても遅くなる。Gemini・Codex の指摘で確かめた)
const COORD_PART = /[~^](?:-?(?:\d+(?:\.\d*)?|\.\d+))?|-?(?:\d+(?:\.\d*)?|\.\d+)/y
// 座標のトークンなら成分の数、そうでなければ 0(「~~~」「~1~-1~」のように詰めて書いても数える)
function coordParts(text) {
  let n = 0, at = 0
  while (at < text.length) {
    COORD_PART.lastIndex = at
    const m = COORD_PART.exec(text)
    if (!m || !m[0]) return 0
    at = COORD_PART.lastIndex
    n++
  }
  return n
}

// 空白で区切る。ただし [ ] { } と "…"・'…' の中の空白では切らない(セレクター @e[name="a b"] は 1 つ)
function tokens(text) {
  const out = []
  let cur = '', start = 0, depth = 0, quote = null
  let lastMark = '' // セレクターの中で、空白を除いた直前の文字
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < text.length) cur += text[++i]
      else if (ch === quote) quote = null
      continue
    }
    // (引用符は、単語の頭か、セレクターの中の = : [ { , の直後だけ。don't の ' では区切りを止めない)
    // (NBT パスの foo."a[b" のように . の直後も引用符)
    if ((ch === '"' || ch === "'") && (!cur || cur.endsWith('.') || (depth > 0 && '=:[{,'.includes(lastMark)))) { if (!cur) start = i; quote = ch; cur += ch; continue }
    if (!/\s/.test(ch)) lastMark = ch
    if ('[{'.includes(ch)) depth++
    if (']}'.includes(ch)) depth = Math.max(0, depth - 1)
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push({ text: cur, at: start }); cur = ''; continue }
    if (!cur) start = i
    cur += ch
  }
  if (cur) out.push({ text: cur, at: start })
  return out
}

// 先頭の / と空白を外したコマンド
function bare(command) {
  return String(command == null ? '' : command).trim().replace(/^\/+\s*/, '')
}

// /execute の中で動くかもしれないコマンドの始まり(トークンの番号)を、考えられるだけ全部挙げる。
// 文法を最後まで読むのは無理(プレイヤー名が run・as のこともある)なので、迷ったら「動くかもしれない」に入れる
//   新しい書き方: run の直後(どの run でも)
//   昔の書き方:   /execute 対象 x y z [detect x y z ブロック データ] コマンド
// 座標 3 つ分のトークンを i から読んで、次の番号を返す(座標でなければ -1)
function skipCoords(t, i) {
  let n = 0
  while (n < 3 && t[i]) { const k = coordParts(t[i].text); if (!k) break; n += k; i++ }
  return n === 3 ? i : -1
}

function executeStarts(t, from) {
  const starts = []
  for (let i = from + 1; i < t.length; i++) if (/^run$/i.test(t[i - 1].text)) starts.push(i)
  // 昔の書き方として読めるとき(対象のあとに座標が 3 つ)だけ、その後ろも見る
  let i = skipCoords(t, from + 2)
  if (i > 0) {
    if (t[i] && /^detect$/i.test(t[i].text)) { const j = skipCoords(t, i + 1); i = j > 0 ? j + 2 : -1 }
    if (i > 0) starts.push(i)
  }
  return starts.filter(k => k < t.length)
}

function isChatCommand(command) {
  const c = bare(command)
  if (CHAT_COMMANDS.test(c)) return true
  // 長すぎる /execute は区切る前に止める側へ(読むのに時間がかかるので)
  if (/^(?:[a-z0-9_.-]+:)?execute(\s|$)/i.test(c) && c.length > MAX_CHARS) return true
  const t = tokens(c)
  if (!t.length || !EXECUTE.test(t[0].text)) return false
  // 長すぎる /execute は読み切らずに止める側へ(チャットとみなす)
  if (t.length > MAX_TOKENS) return true
  // 入れ子の /execute も、出てきた所から同じように見る(ループ。どれかが発言なら止める)
  const seen = new Set()
  const queue = [0]
  while (queue.length) {
    const from = queue.shift()
    for (const i of executeStarts(t, from)) {
      if (seen.has(i)) continue
      seen.add(i)
      const rest = c.slice(t[i].at).replace(/^\/+\s*/, '')
      if (CHAT_COMMANDS.test(rest)) return true
      if (EXECUTE.test(t[i].text.replace(/^\/+/, ''))) queue.push(i)
    }
  }
  return false
}

// ログに出すとき、/login・/register などの合言葉を伏せる(改行のあとも全部)。
// /execute の中に login などの言葉があれば、その後ろを全部伏せる(読み違えても漏れない側へ)
function maskSecret(text) {
  const s = String(text)
  const lead = s.match(/^\s*\/*\s*/)[0]
  const c = s.slice(lead.length)
  // (長いときは中身を一切出さない。先頭だけでも /login の合言葉が入りうる)
  if (c.length > MAX_CHARS) return `(${c.length}文字の長い文なので省略)`
  const t = tokens(c)
  if (!t.length) return s
  const isExecute = EXECUTE.test(t[0].text)
  const first = t.findIndex((x, i) => (i === 0 || isExecute) && SECRET_NAMES.test(x.text.replace(/^\/+/, '')))
  if (first < 0 || !t[first + 1]) return s
  return lead + c.slice(0, t[first + 1].at) + '***'
}

// オフかどうか(CHAT=0 か、アプリの設定 autochat がオフ)
function chatOff(env, app) {
  return (env && env.CHAT) === '0' || !!(app && app.allowSay && !app.allowSay())
}

module.exports = { isChatCommand, chatOff, maskSecret }
