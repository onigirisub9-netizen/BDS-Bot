// 玄盾(AegisGuard)の試験: 端末の中の暗号・難読化エンジンの往復と、保存の受け口(aegis-api)
'use strict'
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')

// ---- エンジン(画面で動く JS)を node に読み込む ----
globalThis.btoa = s => Buffer.from(s, 'binary').toString('base64')
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary')
globalThis.JSZip = require('../src/web/aegis/jszip.min.js')
const AEGDIR = path.join(__dirname, '..', 'src', 'web', 'aegis')
for (const f of ['core.js', 'stream.js', 'archive.js']) {
  // eslint-disable-next-line no-eval
  ;(0, eval)(fs.readFileSync(path.join(AEGDIR, f), 'utf8'))
}
const { Aegis, AegisStream, AegisArchive } = globalThis

const te = new TextEncoder(), td = new TextDecoder()
function fileLike (buf, name) {
  return {
    name, size: buf.length,
    slice (a, b) { const s = buf.subarray(a, b === undefined ? buf.length : b); return { arrayBuffer: async () => s.buffer.slice(s.byteOffset, s.byteOffset + s.byteLength) } },
    async arrayBuffer () { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) },
    async text () { return td.decode(buf) }
  }
}
async function collect (fn) { const parts = []; await fn(c => { parts.push(Buffer.from(c)) }); return Buffer.concat(parts) }

let passed = 0
async function t (name, fn) { await fn(); passed++; console.log('  ok ' + name) }

async function engineTests () {
  console.log('engine:')

  await t('AGX3 暗号化→復号で元にもどる', async () => {
    const src = te.encode('秘密のメモ secret 123')
    const enc = await Aegis.encrypt(src, 'memo.txt', 'longpassphrase12')
    assert.strictEqual(enc.name, 'memo.txt.agx')
    assert.strictEqual(td.decode(enc.data.slice(0, 4)), 'AGX3')
    const dec = await Aegis.decrypt(enc.data, 'longpassphrase12')
    assert.strictEqual(dec.name, 'memo.txt')
    assert.strictEqual(td.decode(dec.data), '秘密のメモ secret 123')
  })

  await t('合言葉が違うと復号できない', async () => {
    const enc = await Aegis.encrypt(te.encode('x'), 'a.txt', 'longpassphrase12')
    await assert.rejects(() => Aegis.decrypt(enc.data, 'wrongpassphrase9'))
  })

  await t('合言葉 12 文字未満は断る', async () => {
    await assert.rejects(() => Aegis.encrypt(te.encode('x'), 'a.txt', 'short'))
  })

  await t('JavaScript 包装は動く形になる', async () => {
    const code = 'globalThis.__ag_test = 41 + 1;'
    const r = await Aegis.process(te.encode(code), 'x.js', 'js', 'strong', '')
    assert.ok(r.name.endsWith('.protected.js'))
    delete globalThis.__ag_test
    ;(0, eval)(td.decode(r.data))
    assert.strictEqual(globalThis.__ag_test, 42)
    delete globalThis.__ag_test
  })

  await t('JSON を詰める(中身は同じ)', async () => {
    const obj = { a: 1, b: [1, 2, { c: '  空白  ' }] }
    const r = await Aegis.process(te.encode(JSON.stringify(obj, null, 2)), 'x.json', 'json', 'strong', '')
    assert.deepStrictEqual(JSON.parse(td.decode(r.data)), obj)
    assert.ok(!/\n/.test(td.decode(r.data)))
  })

  await t('AGX4 ストリーム暗号化→復号で元にもどる', async () => {
    const src = Buffer.from('A'.repeat(700 * 1024) + '終わり')
    const key = 'streampassphrase1'
    const encBuf = await collect(emit => AegisStream.encryptFile(fileLike(src, 'big.bin'), key, emit, null, { aborted: false }))
    assert.strictEqual(td.decode(encBuf.subarray(0, 4)), 'AGX4')
    const info = await AegisStream.inspectHeader(fileLike(encBuf, 'big.bin.agx'))
    assert.strictEqual(info.name, 'big.bin')
    const decBuf = await collect(emit => AegisStream.decryptFile(fileLike(encBuf, 'big.bin.agx'), key, emit, null, { aborted: false }))
    assert.ok(decBuf.equals(src))
  })

  await t('AGX4 復号は合言葉違いを弾く', async () => {
    const encBuf = await collect(emit => AegisStream.encryptFile(fileLike(Buffer.from('hello'), 'a'), 'streampassphrase1', emit, null, { aborted: false }))
    await assert.rejects(() => collect(emit => AegisStream.decryptFile(fileLike(encBuf, 'a.agx'), 'streampassphrase2', emit, null, { aborted: false })))
  })

  await t('漢字アーカイブ: 単一ファイルを守って、もどすと元に戻る', async () => {
    const src = Buffer.from('元のバイト列 0123')
    const prot = await AegisArchive.hanProtectArchive(fileLike(src, 'data.bin'), 'hanpassphrase123')
    assert.ok(prot.name.endsWith('.han.zip'))
    const back = await AegisArchive.hanRestoreArchive(fileLike(Buffer.from(prot.data), 'x.han.zip'), 'hanpassphrase123')
    assert.strictEqual(back.name, 'data.bin')
    assert.ok(Buffer.from(back.data).equals(src))
  })
}

// ---- 保存の受け口(aegis-api) ----
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-test-'))
process.env.AEGIS_OUT = OUT
const api = require('../src/web/aegis-api')

function fakeReq (bodyBuf) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.setEncoding = () => {}
  req.complete = true
  process.nextTick(() => { if (bodyBuf && bodyBuf.length) req.emit('data', bodyBuf); req.emit('end') })
  return req
}
function fakeRes () { return { status: 0, body: null, headersSent: false } }
function send (res, status, body) { res.status = status; res.body = body; res.headersSent = true }
async function readBody (req) {
  const parts = []
  await new Promise(r => { req.on('data', c => parts.push(Buffer.from(c, 'utf8'))); req.on('end', r) })
  const s = Buffer.concat(parts).toString('utf8')
  return s ? JSON.parse(s) : {}
}
async function call (method, pathname, { json, raw } = {}) {
  const req = method === 'POST' ? fakeReq(json ? Buffer.from(JSON.stringify(json)) : raw) : new EventEmitter()
  req.method = method
  const res = fakeRes()
  const url = new URL('http://x' + pathname)
  await api.handle(req, res, url, send, readBody)
  // close は stream を待つので少し待つ
  await new Promise(r => setTimeout(r, 20))
  return res
}

async function apiTests () {
  console.log('save api:')

  await t('GET /api/aegis は保存先を返す', async () => {
    const r = await call('GET', '/api/aegis')
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.body.saveDir, path.join(OUT, 'AegisGuard'))
  })

  await t('open→chunk→close で中身どおり保存される', async () => {
    const data = Buffer.from('こんにちは world'.repeat(100))
    const o = await call('POST', '/api/aegis/open', { json: { name: 'hello.agx' } })
    assert.strictEqual(o.status, 200); assert.match(o.body.token, /^[0-9a-f]{48}$/)
    const c = await call('POST', '/api/aegis/chunk?token=' + o.body.token, { raw: data })
    assert.strictEqual(c.status, 200)
    const z = await call('POST', '/api/aegis/close?token=' + o.body.token)
    assert.strictEqual(z.status, 200)
    assert.strictEqual(z.body.name, 'hello.agx')
    assert.strictEqual(path.dirname(z.body.path), path.join(OUT, 'AegisGuard'))
    assert.ok(fs.readFileSync(z.body.path).equals(data))
    const crypto = require('crypto')
    assert.strictEqual(z.body.sha256, crypto.createHash('sha256').update(data).digest('hex'))
  })

  await t('同じ名前は上書きせず (1) を付ける', async () => {
    const mk = async () => { const o = await call('POST', '/api/aegis/open', { json: { name: 'dup.bin' } }); await call('POST', '/api/aegis/chunk?token=' + o.body.token, { raw: Buffer.from('x') }); return (await call('POST', '/api/aegis/close?token=' + o.body.token)).body.name }
    assert.strictEqual(await mk(), 'dup.bin')
    assert.strictEqual(await mk(), 'dup(1).bin')
  })

  await t('危ない名前は安全な形にする', async () => {
    const o = await call('POST', '/api/aegis/open', { json: { name: '../../etc/passwd' } })
    await call('POST', '/api/aegis/chunk?token=' + o.body.token, { raw: Buffer.from('x') })
    const z = await call('POST', '/api/aegis/close?token=' + o.body.token)
    assert.strictEqual(path.dirname(z.body.path), path.join(OUT, 'AegisGuard'))
    assert.ok(!z.body.name.includes('/'))
  })

  await t('abort で途中のファイルは消える', async () => {
    const o = await call('POST', '/api/aegis/open', { json: { name: 'gone.bin' } })
    await call('POST', '/api/aegis/chunk?token=' + o.body.token, { raw: Buffer.from('y') })
    const before = fs.readdirSync(path.join(OUT, 'AegisGuard')).filter(n => n.startsWith('.ag-'))
    assert.ok(before.length >= 1)
    const a = await call('POST', '/api/aegis/abort?token=' + o.body.token)
    assert.strictEqual(a.status, 200)
    const after = fs.readdirSync(path.join(OUT, 'AegisGuard')).filter(n => n.startsWith('.ag-'))
    assert.strictEqual(after.length, 0)
  })

  await t('知らない token は断る', async () => {
    const r = await call('POST', '/api/aegis/chunk?token=' + 'f'.repeat(48), { raw: Buffer.from('x') })
    assert.strictEqual(r.status, 404)
  })

  await t('token の形が違うと断る', async () => {
    const r = await call('POST', '/api/aegis/chunk?token=abc', { raw: Buffer.from('x') })
    assert.strictEqual(r.status, 400)
  })

  await t('1 回の送りが大きすぎると断る', async () => {
    const o = await call('POST', '/api/aegis/open', { json: { name: 'toobig.bin' } })
    const big = Buffer.alloc(4 * 1024 * 1024 + 10)
    const r = await call('POST', '/api/aegis/chunk?token=' + o.body.token, { raw: big })
    assert.strictEqual(r.status, 400)
  })
}

;(async () => {
  await engineTests()
  await apiTests()
  fs.rmSync(OUT, { recursive: true, force: true })
  console.log('\n玄盾の試験 ' + passed + ' 件 すべて通りました')
})().catch(e => { console.error('\n失敗:', e && e.stack || e); process.exit(1) })
