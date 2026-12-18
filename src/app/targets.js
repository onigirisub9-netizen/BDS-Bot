// ============================================================
// 送る相手を決める(いる人・ランダムな1人・名前で決めた人)
//
//   runCommandSpec('all /w やあ')   いる人全員に1人ずつ(自分と仲間の bot は除く)
//   runCommandSpec('random /me …')  1人選んで
//   runCommandSpec('to 名前 /w …')  決めた人に(空白のある名前は "" で囲む。, で何人でも)
//   runCommandSpec('/spawn')         そのまま打つ
// 相手の名前は、{name} があればそこに、/me は「/me 名前 …」、ほかは最初の引数に("名前" で囲む)入る。
// ============================================================

const SEND_GAP_MS = 2000 // 何人にも送るときの間(速すぎるとスパム扱いで蹴られる)
const TARGETED = /^(all|random|to)\s/i

function createTargets(ctx) {
  let lastRandom = null

  // いる人(自分と仲間の bot を除く)
  const others = () => [...(ctx.bot?.online || [])].filter(n => !ctx.isSelf(n) && !ctx.team.includes(n))

  // ランダムに1人。同じ人が続かないようにする
  function randomPlayer() {
    const list = others()
    if (!list.length) return null
    const pool = list.length > 1 ? list.filter(n => n !== lastRandom) : list
    lastRandom = pool[Math.floor(Math.random() * pool.length)]
    return lastRandom
  }

  // 文の中の {random} を、いる人のランダムな名前にして言う(いなければ言わない)
  function sayWithRandom(text) {
    if (!text.includes('{random}')) return ctx.bot.chat(text)
    const name = randomPlayer()
    if (!name) return ctx.info(ctx.L('noTargets'))
    ctx.bot.chat(text.split('{random}').join(name))
  }

  function runCommandSpec(spec) {
    const bot = ctx.bot
    const m = /^(all|random|to)\s+(.+)$/i.exec(spec)
    if (!m) return bot.runCommand(spec)
    let rest = m[2].trim()
    let names
    if (m[1].toLowerCase() === 'to') {
      const t = /^"([^"]+)"\s+(.+)$/.exec(rest) || /^(\S+)\s+(.+)$/.exec(rest)
      if (!t) return ctx.info(ctx.L('toUsage'))
      names = t[1].split(',').map(n => n.trim()).filter(Boolean)
      rest = t[2].trim()
    } else {
      const list = others()
      if (!list.length) return ctx.info(ctx.L('noTargets'))
      names = m[1].toLowerCase() === 'all' ? list.slice(0, 50) : [list[Math.floor(Math.random() * list.length)]]
    }
    ctx.info(ctx.L('sendTo', { n: names.length, names: names.join(', ') }))
    const client = bot.client
    names.forEach((name, i) => setTimeout(() => {
      if (bot.client === client && bot.spawned) bot.runCommand(withTarget(rest, name))
    }, i * SEND_GAP_MS))
  }

  // 文が /コマンド か all … ならコマンドとして、ほかはチャットで言う
  function sayOrRun(text) {
    if (text.startsWith('/') || TARGETED.test(text)) runCommandSpec(text)
    else sayWithRandom(text)
  }

  return { randomPlayer, sayWithRandom, runCommandSpec, sayOrRun }
}

function withTarget(command, name) {
  command = command.startsWith('/') ? command : '/' + command
  if (command.includes('{name}')) return command.split('{name}').join(name)
  const [, verb, args] = /^(\/\S+)\s*(.*)$/.exec(command)
  if (verb.toLowerCase() === '/me') return `/me ${name}${args ? ' ' + args : ''}`
  return `${verb} "${name}"${args ? ' ' + args : ''}`
}

// auto・every に覚えるときの形(相手の指定がなければ頭に / を付ける)
function normalizeSpec(spec) {
  spec = spec.trim()
  return TARGETED.test(spec) || spec.startsWith('/') ? spec : '/' + spec
}

// 間隔を読む(ミリ秒)。30s=秒・5m=分・2h=時間・100ms・数字だけなら秒。max/無限/inf/0 → できるだけ速く(0 を返す)。読めなければ null
function parseInterval(str) {
  const s = String(str == null ? '' : str).trim().toLowerCase()
  if (/^(max|inf|infinite|無限|むげん|最速|0|0s|0m)$/i.test(s)) return 0
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|秒|分|時間|時)?$/i.exec(s)
  if (!m) return null
  const unit = (m[2] || 's').toLowerCase()
  const mult = unit === 'ms' ? 1 : /^(s|秒)$/.test(unit) ? 1000 : /^(m|分)$/.test(unit) ? 60000 : /^(h|時間|時)$/.test(unit) ? 3600000 : 1000
  return Math.round(Number(m[1]) * mult)
}

module.exports = { createTargets, withTarget, normalizeSpec, parseInterval }
