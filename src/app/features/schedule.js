// !cmd auto …: サーバーに入るたびに打つ(… は /コマンド・all/random/to …。!cmd auto だけなら一覧)
// !cmd every 分 …: 入っている間、何分かおきにずっと打つ(1分から。!cmd every だけなら一覧)
const { normalizeSpec } = require('../targets')

module.exports = function schedule(ctx) {
  const auto = ctx.settings.section('auto', [], v => (Array.isArray(v) ? v : []).filter(c => typeof c === 'string'))
  const every = ctx.settings.section('every', [], v => (Array.isArray(v) ? v : []).filter(r => r && typeof r.spec === 'string' && r.minutes >= 1))
  const lastRun = new Map()
  let ticks = 0

  return {
    commands: [{
      pattern: /^!cmd\s+auto(?:\s+(.+))?$/i,
      run(m) {
        if (m[1]) {
          auto.set([...auto.get(), normalizeSpec(m[1])])
          ctx.info(ctx.L('autoAdded', { spec: normalizeSpec(m[1]) }))
        }
        ctx.info(ctx.L('autoList', { n: auto.get().length, list: auto.get().join(' / ') || ctx.L('none') }))
      }
    }, {
      pattern: /^!cmd\s+every(?:\s+(\d+(?:\.\d+)?)\s+(.+))?$/i,
      run(m, text) {
        if (m[1]) {
          const minutes = Number(m[1])
          if (minutes < 1) return ctx.info(ctx.L('everyTooFast'))
          every.set([...every.get(), { minutes, spec: normalizeSpec(m[2]) }])
          ctx.info(ctx.L('everyAdded', { min: minutes, spec: normalizeSpec(m[2]) }))
        } else if (/^!cmd\s+every\s+\S/i.test(text)) {
          return ctx.info(ctx.L('everyUsage'))
        }
        ctx.info(ctx.L('everyList', { n: every.get().length, list: every.get().map(r => ctx.L('everyMin', { min: r.minutes, spec: r.spec })).join(' / ') || ctx.L('none') }))
      }
    }],
    clear() { auto.set([]); every.set([]) },
    // 入った: 8秒後から2秒おきに auto のコマンドを打つ
    onSpawn(client) {
      auto.get().forEach((command, i) => setTimeout(() => {
        if (ctx.bot?.client === client && ctx.bot.spawned) ctx.targets.runCommandSpec(command)
      }, 8000 + i * 2000))
    },
    // 1秒ごと(every は10秒に1回見れば十分)。入ってすぐは打たない
    tick() {
      const bot = ctx.bot
      if (++ticks % 10 || !bot?.spawned) return
      for (const r of every.get()) {
        const key = `${r.minutes} ${r.spec}`
        const last = lastRun.get(key) ?? Math.max(bot.spawnedAt || 0, Date.now() - r.minutes * 60000 + 60000)
        if (!lastRun.has(key)) lastRun.set(key, last)
        if (Date.now() - last < r.minutes * 60000) continue
        lastRun.set(key, Date.now())
        ctx.targets.runCommandSpec(r.spec)
      }
    }
  }
}
