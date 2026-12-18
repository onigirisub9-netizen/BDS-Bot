// ============================================================
// アプリ(管理画面)から届くチャットの受け取り口
//
// 管理画面が ROOT/<名前>.inbox に1行ずつ書く。書かれたらすぐ読んで(fs.watch)、消す。
// 見張れない端末のために 0.25秒ごとにも見る。読むときは名前を変えてから読むので、書きかけと混ざらない。
// ============================================================

const fs = require('fs')
const path = require('path')

function watchInbox(file, onLine, onError) {
  const read = () => {
    let text
    try {
      // (作られた直後でまだ中身がないときは読まない。名前を変えて持っていくと、あとから書かれた中身が消えていた)
      if (fs.statSync(file).size === 0) return
      const reading = file + '.reading'
      fs.renameSync(file, reading)
      text = fs.readFileSync(reading, 'utf8')
      fs.unlinkSync(reading)
    } catch (_) { return }
    for (const line of text.split('\n').map(l => l.trim()).filter(Boolean)) {
      try { onLine(line) } catch (e) { onError(e) }
    }
  }
  try {
    const base = path.basename(file)
    // (書き終わるのを少し待ってから読む)
    fs.watch(path.dirname(file), (_, name) => { if (name === base) setTimeout(read, 30) }).on('error', () => {})
  } catch (_) {}
  return setInterval(read, 250)
}

module.exports = { watchInbox }
