// !cmd loop 秒 文: 同じことを何秒かおきに言い続ける(3秒から。文が /コマンド や all … ならそれを打つ。!cmd loop だけなら一覧)
// !cmd stop: loop を全部やめる
const MIN_SECONDS = 3

module.exports = function loop(ctx) {
  const valid = list => (Array.isArray(list) ? list : []).filter(r => r && typeof r.text === 'string' && r.seconds >= MIN_SECONDS)
  const settings = ctx.settings.section('loop', [], valid)
  const lastSaid = new Map()
  const list = () => settings.get()

  return {
    commands: [{
      pattern: /^!cmd\s+stop$/i,
      run() { settings.set([]); ctx.info(ctx.L('loopStopped')) }
    }, {
      pattern: /^!cmd\s+loop(?:\s+(\d+(?:\.\d+)?)\s+(.+))?$/i,
      run(m, text) {
        if (m[1]) {
          const seconds = Number(m[1])
          if (seconds < MIN_SECONDS) return ctx.info(ctx.L('loopTooFast', { min: MIN_SECONDS }))
          settings.set([...list(), { seconds, text: m[2].trim() }])
          ctx.info(ctx.L('loopAdded', { sec: seconds, text: m[2].trim() }))
        } else if (/^!cmd\s+loop\s+\S/i.test(text)) {
          return ctx.info(ctx.L('loopUsage'))
        }
        ctx.info(ctx.L('loopList', { n: list().length, list: list().map(r => ctx.L('everySec', { sec: r.seconds, text: r.text })).join(' / ') || ctx.L('none') }))
      }
    }],
    clear: () => settings.set([]),
    // 1秒ごと。入ってから最初の1回までは5秒待つ
    tick() {
      const bot = ctx.bot
      if (!bot?.spawned || Date.now() - (bot.spawnedAt || 0) < 5000) return
      for (const r of list()) {
        const key = `${r.seconds} ${r.text}`
        if (Date.now() - (lastSaid.get(key) || 0) < r.seconds * 1000) continue
        lastSaid.set(key, Date.now())
        ctx.targets.sayOrRun(r.text)
      }
    }
  }
}
