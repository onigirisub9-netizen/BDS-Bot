// ============================================================
// 💬 チャットがオフのとき、名前を呼ばれたら「体」で反応する
//
// チャットは一切送らない。かわりに、呼んだ人のほうを向いて、手を 2 回ふる。
// 歩かない・攻撃しない・コマンドも打たない。
// 間引き: 同じ人には 15 秒に 1 回・だれが呼んでもこの bot 全体で 5 秒に 1 回まで(大勢が一度に呼んでも、手ふりが集中しない)
// 戦っている間・寝ている間・死んでいる間はしない。
// ============================================================

const COOLDOWN_MS = 15000 // 同じ人
const GLOBAL_COOLDOWN_MS = 5000 // だれからでも
// 手をふるタイミング(呼ばれてから)
const SWING_AT_MS = [400, 900]

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 名前が「ひとまとまりの言葉」として入っているか。Alex を呼んだ文で Alexander は当てない(英数字と _ の前後は区切りとみなさない)。
// 「@Alex」「Alexさん」「hey alex!」は当たる。大文字小文字は見ない
function mentionsByName(message, names) {
  const text = String(message || '')
  return names.filter(n => n && String(n).length >= 3).some(n =>
    new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(n)}($|[^A-Za-z0-9_])`, 'iu').test(text))
}

// 反応するか。理由も返す(ログ・テスト用)
//   chatOff: チャットがオフ(オンのときは、ふつうの返事=chatReply に任せる)
//   named: 名前が言葉として入っている   visible: 呼んだ人がいま見えている(近くにいる)
//   busy: 戦い・寝ている・死んでいる・まだ入っていない など
//   lastAt: その人への前回の反応   globalLastAt: だれかへの前回の反応
function decide({ chatOff, named = true, visible, busy, lastAt, globalLastAt, now }) {
  if (!chatOff) return { react: false, why: 'chat-on' }
  if (busy) return { react: false, why: 'busy' }
  if (!named) return { react: false, why: 'not-named' }
  if (!visible) return { react: false, why: 'not-visible' }
  if (now - (globalLastAt || 0) < GLOBAL_COOLDOWN_MS) return { react: false, why: 'global-cooldown' }
  if (now - (lastAt || 0) < COOLDOWN_MS) return { react: false, why: 'cooldown' }
  return { react: true, why: 'ok' }
}

module.exports = { decide, mentionsByName, COOLDOWN_MS, GLOBAL_COOLDOWN_MS, SWING_AT_MS }
