// サーバーのメニュー(modal_form_request の form)のボタン・題名を、人が読める文字にする
//
// - 新しい版(1.21.70 から)のメニューは、ボタンが buttons ではなく elements(見出し・文・線・ボタンが混ざる)に入って届く。
//   選んだときに返す番号は「ボタンだけを数えた番号」
//   (` の前の数 = 遊んでいる人数、^○○``` = 「LIMITED TIME!」などの札、&○○ = 画面の飾りの名前)
// アドオンのメニュー(Script API の @minecraft/server-ui)は、題名・ボタンを文字ではなく
// { rawtext: [{ text }, { translate, with }] } の形で送ってくることがある。そのまま文字にすると [object Object] になるので、
// text はつなぎ、translate は(訳の辞書を持っていないので)キーの名前と、with の中身を出す
function toText(t) {
  if (t === null || t === undefined) return ''
  if (typeof t === 'string' && /^\s*\{/.test(t)) {
    try {
      const j = JSON.parse(t)
      if (j && (j.rawtext || j.text !== undefined || j.translate !== undefined)) return toText(j)
    } catch (_) {}
  }
  if (typeof t === 'string' || typeof t === 'number') return String(t)
  if (Array.isArray(t)) return t.map(toText).join('')
  if (typeof t === 'object') {
    if (Array.isArray(t.rawtext)) return t.rawtext.map(toText).join('')
    if (t.text !== undefined) return String(t.text)
    if (t.translate !== undefined) {
      const args = Array.isArray(t.with) ? t.with.map(toText) : t.with ? [toText(t.with)] : []
      const shown = args.filter(Boolean)
      return shown.length ? `${t.translate}(${shown.join(', ')})` : String(t.translate)
    }
    if (t.score) return String(t.score.name ?? '')
    if (t.selector) return String(t.selector)
    return ''
  }
  return String(t)
}
const strip = t => toText(t).replace(/§./g, '')

function cleanText(t) {
  return strip(t).replace(/&[a-z_]+/g, '').replace(/^form\d+_/i, '').replace(/`+/g, ' ').replace(/\s+/g, ' ').trim()
}

function cleanButton(t) {
  let s = strip(t)
  const players = /^`(\d[\d.,]*[KkMm]?)`/.exec(s)?.[1]
  const tag = /\^([^`]+)`/.exec(s)?.[1]
  s = s.replace(/^`[^`]*`+/, '').replace(/\^[^`]*`+/, '')
  s = cleanText(s)
  return `${s}${tag ? ` [${tag.trim()}]` : ''}${players ? ` (${players})` : ''}`
}

// ボタンの文字(選ぶときの番号の順)
function formButtons(form) {
  if (!form) return []
  if (form.type === 'modal') return [cleanText(form.button1), cleanText(form.button2)]
  const list = Array.isArray(form.buttons) ? form.buttons : Array.isArray(form.elements) ? form.elements.filter(e => e && e.type === 'button') : []
  return list.map(b => cleanButton(b.text))
}

// 文(content)。新しい版は文字列のほか、elements の中の label・header にもある
function formContent(form) {
  if (!form) return ''
  const own = typeof form.content === 'string' || (form.content && !Array.isArray(form.content) && typeof form.content === 'object') ? toText(form.content) : ''
  const labels = Array.isArray(form.elements) ? form.elements.filter(e => e && (e.type === 'label' || e.type === 'header')).map(e => toText(e.text)) : []
  return cleanText([own, ...labels].filter(Boolean).join(' '))
}

module.exports = { cleanText, cleanButton, formButtons, formContent, toText }
