// !cmd echo on / 名前 / off: チャットに出たもの(人の発言・サーバーのお知らせ・ログ)を、そのまま言い返す(オウム返し)
// 自分の発言(形を変えて戻ってきたものも)・仲間の bot(名前で指定したとき以外)は言い返さない(bot どうしで言い返し続けないように)。
// 同じ文は10秒に1回、全体で1秒に1回まで
module.exports = function echo(ctx) {
  const settings = ctx.settings.section('echo', { mode: 'off', names: [] })
  const echoed = new Map()
  const saidRecently = new Map() // 自分が言った文 -> 時刻(戻ってきたのを言い返さないように)
  let echoAt = 0

  const status = () => {
    const c = settings.get()
    return c.mode === 'off' ? ctx.L('echoOff') : c.names?.length ? ctx.L('echoNames', { names: c.names.join(', ') }) : ctx.L('echoAll')
  }

  return {
    commands: [{
      pattern: /^!cmd\s+echo(?:\s+(.+))?$/i,
      run(m) {
        const arg = (m[1] || '').trim()
        if (/^(off|やめる|オフ)$/i.test(arg)) settings.set({ mode: 'off', names: [] })
        else if (/^(on|オン|all|全部)$/i.test(arg)) settings.set({ mode: 'on', names: [] })
        else if (arg) settings.set({ mode: 'on', names: (/^"([^"]+)"$/.exec(arg)?.[1] ?? arg).split(',').map(n => n.trim()).filter(Boolean) })
        ctx.info(status())
      }
    }],
    clear: () => settings.set({ mode: 'off', names: [] }),
    // bot が言った文を覚えておく
    afterChat(message) {
      const now = Date.now()
      saidRecently.set(String(message).trim(), now)
      for (const [t, at] of saidRecently) if (now - at > 30000) saidRecently.delete(t)
    },
    // チャットに何か出た(sender: 発言した人。お知らせなら null)
    onIncoming(sender, text) {
      const bot = ctx.bot
      const c = settings.get()
      if (!bot?.spawned || c.mode === 'off') return
      text = String(text || '').replace(/§./g, '').replace(/\s+/g, ' ').trim().slice(0, 256)
      if (!text) return
      const names = c.names || []
      if (sender) {
        if (ctx.isSelf(sender)) return
        if (names.length ? !names.includes(sender) : ctx.team.includes(sender)) return
      } else if (names.length) return
      const now = Date.now()
      for (const [said, at] of saidRecently) if (now - at < 30000 && said && text.includes(said)) return
      if (now - echoAt < 1000 || now - (echoed.get(text) || 0) < 10000) return
      echoAt = now
      echoed.set(text, now)
      for (const [t, at] of echoed) if (now - at > 60000) echoed.delete(t)
      setTimeout(() => { if (ctx.bot?.spawned) ctx.bot.chat(text) }, 100)
    }
  }
}
