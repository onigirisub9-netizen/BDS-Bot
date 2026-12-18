// !cmd skin: 管理画面の「👕 スキン」で入れた skins/<名前>.png に、入ったまま着替える(消したときはいつものスキンに戻す)
module.exports = function skin(ctx) {
  return {
    commands: [{
      pattern: /^!cmd\s+skin$/i,
      run() {
        if (ctx.bot?.changeSkin()) ctx.info(ctx.L('skinChanged'))
        else ctx.info(ctx.L('skinNextJoin'))
      }
    }]
  }
}
