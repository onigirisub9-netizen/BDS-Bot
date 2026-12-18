// ============================================================
// やること(todo)の列
//
// 時間のかかる頼み(移動・ついていく・PvP)は、ここに並べて1つずつやる。チャットなどすぐ済むものは並べずにすぐやる。
// 何もないときは止まったまま(行動は「!stop の止まった状態」がふつう)。
// 始めた・終わった・残りは、ログ(bot の考え)に出す。!stop は今のものも残りも全部消す(消したものもログに出す)
//
// 1つの「やること」: { label, start(bot), step(bot) → true(終わった)/ false(続ける)/ 文字(やめた理由), end(bot), move(移動なら true) }
// ============================================================

class Todo {
  constructor(bot) {
    this.bot = bot
    this.items = []
    this.current = null
  }

  busy() {
    return !!this.current || this.items.length > 0
  }

  // 移動(move: true。!go・!come)は「行き先」なので、新しいものが前のものに代わる:
  // 並んでいる移動は消し、今が移動ならやめて、新しい行き先をすぐ始める
  // (前は後ろに並ぶだけで、行けない所へ向かっている間や「ついていく」の間は、行き先を変えられなかった)
  add(item) {
    if (item.move) {
      const old = this.items.filter(t => t.move)
      if (old.length) {
        this.items = this.items.filter(t => !t.move)
        old.forEach(t => console.log(`🔀 行き先を変えた: 待っていた「${t.label}」は消した`))
      }
      if (this.current?.move) {
        const now = this.current
        this.current = null
        try { now.end?.(this.bot) } catch (_) {}
        console.log(`🔀 行き先を変えた: 「${now.label}」をやめて、「${item.label}」へ`)
        this.items.unshift(item)
        return item
      }
    }
    this.items.push(item)
    console.log(`📋 やることに追加: ${item.label}${this.current ? `(${this.items.length}番目に待つ)` : ''}`)
    return item
  }

  labels() {
    return [...(this.current ? [`▶ ${this.current.label}`] : []), ...this.items.map((t, i) => `${i + 1}. ${t.label}`)]
  }

  // 1tick ごと(bot の think から)。始める・進める・終わったら次へ
  tick() {
    if (!this.current && this.items.length) {
      this.current = this.items.shift()
      this.current.startedAt = Date.now()
      console.log(`▶ 始める: ${this.current.label}${this.items.length ? `(残り ${this.items.length})` : ''}`)
      try { this.current.start?.(this.bot) } catch (e) { this.finish(`始められない: ${e.message}`) }
    }
    if (!this.current) return false
    let result
    try { result = this.current.step?.(this.bot) } catch (e) { result = `エラー: ${e.message}` }
    if (result) this.finish(result === true ? null : result)
    return !!this.current
  }

  finish(why = null) {
    const item = this.current
    if (!item) return
    this.current = null
    try { item.end?.(this.bot) } catch (_) {}
    const sec = Math.round((Date.now() - item.startedAt) / 1000)
    console.log(why ? `⏹️ やめた: ${item.label}(${why})` : `✅ 終わった: ${item.label}(${sec}秒)`)
    if (item.by && item.reply !== false) this.bot.say(why ? `${item.label}: ${why}` : `${item.label}: 終わりました`)
    if (!this.items.length) console.log('📋 やることは全部済んだ(止まって待つ)')
  }

  // !stop: 今やっていることも残りも全部消す(消したものはログに残す)
  clear(why = '!stop') {
    const now = this.current
    const rest = this.items
    this.items = []
    if (now) {
      console.log(`⏹️ 止める(${why}): 今やっていた「${now.label}」(${Math.round((Date.now() - now.startedAt) / 1000)}秒やった)`)
      this.current = null
      try { now.end?.(this.bot) } catch (_) {}
    }
    rest.forEach((t, i) => console.log(`🗑️ 消した ${i + 1}: ${t.label}`))
    if (!now && !rest.length) console.log(`⏹️ 止める(${why}): やることは何もなかった`)
    return { current: now?.label || null, cleared: rest.length }
  }
}

module.exports = { Todo }
