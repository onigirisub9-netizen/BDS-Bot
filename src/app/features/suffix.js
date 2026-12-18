// !cmd suffix on / 文字数 / off: 言う文のあとにランダムな英数字を付ける(例: こんにちは w8s2kw2k0w2)
// (同じ文を続けて言っても、サーバーに同じ発言として消されないように)
const crypto = require('crypto')

function randomSuffix(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return [...crypto.randomBytes(length)].map(b => chars[b % chars.length]).join('')
}

module.exports = function suffix(ctx) {
  const settings = ctx.settings.section('suffix', { on: false, length: 11 })
  const status = () => {
    const c = settings.get()
    return c.on ? ctx.L('suffixOn', { n: c.length, sample: randomSuffix(c.length) }) : ctx.L('suffixOff')
  }
  return {
    commands: [{
      pattern: /^!cmd\s+suffix(?:\s+(\S+))?$/i,
      run(m) {
        const arg = (m[1] || '').trim()
        if (/^(off|オフ|やめる)$/i.test(arg)) settings.update({ on: false })
        else if (/^(on|オン)$/i.test(arg)) settings.update({ on: true })
        else if (/^\d+$/.test(arg)) settings.set({ on: true, length: Math.min(32, Math.max(3, Number(arg))) })
        ctx.info(status())
      }
    }],
    clear: () => settings.update({ on: false }),
    // bot が言う文を、送る前に変える
    decorateChat(message) {
      const c = settings.get()
      if (!c.on) return message
      const tail = randomSuffix(c.length)
      return `${String(message).slice(0, 255 - tail.length)} ${tail}`
    }
  }
}
module.exports.randomSuffix = randomSuffix
