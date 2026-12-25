// 玄盾(AegisGuard)の保存の受け口(/api/aegis/…)
//   画面(src/web/public/aegis.html)が、端末の中だけで暗号化・難読化したデータを送ってくる。
//   ここは「書き出すだけ」。暗号の計算は画面(WebCrypto)でやる。鍵・合言葉はここには来ない。
//   使い方(画面から):
//     POST /api/aegis/open   {name}            書き出す先を1つ開く → {token}
//     POST /api/aegis/chunk?token=…  (本体=バイト列)  続きを足す(何回でも)
//     POST /api/aegis/close?token=…            仕上げて保存 → {name, path, bytes, sha256}
//     POST /api/aegis/abort?token=…            やめる(途中のファイルは消す)
//     GET  /api/aegis                          保存先のフォルダ・android か
//   守り: token は当て推量できない乱数。名前は安全な形だけ。保存先は決め打ちのフォルダの中だけ。
//         1回の合計・同時の数・置きっぱなしには上限。POST は server.js が x-bot-ui を見て同じ画面からだけ通す。
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ANDROID = process.platform === 'android' || process.env.BOT_APP === '1'
const HOME = process.env.HOME || '/root'
const MAX_TOTAL = 1024 * 1024 * 1024 // 1 ファイル 1GiB まで
const MAX_CHUNK = 4 * 1024 * 1024 // 1 回の送りは 4MiB まで(画面は 256KiB ずつ送る)
const MAX_SESSIONS = 8 // 同時に開ける数
const IDLE_MS = 5 * 60 * 1000 // 5 分さわらなければ片づける
const NAME_RE = /[\/\0\x00-\x1f]/g

function downloadDir () {
  if (process.env.AEGIS_OUT) return process.env.AEGIS_OUT
  if (ANDROID) {
    for (const d of ['/storage/emulated/0/Download', '/sdcard/Download']) {
      try { if (fs.statSync(d).isDirectory()) return d } catch (_) {}
    }
  }
  for (const d of [path.join(HOME, 'Downloads'), path.join(HOME, 'storage', 'downloads')]) {
    try { if (fs.statSync(d).isDirectory()) return d } catch (_) {}
  }
  return HOME
}
function saveDir () { return path.join(downloadDir(), 'AegisGuard') }

function safeName (name) {
  let s = String(name || 'file').replace(NAME_RE, '_')
  s = s.replace(/^\.+/, '_').slice(0, 200) // 先頭の . を消す(隠しファイル・.. 防ぎ)
  return s || 'file'
}

const sessions = new Map()

function sweep () {
  const now = Date.now()
  for (const [token, s] of sessions) {
    if (now - s.touched > IDLE_MS) drop(token, true)
  }
}
let timer = setInterval(sweep, 60 * 1000)
if (timer.unref) timer.unref()

function drop (token, removeFile) {
  const s = sessions.get(token)
  if (!s) return
  sessions.delete(token)
  try { s.stream.destroy() } catch (_) {}
  if (removeFile) fs.rm(s.tmp, { force: true }, () => {})
}

// 置きっぱなしの .part を起動のときに1度だけ片づける
let cleaned = false
function cleanOrphans () {
  if (cleaned) return
  cleaned = true
  const dir = saveDir()
  fs.readdir(dir, (err, list) => {
    if (err) return
    for (const n of list) {
      if (!/^\.ag-.*\.part$/.test(n)) continue
      const p = path.join(dir, n)
      fs.stat(p, (e, st) => { if (!e && Date.now() - st.mtimeMs > IDLE_MS) fs.rm(p, { force: true }, () => {}) })
    }
  })
}

function readChunk (req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []
    let size = 0, done = false
    const fail = e => { if (done) return; done = true; reject(e) }
    req.on('data', c => {
      if (done) return
      size += c.length
      if (size > limit) return fail(new Error('1 回の送りが大きすぎます'))
      parts.push(c)
    })
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(parts, size)) } })
    req.on('aborted', () => fail(new Error('送るのが途中で切れました')))
    req.on('error', fail)
  })
}

async function handle (req, res, url, send, readBody) {
  const P = url.pathname.slice('/api/aegis'.length) || '/'

  if (req.method === 'GET' && P === '/') {
    return send(res, 200, { android: ANDROID, saveDir: saveDir(), open: sessions.size })
  }

  if (req.method !== 'POST') return send(res, 404, { error: 'not found' })

  if (P === '/open') {
    const body = await readBody(req)
    if (sessions.size >= MAX_SESSIONS) return send(res, 429, { error: '保存の処理が多すぎます。少し待ってください' })
    const name = safeName(body && body.name)
    const dir = saveDir()
    try { fs.mkdirSync(dir, { recursive: true }) } catch (e) { return send(res, 500, { error: '保存フォルダを作れません: ' + e.message }) }
    cleanOrphans()
    const token = crypto.randomBytes(24).toString('hex')
    const tmp = path.join(dir, '.ag-' + token.slice(0, 16) + '.part')
    let stream
    try { stream = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }) } catch (e) { return send(res, 500, { error: '書き出せません: ' + e.message }) }
    stream.on('error', () => drop(token, true))
    sessions.set(token, { stream, tmp, name, size: 0, hash: crypto.createHash('sha256'), touched: Date.now(), writing: false })
    return send(res, 200, { token })
  }

  const token = url.searchParams.get('token') || ''
  if (!/^[0-9a-f]{48}$/.test(token)) return send(res, 400, { error: 'token がおかしいです' })
  const s = sessions.get(token)
  if (!s) return send(res, 404, { error: 'その保存先はありません(時間切れかもしれません)' })

  if (P === '/chunk') {
    if (s.writing) return send(res, 409, { error: '前の送りがまだ終わっていません' })
    s.writing = true
    let buf
    try { buf = await readChunk(req, MAX_CHUNK) } catch (e) { s.writing = false; drop(token, true); return send(res, 400, { error: e.message }) }
    if (s.size + buf.length > MAX_TOTAL) { s.writing = false; drop(token, true); return send(res, 413, { error: '大きすぎます(1GiB まで)' }) }
    s.size += buf.length
    s.hash.update(buf)
    s.touched = Date.now()
    s.stream.write(buf, err => {
      s.writing = false
      if (err) { drop(token, true); if (!res.headersSent) send(res, 500, { error: '書き出しに失敗しました' }); return }
      if (!res.headersSent) send(res, 200, { ok: true, bytes: s.size })
    })
    return
  }

  if (P === '/close') {
    sessions.delete(token)
    const sha256 = s.hash.digest('hex')
    await new Promise(r => s.stream.end(r))
    const dir = saveDir()
    let name = s.name
    let dest = path.join(dir, name)
    // 同じ名前があったら、消さずに後ろに番号を足す(本人のデータを上書きしない)
    if (fs.existsSync(dest)) {
      const ext = path.extname(name), base = name.slice(0, name.length - ext.length)
      let i = 1
      do { name = base + '(' + i + ')' + ext; dest = path.join(dir, name); i++ } while (fs.existsSync(dest) && i < 10000)
    }
    try { fs.renameSync(s.tmp, dest) } catch (e) { fs.rm(s.tmp, { force: true }, () => {}); return send(res, 500, { error: '保存に失敗しました: ' + e.message }) }
    return send(res, 200, { name, path: dest, bytes: s.size, sha256 })
  }

  if (P === '/abort') {
    drop(token, true)
    return send(res, 200, { ok: true })
  }

  return send(res, 404, { error: 'not found' })
}

module.exports = { handle, saveDir, safeName, _sessions: sessions }
