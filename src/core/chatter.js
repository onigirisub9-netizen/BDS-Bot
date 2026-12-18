// ============================================================
// おしゃべり(仲間どうしの自由なチャット)
//
//  - ふだんのひと言: ときどき、役割や今やっていることに合わせてつぶやく
//  - 出来事への反応: ダイヤ・エンチャント・家の完成・死んだ・夜と朝など
//  - 仲間への返事: 仲間の発言に、ときどき返事をする
// しゃべりすぎないよう、1人あたり45秒に1回まで。返事は90秒に1回まで。
// ============================================================

const pick = list => list[Math.floor(Math.random() * list.length)]

// 役割ごとのひと言
const IDLE = {
  miner: ['ダイヤどこかな〜', '今日も掘るよ!', '洞窟って落ち着くね', 'つるはしの調子いい感じ', '鉄、けっこう集まってきた'],
  builder: ['このへん平らにしたいな', '木こり楽しい', '家の形どうしよう', '苗木植えとこ', '整地って終わらないね'],
  farmer: ['畑の様子見てくる', '小麦そろそろかな', '牛さんかわいい', 'パン焼けたらいいのに', 'にんじん植えよっと'],
  guard: ['見回り中!', '異常なし!', '夜は気をつけてね', 'クリーパーは任せて', 'みんなのことは守るよ'],
  explorer: ['あっちに何があるかな', 'いい景色!', '新しい場所見つけた', '迷子にならないようにしなきゃ', '村とかないかな']
}

// 今の作業(survival の task の言葉)に合わせたひと言
const TASK_LINES = [
  [/木|丸太/, ['木を切ってるよ', 'いい木があった']],
  [/石/, ['石集め中〜', '丸石いっぱい']],
  [/ダイヤ|ブランチ|鉄|石炭|ore/, ['掘ってる最中!', 'もうすぐ何か出そう']],
  [/寝/, ['おやすみ〜', 'ねむい…']],
  [/チェスト|しまう/, ['荷物整理中', 'チェストぱんぱん']],
  [/建|壁|屋根|家/, ['建築中!', 'いい感じに建ってきた']],
  [/畑|収穫|種/, ['畑仕事中', '収穫したよ']],
  [/探索/, ['探検中!', '遠くまで来ちゃった']]
]

// 出来事ごとのセリフ
const EVENTS = {
  diamond: ['ダイヤ見つけた!!', 'やった、ダイヤ!', 'キラキラしてる…ダイヤだ!'],
  enchant: ['エンチャントできた!', '装備が強くなったよ', 'キラキラになった'],
  house: ['家ができた!', '新しい家完成〜', 'おうちできたよ'],
  died: ['やられた…', 'うわー、死んじゃった', 'くやしい!', '持ち物落としちゃった…'],
  night: ['夜になったね、気をつけて', 'もう暗いね', 'モンスター出てくる時間だ'],
  morning: ['おはよう!', '朝だ〜', 'いい天気!'],
  kill: ['倒した!', 'よし!', 'もう大丈夫']
}

// 仲間への返事
const REPLIES = ['いいね!', 'がんばって〜', 'わかる', 'すごい!', 'ありがとう!', 'こっちもがんばる', 'えらい!', 'へえ〜', 'ナイス!', 'ふふ']
const REPLY_TO = [
  [/ダイヤ/, ['いいなー!', 'すごい!ダイヤ!', '分けて〜']],
  [/やられ|死ん|くやし/, ['大丈夫?', 'ドンマイ!', '物資持ってくよ']],
  [/おやすみ|ねむ/, ['おやすみ〜']],
  [/おはよう|朝/, ['おはよう!']],
  [/できた|完成/, ['おめでとう!', 'すごい!']]
]

class Chatter {
  constructor(bot) {
    this.bot = bot
    this.lastSaid = 0
    this.lastReply = 0
    this.nextIdle = Date.now() + 60000 + Math.random() * 120000
    this.wasNight = null
  }

  // 45秒に1回まで
  say(text) {
    if (!text || Date.now() - this.lastSaid < 45000) return false
    this.lastSaid = Date.now()
    this.bot.say(text)
    return true
  }

  event(kind) {
    if (EVENTS[kind]) this.say(pick(EVENTS[kind]))
  }

  // 毎tick呼ぶ(中で間引く)
  tick() {
    const bot = this.bot
    if (!bot.spawned || bot.dead) return
    if (!bot.isHomeServer() && !bot.owners.some(name => bot.online.has(name))) return
    const now = Date.now()

    // 夜と朝
    const night = bot.survival.isNight()
    if (this.wasNight !== null && night !== this.wasNight && Math.random() < 0.5) this.event(night ? 'night' : 'morning')
    this.wasNight = night

    // ふだんのひと言(3〜7分に1回くらい)。役割・作業のひと言(「鉄、けっこう集まってきた」など)は、
    // 本当に自分で動いているとき(動き方が「自由」で、「やること」がない)だけ。止まったままのときに言うと嘘になる
    if (now > this.nextIdle && (bot.behaviorMode?.() !== 'auto' || bot.todo?.busy())) this.nextIdle = now + 180000 + Math.random() * 240000
    if (now > this.nextIdle) {
      this.nextIdle = now + 180000 + Math.random() * 240000
      const task = bot.survival.task || ''
      const byTask = TASK_LINES.find(([re]) => re.test(task))
      const lines = byTask && Math.random() < 0.6 ? byTask[1] : (IDLE[bot.survival.work.role] || IDLE.miner)
      this.say(pick(lines))
    }
  }

  // 仲間が何か言った: ときどき返事をする
  onTeamChat(sender, message) {
    const now = Date.now()
    if (now - this.lastReply < 90000 || Math.random() > 0.15) return
    this.lastReply = now
    const special = REPLY_TO.find(([re]) => re.test(message))
    const text = pick(special ? special[1] : REPLIES)
    setTimeout(() => this.say(`${sender} ${text}`), 1500 + Math.random() * 3000)
  }
}

module.exports = { Chatter }
