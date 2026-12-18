// 自作サーバーに Java 版 26.3 で入れるかを試す(mineflayer はまだ 26.3 を知らないので、minecraft-protocol だけで)
//   入る → 地形(チャンク)が読める → 統合版の人が見える → チャットが両方に届く → 統合版の人の動きが届く
require('../src/core/protocol-ext')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const mc = require('minecraft-protocol')
const { createClient } = require('../src/core/bedrock-client')

const port = 19500 + Math.floor(Math.random() * 200), javaPort = 25700 + Math.floor(Math.random() * 200)
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcs263-'))
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--java-port', String(javaPort), '--no-lan'], { env: { ...process.env, MCSERVER_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
server.stdout.on('data', b => { log += b }); server.stderr.on('data', b => { log += b })
const results = []
const ok = (name, cond) => { results.push([name, !!cond]); console.log((cond ? '✅ ' : '❌ ') + name) }
const wait = (ms) => new Promise(r => setTimeout(r, ms))
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await wait(200) } return false }

;(async () => {
  await until(() => /☕ Java 版 26\.3 の受け口/.test(log), 40000)
  ok('Java 26.3 の受け口が開く', /☕ Java 版 26\.3 の受け口/.test(log))
  const j = mc.createClient({ host: '127.0.0.1', port: javaPort, username: 'J263', version: '26.3' })
  let chunks = 0, spawned = false, sawBed = false, chatFromBed = false, moved = false, errors = []
  let bedId = null
  j.on('map_chunk', () => chunks++)
  j.on('position', p => { spawned = true; j.write('teleport_confirm', { teleportId: p.teleportId, x: p.x, y: p.y, z: p.z, yRot: p.yaw || 0, xRot: p.pitch || 0 }) })
  j.on('spawn_entity', p => { if (p.type !== undefined) { bedId = bedId ?? p.entityId; sawBed = true } })
  j.on('entity_teleport', p => { if (p.entityId === bedId) moved = true })
  j.on('sync_entity_position', p => { if (p.entityId === bedId) moved = true })
  j.on('rel_entity_move', p => { if (p.entityId === bedId) moved = true })
  j.on('system_chat', p => { if (JSON.stringify(p).includes('こんにちは26.3')) chatFromBed = true })
  j.on('player_chat', p => { if (JSON.stringify(p).includes('こんにちは26.3')) chatFromBed = true })
  j.on('error', e => errors.push(e.message))
  await until(() => spawned && chunks > 5, 30000)
  ok('Java 26.3 で入れて、地形が届く(チャンク ' + chunks + ' 個)', spawned && chunks > 5)
  const bed = createClient({ host: '127.0.0.1', port, username: 'BedB', version: require('../mcserver/src/registry').LATEST, transport: 'raknet', auth: 'offline' })
  let bedSpawned = false, bedGotJava = false
  bed.on('spawn', () => { bedSpawned = true })
  bed.on('text', p => { if (JSON.stringify(p).includes('やあ26.3')) bedGotJava = true })
  await until(() => bedSpawned, 30000)
  ok('統合版の人も入れる', bedSpawned)
  await until(() => sawBed, 10000)
  ok('Java の人に統合版の人が見える', sawBed)
  bed.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'BedB', message: 'こんにちは26.3', xuid: '', platform_chat_id: '', has_filtered_message: false })
  await until(() => chatFromBed, 8000)
  ok('統合版のチャットが Java に届く', chatFromBed)
  j.chat('やあ26.3')
  await until(() => bedGotJava, 8000)
  ok('Java のチャットが統合版に届く', bedGotJava)
  const pos = { x: 0.5, y: 80, z: 0.5 }
  for (let i = 0; i < 10; i++) { pos.x += 0.3; bed.queue('player_auth_input', { pitch: 0, yaw: 0, position: { ...pos }, move_vector: { x: 0, z: 1 }, head_yaw: 0, input_data: {}, input_mode: 'touch', play_mode: 'normal', interaction_model: 'touch', interact_rotation: { x: 0, z: 0 }, tick: BigInt(i + 1), delta: { x: 0.3, y: 0, z: 0 }, analogue_move_vector: { x: 0, z: 0 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 0 } }); await wait(100) }
  await until(() => moved, 6000)
  ok('統合版の人の動きが Java に届く', moved)
  ok('Java 側で通信のエラーがない', errors.length === 0)
  if (errors.length) console.log(errors.slice(0, 3).join(' / '))
  try { j.end(); bed.close() } catch (_) {}
  server.kill()
  const bad = results.filter(r => !r[1])
  if (bad.length) { console.log(log.split('\n').filter(l => /⚠️|Error|エラー/.test(l)).slice(-10).join('\n')); console.log('❌ Java 26.3 の試験: ' + bad.length + ' 個だめ'); process.exit(1) }
  console.log('✅ Java 26.3 の試験: 全部OK'); process.exit(0)
})().catch(e => { console.log('❌', e); server.kill(); process.exit(1) })
setTimeout(() => { console.log('❌ 時間切れ'); server.kill(); process.exit(1) }, 150000)
