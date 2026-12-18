//   !cmd menu           ロビーの道具(コンパス・「Games」など)を使って、ゲームを選ぶメニューを開く。開いたメニューは管理画面にボタンで出る
//   !cmd pick <番号|言葉>  開いているメニューのボタンを選ぶ(言葉はボタンの文字の一部。例: !cmd pick skywars)
//   !cmd menu close     メニューを閉じる
//   !cmd commands       サーバーが送ってきたコマンドの一覧を出す
const { formButtons } = require('../../core/forms')

module.exports = function server(ctx) {
  const form = () => ctx.bot?.pendingForm
  const buttonsOf = f => formButtons(f.form)
  // 選ぶ(管理画面の formreply と同じ答え方)。選んだ先にまたメニューが出たら、それも残す
  function pick(index) {
    const bot = ctx.bot
    const f = form()
    if (!bot || !f) return false
    // (ふつうのメニュー・新しい形式の画面・NPC の会話の答え方は bot.answerForm にまとめてある。送れたときだけ消す)
    if (!bot.answerForm(f, index, { manual: true })) return false
    if (bot.pendingForm === f) bot.pendingForm = null
    return true
  }
  return {
    commands: [
      {
        pattern: /^!cmd\s+(?:lobby|hub)$/i,
        needsSpawn: true,
        run() { ctx.info(ctx.L('serverLobby', { cmd: ctx.bot.goLobby?.() })) }
      },
      {
        pattern: /^!cmd\s+menu\s+close$/i,
        run() {
          if (!form()) return ctx.info(ctx.L('serverNoForm'))
          pick(null)
          ctx.info(ctx.L('serverMenuClosed'))
        }
      },
      {
        pattern: /^!cmd\s+menu$/i,
        needsSpawn: true,
        run() {
          const r = ctx.bot.openServerMenu?.()
          if (!r.ok) return ctx.info(ctx.L('serverMenu.' + r.why))
          if (r.item) ctx.info(ctx.L('serverMenuOpen', { item: r.item }))
        }
      },
      {
        pattern: /^!cmd\s+pick\s+(.+)$/i,
        needsSpawn: true,
        run(m) {
          const f = form()
          if (!f) return ctx.info(ctx.L('serverNoForm'))
          const buttons = buttonsOf(f)
          const want = m[1].trim()
          let index = /^\d+$/.test(want) ? Number(want) : buttons.findIndex(b => b.toLowerCase().includes(want.toLowerCase()))
          if (!(index >= 0 && index < buttons.length)) return ctx.info(ctx.L('serverPickNone', { want, buttons: buttons.map((b, i) => (b ? `${i}=${b}` : '')).filter(Boolean).join(' / ') }))
          pick(index)
          ctx.info(ctx.L('serverPicked', { button: buttons[index] }))
        }
      },
      {
        pattern: /^!cmd\s+commands$/i,
        run() {
          const list = ctx.bot?.serverCommands || []
          ctx.info(ctx.L('serverCommands', { n: list.length, list: list.map(c => '/' + c.name).join(' ') }))
        }
      }
    ]
  }
}
