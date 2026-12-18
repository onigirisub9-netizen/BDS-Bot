// ログインで送る端末の情報: 描画距離(MaxViewDistance)・メモリの段階(MemoryTier)が本物の端末らしい値か
// (ライブラリは 0 を送っていて、Realms で断られた)
// bot の createClient がライブラリに渡す設定を捕まえ、ライブラリのログインの組み立て(handshake/login.js)で実際に署名した中身を読む
const assert = require('assert')
const os = require('os')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('events')
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bdsbot-login-'))
const bedrock = require('bedrock-protocol')
let captured
bedrock.createClient = options => { captured = options; const c = new EventEmitter(); c.queue = () => {}; c.write = () => {}; c.profile = {}; return c }
const { createClient } = require('../src/core/bedrock-client')
const login = require('bedrock-protocol/src/handshake/login')
const JWT = require('jsonwebtoken')

const version = '1.26.60'
const check = (env, want) => {
  if (env === undefined) delete process.env.MAX_VIEW_DISTANCE; else process.env.MAX_VIEW_DISTANCE = env
  createClient({ host: '127.0.0.1', port: 19132, username: 'LoginTest', version, transport: 'raknet', auth: 'offline' })
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
  const client = { versionGreaterThanOrEqualTo: () => true, profile: { name: 'LoginTest' }, ecdhKeyPair: { privateKey }, clientX509: 'x' }
  login(client, null, { ...captured, deviceOS: 12 })
  client.createClientUserChain(privateKey)
  const d = JWT.decode(client.clientUserChain)
  assert.strictEqual(d.MaxViewDistance, want, `MaxViewDistance=${d.MaxViewDistance}`)
  assert.ok(d.MaxViewDistance >= 5 && d.MaxViewDistance <= 96)
  assert.ok(d.MemoryTier >= 1, `MemoryTier=${d.MemoryTier}`)
  return d
}
const d = check(undefined, 12)
check('200', 96)
check('1', 6)
console.log(`✅ ログインの端末の情報: MaxViewDistance=${d.MaxViewDistance} MemoryTier=${d.MemoryTier}(MAX_VIEW_DISTANCE は 6〜96 に収める)`)
