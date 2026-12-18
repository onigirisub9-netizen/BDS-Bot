'use strict'
// コマンドの文を区切る("..." と {...} と [...] はひとかたまり)
function tokens(line) {
  const out = []
  let cur = '', depth = 0, q = false
  for (const c of String(line).trim()) {
    if (q) { cur += c; if (c === '"') q = false; continue }
    if (c === '"') { q = true; cur += c; continue }
    if (c === '{' || c === '[') depth++
    if (c === '}' || c === ']') depth--
    if (c === ' ' && depth <= 0) { if (cur) out.push(cur); cur = ''; continue }
    cur += c
  }
  if (cur) out.push(cur)
  return out.map(t => (/^"[^"]*"$/.test(t) && !t.includes('{') ? t.slice(1, -1) : t))
}
module.exports = { tokens }
