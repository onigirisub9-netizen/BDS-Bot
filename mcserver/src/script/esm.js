'use strict'
// ES モジュール(import / export)を、このサーバーで動かせる形に直す
//   import { a as b } from 'x'  ->  const { a: b } = await __import('x')
//   export const x = ...         ->  const x = ... (と、__exports に x を見せる)
// アドオンのスクリプトは、いちばん外側(行の頭)に import / export を書くので、行の頭にあるものだけを直す。
// (文字列やテンプレートの中の import は、行の頭に来ないかぎり直さない)

function splitNames(list) {
  return list.split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const m = s.match(/^(?:type\s+)?([\w$]+|default|"[^"]+"|'[^']+')(?:\s+as\s+([\w$]+|default|"[^"]+"|'[^']+'))?$/)
    if (!m) return null
    const strip = x => x && x.replace(/^["']|["']$/g, '')
    return { from: strip(m[1]), to: strip(m[2] || m[1]) }
  }).filter(Boolean)
}

function transform(code) {
  const lines = code.split('\n')
  const out = []
  const getters = []
  let n = 0
  const tmp = () => '__m' + (n++)
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    // (コメントの終わりと同じ行の import / export: 「*/ export { a }」)
    let pre = ''
    const cm = line.match(/^(.*?\*\/\s*)(?=(import|export)\b)/)
    if (cm) { pre = cm[1]; line = line.slice(pre.length); lines[i] = line }
    const head = line.match(/^(\s*)(import|export)\b/)
    if (pre && !head) { out.push(pre + line); continue }
    if (pre) out.push(pre)
    if (!head || /^\s*import\s*\(/.test(line) || /^\s*import\s*\.\s*meta/.test(line)) { out.push(line); continue }
    // 文の終わりまで集める(複数行の { ... } に対応)
    let stmt = line
    const needsMore = s => (/^\s*import\b/.test(s) && !/(from\s*["'][^"']+["']|^\s*import\s*["'][^"']+["'])/.test(s)) ||
      (/^\s*export\s*(\*|\{)/.test(s) && !/\}\s*(from\s*["'][^"']+["'])?\s*;?\s*$/.test(s) && !/\*\s*(as\s+[\w$]+\s*)?from\s*["'][^"']+["']/.test(s))
    while (needsMore(stmt) && i + 1 < lines.length) { i++; stmt += '\n' + lines[i] }
    const ind = head[1]
    // (行の終わりのコメントを外す: import "./x.js"; // 説明)
    stmt = stmt.replace(/\/\*[\s\S]*?\*\//g, ' ').split('\n').map(l => l.replace(/(^|[\s,;{}"'])\/\/.*$/, '$1')).join('\n')
    let m
    // import 'x'
    if ((m = stmt.match(/^\s*import\s*["']([^"']+)["']\s*;?\s*$/))) { out.push(ind + 'await __import(' + JSON.stringify(m[1]) + ');'); continue }
    // import ... from 'x'
    if ((m = stmt.match(/^\s*import\s+(?:type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']\s*(?:with\s*\{[^}]*\}|assert\s*\{[^}]*\})?\s*;?\s*$/))) {
      const what = m[1].trim(), spec = m[2]
      const v = tmp()
      const parts = [ind + 'const ' + v + ' = await __import(' + JSON.stringify(spec) + ');']
      let rest = what
      const ns = rest.match(/\*\s*as\s+([\w$]+)/)
      if (ns) { parts.push('const ' + ns[1] + ' = ' + v + ';'); rest = rest.replace(ns[0], '') }
      const braces = rest.match(/\{([\s\S]*)\}/)
      if (braces) {
        const names = splitNames(braces[1])
        if (names.length) parts.push('const { ' + names.map(x => (/^[\w$]+$/.test(x.from) ? x.from : JSON.stringify(x.from)) + ': ' + x.to).join(', ') + ' } = ' + v + ';')
        rest = rest.replace(braces[0], '')
      }
      const def = rest.replace(/,/g, ' ').trim()
      if (def) parts.push('const ' + def + ' = ' + v + '.default;')
      out.push(parts.join(' ') + '\n'.repeat((stmt.match(/\n/g) || []).length).replace(/\n/g, '\n'))
      continue
    }
    // export * from 'x' / export * as ns from 'x'
    if ((m = stmt.match(/^\s*export\s*\*\s*(?:as\s+([\w$]+)\s*)?from\s*["']([^"']+)["']\s*;?\s*$/))) {
      const v = tmp()
      out.push(ind + 'const ' + v + ' = await __import(' + JSON.stringify(m[2]) + ');' + (m[1] ? ' __export(' + JSON.stringify(m[1]) + ', () => ' + v + ');' : ' __exportAll(' + v + ');'))
      continue
    }
    // export { a, b as c } from 'x'
    if ((m = stmt.match(/^\s*export\s*\{([\s\S]*)\}\s*from\s*["']([^"']+)["']\s*;?\s*$/))) {
      const v = tmp()
      out.push(ind + 'const ' + v + ' = await __import(' + JSON.stringify(m[2]) + ');' + splitNames(m[1]).map(x => ' __export(' + JSON.stringify(x.to) + ', () => ' + v + '[' + JSON.stringify(x.from) + ']);').join(''))
      continue
    }
    // export { a, b as c }
    if ((m = stmt.match(/^\s*export\s*\{([\s\S]*)\}\s*;?\s*$/))) {
      for (const x of splitNames(m[1])) getters.push('__export(' + JSON.stringify(x.to) + ', () => ' + x.from + ');')
      out.push(ind + '\n'.repeat((stmt.match(/\n/g) || []).length))
      continue
    }
    // export default ...
    if ((m = stmt.match(/^(\s*)export\s+default\s+(async\s+function\b|function\b|class\b)\s*\*?\s*([\w$]+)?/))) {
      const name = m[3]
      if (name) { out.push(stmt.replace(/export\s+default\s+/, '')); getters.push('__export("default", () => ' + name + ');') }
      else out.push(stmt.replace(/export\s+default\s+/, '__exports.default = '))
      continue
    }
    if (/^\s*export\s+default\b/.test(stmt)) { out.push(stmt.replace(/export\s+default\s+/, '__exports.default = ')); continue }
    // export const / let / var / function / class
    if ((m = stmt.match(/^(\s*)export\s+((?:async\s+)?function\s*\*?\s*([\w$]+)|class\s+([\w$]+)|(?:const|let|var)\s+([\s\S]+))/))) {
      const body = stmt.replace(/export\s+/, '')
      out.push(body)
      if (m[3] || m[4]) getters.push('__export(' + JSON.stringify(m[3] || m[4]) + ', () => ' + (m[3] || m[4]) + ');')
      else {
        // const a = 1, b = 2 / const { a, b } = x の名前を拾う
        const decl = m[5]
        const dm = decl.match(/^\s*\{([^}]*)\}/) || decl.match(/^\s*\[([^\]]*)\]/)
        const names = dm ? dm[1].split(',').map(s => s.split(':').pop().split('=')[0].trim()).filter(x => /^[\w$]+$/.test(x)) : [...decl.matchAll(/(?:^|,)\s*([\w$]+)\s*(?==|,|;|$)/g)].map(x => x[1])
        for (const nm of names) getters.push('__export(' + JSON.stringify(nm) + ', () => ' + nm + ');')
      }
      continue
    }
    out.push(line)
  }
  // (名前を先に見せておく。循環の import でも、あとから中身が見える)
  return getters.join(' ') + '\n' + out.join('\n')
}

module.exports = { transform }
