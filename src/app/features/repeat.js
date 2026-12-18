// !cmd repeat 回数 [間隔ms] …: 同じコマンド(/コマンド・all/random/to …)か発言を、続けて何回も打つ
// 例: !cmd repeat 10 /me やあ ・ !cmd repeat 5 100ms all /w こんにちは。!cmd stop・!cmd clear で途中でやめる
const MAX_TIMES = 1000
const MIN_GAP_MS = 50

module.exports = function repeat(ctx) {
  let running = 0 // 動いている数(stop で 0 にすると止まる)
  let generation = 0

  return {
    commands: [{
      pattern: /^!cmd\s+repeat\s+(\d+)(?:\s+(\d+)ms)?\s+(.+)$/i,
      needsSpawn: true,
      run(m) {
        const times = Math.min(MAX_TIMES, Math.max(1, Number(m[1])))
        const gap = Math.max(MIN_GAP_MS, Number(m[2] || 200))
        const text = m[3].trim()
        const gen = generation
        running++
        ctx.info(ctx.L('repeatStart', { n: times, ms: gap, text }))
        let done = 0
        const next = () => {
          if (gen !== generation || done >= times || !ctx.bot?.spawned) {
            running--
            if (done >= times) ctx.info(ctx.L('repeatDone', { n: done }))
            return
          }
          done++
          ctx.targets.sayOrRun(text)
          setTimeout(next, gap)
        }
        next()
      }
    }],
    // !cmd stop・!cmd clear: 動いている repeat を全部止める
    stop() {
      if (running) ctx.info(ctx.L('repeatStopped'))
      generation++
      running = 0
    },
    clear() { this.stop() }
  }
}
