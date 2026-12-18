// !cmd mention on / 秒 [文] / off: いる人(自分と仲間の bot を除く)を、決めた秒ごとに1人ずつランダムに @メンションする
const MIN_SECONDS = 5

module.exports = function mention(ctx) {
  const settings = ctx.settings.section('mention', { on: false, seconds: 30, text: '' })
  let lastAt = 0
  const status = () => {
    const c = settings.get()
    return c.on ? ctx.L('mentionOn', { sec: c.seconds, sample: `@${ctx.targets.randomPlayer() || 'Steve'}${c.text ? ' ' + c.text : ''}` }) : ctx.L('mentionOff')
  }
  return {
    commands: [{
      pattern: /^!cmd\s+mention(?:\s+(\S+)(?:\s+(.+))?)?$/i,
      run(m) {
        const arg = (m[1] || '').trim()
        const c = settings.get()
        if (/^(off|オフ|やめる|stop)$/i.test(arg)) settings.update({ on: false })
        else if (/^(on|オン)$/i.test(arg)) settings.update({ on: true, text: m[2]?.trim() ?? c.text })
        else if (/^\d+(\.\d+)?$/.test(arg)) {
          const seconds = Number(arg)
          if (seconds < MIN_SECONDS) return ctx.info(ctx.L('mentionTooFast', { min: MIN_SECONDS }))
          settings.set({ on: true, seconds, text: m[2]?.trim() || '' })
        } else if (arg) settings.update({ on: true, text: [arg, m[2]].filter(Boolean).join(' ') })
        ctx.info(status())
      }
    }],
    clear: () => settings.update({ on: false }),
    // 1秒ごと
    tick() {
      const c = settings.get()
      const bot = ctx.bot
      if (!c.on || !bot?.spawned || Date.now() - (bot.spawnedAt || 0) < 5000 || Date.now() - lastAt < c.seconds * 1000) return
      lastAt = Date.now()
      const name = ctx.targets.randomPlayer()
      if (name) bot.chat(`@${name}${c.text ? ' ' + c.text.split('{random}').join(name) : ''}`)
    }
  }
}
