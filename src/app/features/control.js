// アプリの「視点・操作」画面から bot を手で動かす
// 画面は操作しているあいだ 0.05秒ごとに入力を送る。0.7秒届かなければ、bot はいつもの動き(自分で考える)に戻る
//   ずっと続く入力: forward back left right jump sneak sprint mine(叩く: 相手なら殴る・ブロックなら掘る) yaw pitch
//   1回ずつの入力: attack(殴る) use(置く・使う・食べる) drop(手の物を1つ捨てる) slot(ホットバーの持ち替え 0〜8)
//                 tap(Bedrock のタッチのタップ: 照準の先が 敵・動物・プレイヤーなら攻撃、NPC・村人などなら話しかける、ほかは置く・使う)
const FRESH_MS = 700

module.exports = function control(ctx) {
  let input = null
  let at = 0
  let attackRequested = false
  let useRequested = false
  let dropRequested = false
  let slotRequested = null
  let tapRequested = false
  let flyToggleRequested = false

  return {
    // 画面からの入力 { forward, back, left, right, jump, sneak, sprint, yaw, pitch, attack }
    setInput(next) {
      input = {
        forward: !!next.forward, back: !!next.back, left: !!next.left, right: !!next.right,
        jump: !!next.jump, sneak: !!next.sneak, sprint: !!next.sprint, mine: !!next.mine, useHold: !!next.useHold,
        yaw: Number.isFinite(next.yaw) ? next.yaw : null,
        pitch: Number.isFinite(next.pitch) ? Math.max(-90, Math.min(90, next.pitch)) : null
      }
      if (next.attack) attackRequested = true
      if (next.use) useRequested = true
      if (next.drop) dropRequested = true
      if (next.tap) tapRequested = true
      if (next.flyToggle) flyToggleRequested = true
      if (Number.isInteger(next.slot) && next.slot >= 0 && next.slot <= 8) slotRequested = next.slot
      at = Date.now()
    },
    release() { input = null },
    // 手で動かしている最中なら入力(攻撃は1回ずつ取り出す)、そうでなければ null
    manualControl() {
      if (!input || Date.now() - at > FRESH_MS) return null
      const once = { attack: attackRequested, use: useRequested, drop: dropRequested, slot: slotRequested, tap: tapRequested, flyToggle: flyToggleRequested }
      attackRequested = useRequested = dropRequested = tapRequested = flyToggleRequested = false
      slotRequested = null
      return { ...input, ...once }
    },
    isManual: () => !!input && Date.now() - at <= FRESH_MS
  }
}
