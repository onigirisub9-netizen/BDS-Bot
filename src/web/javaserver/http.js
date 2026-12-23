'use strict'
// ダウンロードまわり(転送をたどる・チェックサム・途中から続ける・やり直し・分かりやすい失敗の説明)
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Readable } = require('stream')

// Paper の配布元は User-Agent に連絡先を書くよう求めている(公開しているリポジトリの URL)
const USER_AGENT = 'BDS-Bot (+https://github.com/onigirisub9-netizen/BDS-Bot)'

class HttpError extends Error { constructor(code, url) { super('HTTP ' + code + ': ' + url); this.code = code; this.url = url } }

async function open(url, { range = 0, timeout = 60000 } = {}) {
  const ctl = new AbortController()
  let timer = setTimeout(() => ctl.abort(new Error('timeout')), 20000) // (つながるまで)
  // (圧縮して送られると Content-Length と合わなくなるので、そのまま送ってもらう)
  const headers = { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity' }
  if (range > 0) headers.Range = 'bytes=' + range + '-'
  try {
    const res = await fetch(url, { headers, redirect: 'follow', signal: ctl.signal })
    clearTimeout(timer)
    // (読んでいる間は、60秒なにも来なければ切る)
    const poke = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('timeout')), timeout) }
    poke()
    return { res, poke, done: () => clearTimeout(timer) }
  } catch (e) { clearTimeout(timer); throw e }
}

async function getBuffer(url) {
  const { res, poke, done } = await open(url)
  try {
    if (res.status !== 200) { res.body?.cancel().catch(() => {}); throw new HttpError(res.status, url) }
    const parts = []
    for await (const c of res.body) { parts.push(Buffer.from(c)); poke() }
    return Buffer.concat(parts)
  } finally { done() }
}
const getText = async url => (await getBuffer(url)).toString('utf8')
const getJson = async url => JSON.parse(await getText(url))

// ダウンロードして dest に置く。途中は .part に書き、そろってから名前を変える。
// チェックサムが分かるときだけ、前回の .part の続きから取る
async function download(url, dest, { sha1, sha256, size, onProgress } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const part = dest + '.part'
  const canResume = !!(sha1 || sha256)
  // (続きから取るのは、リンクでない普通のファイルのときだけ)
  const pst = (() => { try { return fs.lstatSync(part) } catch (_) { return null } })()
  if (pst && !pst.isFile()) fs.rmSync(part, { recursive: true, force: true })
  let have = canResume && pst && pst.isFile() ? pst.size : 0
  if (!canResume) fs.rmSync(part, { force: true })
  const { res, poke, done } = await open(url, { range: have })
  let ok = false
  try {
    let append = false
    // (206 は、頼んだ所から始まっているときだけ続きに足す)
    const cr = /^bytes (\d+)-/.exec(res.headers.get('content-range') || '')
    if (have > 0 && res.status === 206 && cr && Number(cr[1]) === have) append = true
    else if (res.status === 416 && have > 0) { append = true; res.body?.cancel().catch(() => {}) } // (もう全部あるはず。あとでチェックサムで確かめる)
    else if (res.status === 206) { res.body?.cancel().catch(() => {}); fs.rmSync(part, { force: true }); const e = new Error('続きから取れませんでした'); e.retry = true; throw e }
    else if (res.status !== 200) { res.body?.cancel().catch(() => {}); throw new HttpError(res.status, url) }
    else have = 0
    const len = Number(res.headers.get('content-length')) || 0
    const total = res.status === 416 ? have : (len > 0 ? have + len : (size || -1))
    const out = fs.openSync(part, append ? 'a' : 'w')
    let got = have
    try {
      if (res.status !== 416) for await (const c of res.body) {
        let off = 0
        while (off < c.length) off += fs.writeSync(out, c, off, c.length - off)
        got += c.length; poke(); onProgress?.(got, total)
      }
    } finally { fs.closeSync(out) }
    if (total > 0 && got < total) throw new Error('ダウンロードが途中で切れました: ' + path.basename(dest))
    if (size && got !== size) { fs.rmSync(part, { force: true }); const e = new Error(path.basename(dest) + ' の大きさが一覧と違います(' + got + ' / ' + size + ' バイト)'); e.retry = have > 0; throw e }
    ok = true
  } finally {
    done()
    if (!ok && !canResume) fs.rmSync(part, { force: true })
  }
  // そろったファイル全体でチェックサムを確かめる
  if (sha1 || sha256) {
    const h = crypto.createHash(sha256 ? 'sha256' : 'sha1')
    for await (const c of fs.createReadStream(part)) h.update(c)
    if (h.digest('hex').toLowerCase() !== String(sha256 || sha1).toLowerCase()) {
      fs.rmSync(part, { force: true })
      const e = new Error('チェックサムが一致しません: ' + path.basename(dest))
      e.retry = have > 0 // (前の書きかけが壊れていたなら、最初から取り直せば直る)
      throw e
    }
  }
  fs.renameSync(part, dest) // (あれば置きかえる。消してから名前を変えると、失敗したとき元も無くなる)
}

function causes(e) { const out = []; for (let c = e; c && out.length < 8; c = c.cause) out.push(c); return out }
const isNoSpace = e => causes(e).some(c => c.code === 'ENOSPC' || /No space left/.test(c.message || ''))
// 通信のせいで失敗したか(やり直すと直る見込みがあるか)
function isNetwork(e) {
  if (isNoSpace(e)) return false
  if (causes(e).some(c => c.retry)) return true
  return causes(e).some(c => ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(c.code) || /timeout|fetch failed|terminated|途中で切れ/.test(c.message || '') || (c instanceof HttpError && (c.code === 429 || c.code >= 500)))
}

// 例外を、画面に出す短い日本語にする
function friendly(e) {
  if (isNoSpace(e)) return '空き容量が足りません。ほかのファイルを消して空きを作ってください。'
  for (const c of causes(e)) {
    if (c.code === 'ENOTFOUND' || c.code === 'EAI_AGAIN') return 'ネットにつながっていないようです。Wi-Fi やモバイル通信を確かめてください。'
    if (/timeout/.test(c.message || '') || c.code === 'UND_ERR_CONNECT_TIMEOUT') return '配布元からの返事がありませんでした。少し待ってからやり直してください。'
    if (c.code === 'ECONNREFUSED' || c.code === 'ENETUNREACH' || c.code === 'EHOSTUNREACH') return '配布元につながりませんでした。ネットの状態を確かめてください。'
    if (/certificate|SSL|TLS/i.test(c.message || '') || /^ERR_TLS|CERT/.test(c.code || '')) return '安全な接続ができませんでした。端末の日時が合っているか確かめてください。'
    if (c instanceof HttpError) {
      if (c.code === 404) return '配布元にこのバージョンがありませんでした(404)。'
      if (c.code === 429) return '配布元が混んでいます(429)。少し待ってからやり直してください。'
      if (c.code >= 500) return '配布元で問題が起きているようです(' + c.code + ')。しばらくしてからやり直してください。'
      return '配布元がエラーを返しました(' + c.code + ')。'
    }
    if (c instanceof SyntaxError) return '配布元から思っていない形の返事が来ました。アプリの更新が必要かもしれません。'
  }
  return (e && e.message) || String(e)
}

// 通信の失敗なら、3秒・9秒と待ってやり直す(全部で3回)
async function retrying(what, fn, { tries = 3, log = () => {} } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (e) {
      if (i >= tries || !isNetwork(e)) throw e
      const wait = i === 1 ? 3000 : 9000
      log(what + 'に失敗しました(' + friendly(e) + ')。' + wait / 1000 + '秒後にやり直します(' + (i + 1) + '/' + tries + ')')
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

module.exports = { USER_AGENT, HttpError, getBuffer, getText, getJson, download, friendly, isNetwork, isNoSpace, retrying }
