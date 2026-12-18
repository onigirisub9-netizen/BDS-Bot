// !rejoin(!入り直して): 一度抜けて入り直す(入れずに止まっているときにも使えるように、入っているかどうかに関係なく)
module.exports = function rejoin(ctx) {
  return {
    commands: [{
      pattern: /^!(rejoin|入り直して|入りなおして|再接続|リジョイン)$/i,
      run() {
        if (!ctx.bot) return ctx.info(ctx.L('notReady'))
        ctx.bot.rejoin(ctx.L('fromApp'))
      }
    }]
  }
}
