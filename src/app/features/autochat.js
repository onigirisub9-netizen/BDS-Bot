// !cmd autochat on / off: bot が自分から話すこと(あいさつ・ひとこと・コマンドへの返事など)を止める・戻す
// オフのときは、アプリから打った文・loop・オウム返し・mention・/tell なども含めて、チャットは一切送らない(src/core/chat-gate.js)
module.exports = function autochat(ctx) {
  const settings = ctx.settings.section('autochat', { on: true })
  const status = () => (settings.get().on ? ctx.L('autochatOn') : ctx.L('autochatOff'))
  return {
    commands: [{
      pattern: /^!cmd\s+autochat(?:\s+(\S+))?$/i,
      run(m) {
        const arg = (m[1] || '').trim()
        if (/^(off|オフ|やめる|stop)$/i.test(arg)) settings.set({ on: false })
        else if (/^(on|オン)$/i.test(arg)) settings.set({ on: true })
        ctx.info(status())
      }
    }],
    // !cmd clear では戻さない(止めたままにしておく)
    allowSay: () => settings.get().on !== false
  }
}
