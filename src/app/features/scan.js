// !cmd scan [半径] [player|mob|chest] [chat]: 半径(既定 100000・最大 1000000)の中のプレイヤー・mob、チェストなどを一覧にする
// (bot が知っているのはサーバーが送ってきた範囲だけ。chat を付けると、種類ごとにいちばん近い1件・いちばん遠い1件をゲームのチャットにも)
const scan = require('../scan')

module.exports = function scanFeature(ctx) {
  function scanAround(argText) {
    const bot = ctx.bot
    const { radius, kinds, chat } = scan.parseScanArgs(argText)
    const started = Date.now()
    const center = { ...bot.pos }
    // (いちばん遠いチェストも出すので、全部集める)
    const blocks = kinds.has('chest') ? bot.world.scanBlocks(center, { radius, match: scan.isContainer, limit: Infinity }) : []
    const entities = [...bot.entities.values()]
    const particles = bot.recentParticles?.() || []
    for (const line of scan.summarize({ center, radius, kinds, blocks, entities, particles, loadedRadius: bot.world.loadedRadius(center), isSelf: ctx.isSelf })) console.log(line)
    const ends = scan.extremes({ center, radius, kinds, blocks, entities, particles, isSelf: ctx.isSelf })
    for (const line of ends) console.log(`🔍 ${line}`)
    console.log(`🔍 ${ctx.L('scan.took', { ms: Date.now() - started })}`)
    if (chat) {
      const client = bot.client
      ends.forEach((line, i) => setTimeout(() => {
        if (bot.client === client && bot.spawned) bot.chat(line)
      }, i * 1200))
    }
  }
  return {
    commands: [{ pattern: /^!cmd\s+scan(?:\s+(.*))?$/i, needsSpawn: true, run: m => scanAround(m[1]) }]
  }
}
