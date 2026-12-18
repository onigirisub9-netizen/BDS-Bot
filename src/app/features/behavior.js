// !cmd mode / !mode: bot の動き方
//   auto    自由に動く(いつもどおり、自分で考えて動く)
//   stop    止まったまま(何もせずその場に立っている。チャット・コマンドには答える)。昔の名前 stay も使える
//   protect 守る(ふだんは動かない。近づいてきた敵・殴ってきた人だけ殴る。危なければ足もとを掘って潜り、しゃがむ)
//   ghost   幽霊(止まったまま。死んだら復活しない(死んだ画面のままサーバーにいる))
// どれも「やること」(!go !come !pvp。core/todo.js)があればそちらが先: 止まる・守るのをやめて向かい、幽霊でも復活して向かう
// 管理画面の「動き方」で選ぶと、これが送られる。起動したときは BEHAVIOR(管理画面が渡す)か、前に選んだもの。
// ふつうは stop(止まったまま。2026-11 の整理で、行動は「!stop の止まった状態」がふつうになった)
const MODES = ['auto', 'stay', 'protect', 'ghost']
const ALIASES = { stop: 'stay', 止まる: 'stay', 止まって: 'stay', 停止: 'stay', 守る: 'protect', 守って: 'protect', 防衛: 'protect', 幽霊: 'ghost', free: 'auto', 自由: 'auto' }
const normalize = m => ALIASES[m] || m

module.exports = function behavior(ctx) {
  const settings = ctx.settings.section('behavior', { mode: MODES.includes(process.env.BEHAVIOR) ? process.env.BEHAVIOR : 'stay' }, v => (v && MODES.includes(v.mode) ? v : { mode: 'stay' }))
  // (管理画面が起動のときに渡した動き方を優先する)
  if (MODES.includes(process.env.BEHAVIOR) && settings.get().mode !== process.env.BEHAVIOR) settings.set({ mode: process.env.BEHAVIOR })
  const mode = () => settings.get().mode
  const going = () => !!(ctx.bot?.todo?.busy() || ctx.bot?.orders?.goto)
  const STILL = { forward: false, back: false, left: false, right: false, jump: false, sneak: false, sprint: false, mine: false, useHold: false, yaw: null, pitch: null }
  const set = want => {
    want = normalize(String(want || '').toLowerCase())
    if (!MODES.includes(want)) return false
    settings.set({ mode: want })
    return true
  }
  return {
    commands: [{
      pattern: /^!cmd\s+mode(?:\s+(\S+))?$/i,
      run(m) {
        set(m[1])
        ctx.info(ctx.L('behaviorNow', { mode: ctx.L('behavior.' + mode()) }))
      }
    }],
    // 止まったまま・幽霊: 自分で考えず、何も押さない(手で動かす入力がないときに使われる)。守る は自分で考える(bot.js の protectStep)
    stillInput: () => (mode() === 'auto' || mode() === 'protect' || going() ? null : { ...STILL }),
    // 幽霊は死んでも復活しない(行き先があれば復活して向かう)
    allowRespawn: () => mode() !== 'ghost' || going(),
    protecting: () => mode() === 'protect' && !going(),
    set,
    mode
  }
}
