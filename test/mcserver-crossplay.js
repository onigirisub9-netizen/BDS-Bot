// 自作サーバーに、Java 版(26.1)と統合版(1.26.60)の2人で入って、互いに見える・話せる・ブロックが伝わるかを試す
//   node test/mcserver-crossplay.js <mineflayer のある node_modules の場所>
//   (mineflayer は配る物には入れない。試すときだけ一時フォルダに入れる)
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const mfDir = process.argv[2] || process.env.MINEFLAYER_DIR
if (!mfDir) { console.log('⏭️ mineflayer の場所がないので飛ばす(node test/mcserver-crossplay.js <node_modules の場所>)'); process.exit(0) }
const mineflayer = require(path.join(mfDir, 'mineflayer'))
const { Vec3 } = require(path.join(mfDir, 'vec3'))
const { createClient } = require('../src/core/bedrock-client')

const port = 19300 + Math.floor(Math.random() * 300)
const javaPort = 25600 + Math.floor(Math.random() * 300)
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-cross-'))
fs.mkdirSync(path.join(dataDir, 'plugins'))
fs.writeFileSync(path.join(dataDir, 'plugins', 'greet.js'), "module.exports = api => { api.on('join', p => p.tell('GREET ' + p.edition)); api.command('ping', {}, p => p.tell('PONG ' + p.edition)) }")
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--java-port', String(javaPort), '--no-lan', '--op', 'JavaA', '--offline-ops'], { env: { ...process.env, MCSERVER_DATA: dataDir, MCSERVER_JAVA_VERSION: '26.1' }, stdio: ['ignore', 'pipe', 'pipe'] })
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const sleep = ms => new Promise(r => setTimeout(r, ms))
// 条件がそろうまで待つ(最大 ms)
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(100) } return !!cond() }
const results = []
const ok = (name, cond, extra = '') => results.push((cond ? '✅ ' : '❌ ') + name + (cond || !extra ? '' : ' ' + String(extra).slice(0, 300)))
const finish = code => { server.kill(); setTimeout(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch (_) {} process.exit(code) }, 1500) }

;(async () => {
  for (let i = 0; i < 60 && !/サーバーを起動しました/.test(serverLog); i++) await sleep(500)
  // Java 版
  const java = mineflayer.createBot({ host: '127.0.0.1', port: javaPort, username: 'JavaA', version: '26.1', auth: 'offline' }) // (mineflayer は 26.3 をまだ知らないので、サーバーを 26.1 にして試す。26.3 は test/mcserver-java263.js)
  const jchat = []
  java.on('messagestr', m => jchat.push(m))
  java.on('error', e => jchat.push('ERROR ' + e.message))
  await new Promise((res, rej) => { java.once('spawn', res); java.once('kicked', r => rej(new Error('Java が蹴られた: ' + r))); setTimeout(() => rej(new Error('Java が入れない')), 60000) })
  // (位置とあいさつが届くまで待つ。スマホが重いと3秒では足りないことがあった)
  for (let i = 0; i < 30 && (!java.entity?.position || (java.entity.position.x === 0 && java.entity.position.z === 0) || !jchat.some(m => m.includes('GREET java'))); i++) await sleep(500)
  await sleep(1000)
  ok('Java 版で入れる', true)
  const below = java.blockAt(java.entity.position.offset(0, -1, 0))
  ok('Java 版から足もとの地面が見える', below && below.name !== 'air', below?.name + ' @' + java.entity.position)
  ok('Java 版でもプラグインが効く(join)', jchat.some(m => m.includes('GREET java')), JSON.stringify(jchat))
  // 統合版
  const bed = createClient({ host: '127.0.0.1', port, username: 'BedB', version: require('../mcserver/src/registry').LATEST, transport: 'raknet', auth: 'offline' })
  const btext = []
  const bplayers = new Map()
  const bblocks = []
  bed.on('text', p => btext.push(p.message))
  bed.on('add_player', p => bplayers.set(p.username, p))
  bed.on('update_block', p => bblocks.push(p))
  let bmoves = 0
  bed.on('move_player', () => { bmoves++ })
  await new Promise((res, rej) => { bed.on('spawn', res); bed.on('error', rej); setTimeout(() => rej(new Error('統合版が入れない')), 60000) })
  await sleep(2500)
  ok('統合版から Java の人が見える', bplayers.has('JavaA'), [...bplayers.keys()].join(','))
  const jEntity = Object.values(java.entities).find(e => e.type === 'player' && e.username === 'BedB')
  ok('Java 版から統合版の人が見える', !!jEntity, Object.values(java.entities).map(e => e.type + ':' + e.username).join(','))
  ok('統合版でもプラグインが効く(join)', btext.some(m => m.includes('GREET bedrock')), JSON.stringify(btext))
  // チャット
  java.chat('java says hi')
  ok('Java のチャットが統合版に届く', await until(() => btext.some(m => m.includes('java says hi'))), JSON.stringify(btext.slice(-3)))
  bed.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'BedB', message: 'bedrock says hi', xuid: '', platform_chat_id: '', has_filtered_message: false })
  ok('統合版のチャットが Java に届く', await until(() => jchat.some(m => m.includes('bedrock says hi'))), JSON.stringify(jchat.slice(-3)))
  // 動き
  const before = bmoves
  const start = java.entity.position.clone()
  java.setControlState('forward', true)
  await sleep(800)
  java.setControlState('forward', false)
  await sleep(500)
  ok('Java の人の動きが統合版に届く', bmoves > before, 'moves=' + (bmoves - before) + ' 動いた距離=' + java.entity.position.distanceTo(start).toFixed(2))
  // ブロック: Java でコマンドで置いて、統合版に届くか
  const p0 = java.entity.position.floored()
  const target = p0.offset(2, 5, 0)
  java.chat('/setblock ' + target.x + ' ' + target.y + ' ' + target.z + ' gold_block')
  await sleep(800)
  ok('Java の /setblock が統合版に届く', bblocks.some(u => u.position.x === target.x && u.position.y === target.y && u.position.z === target.z), JSON.stringify(bblocks.slice(-2).map(u => u.position)))
  ok('Java 版にもそのブロックが見える', java.blockAt(target)?.name === 'gold_block', java.blockAt(target)?.name)
  // Java でブロックを置く(クリエイティブ)
  java.chat('/gamemode creative')
  await sleep(500)
  java.chat('/give JavaA stone 5')
  await sleep(800)
  const stone = java.inventory.items().find(i => i.name === 'stone')
  ok('/give の石が Java の持ち物に入る', !!stone, java.inventory.items().map(i => i.name + 'x' + i.count).join(','))
  if (stone) {
    await java.equip(stone, 'hand').catch(() => {})
    const ref = java.blockAt(target)
    const n = bblocks.length
    try { await java.placeBlock(ref, new Vec3(0, 1, 0)) } catch (e) { jchat.push('place: ' + e.message) }
    await sleep(800)
    ok('Java で置いた石が統合版に届く', bblocks.slice(n).some(u => u.position.y === target.y + 1), JSON.stringify(bblocks.slice(n).map(u => u.position)) + ' ' + jchat.slice(-2))
    const n2 = bblocks.length
    try { await java.dig(java.blockAt(target.offset(0, 1, 0)), true) } catch (e) { jchat.push('dig: ' + e.message) }
    await sleep(800)
    ok('Java で壊したのが統合版に届く', bblocks.slice(n2).some(u => u.position.y === target.y + 1), JSON.stringify(bblocks.slice(n2).map(u => u.position)) + ' ' + jchat.slice(-2))
  }
  // 統合版でコマンド・プラグインのコマンド
  bed.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'BedB', message: '/ping', xuid: '', platform_chat_id: '', has_filtered_message: false })
  java.chat('/ping')
  await sleep(800)
  ok('プラグインのコマンドが両方で動く', btext.some(m => m.includes('PONG bedrock')) && jchat.some(m => m.includes('PONG java')))
  // サバイバルで壊した物を Java の人が拾う
  java.chat('/gamemode survival')
  await sleep(500)
  const dpos = java.entity.position.floored().offset(1, 0, 0)
  java.chat('/setblock ' + dpos.x + ' ' + (dpos.y - 1) + ' ' + dpos.z + ' stone')
  java.chat('/setblock ' + dpos.x + ' ' + dpos.y + ' ' + dpos.z + ' dirt')
  await sleep(800)
  const dirtBefore = java.inventory.items().filter(i => i.name === 'dirt').reduce((a, i) => a + i.count, 0)
  try { await java.dig(java.blockAt(dpos), true) } catch (e) { jchat.push('dig2: ' + e.message) }
  await sleep(1200)
  // (アイテムは本物と同じく少し飛ぶので、届かなければアイテムのほうへ歩く)
  for (let i = 0; i < 20; i++) {
    const it = java.nearestEntity(e => e.name === 'item' || e.displayName === 'Item')
    if (!it || it.position.distanceTo(java.entity.position) < 1.2) break
    await java.lookAt(it.position.offset(0, 0.2, 0), true)
    java.setControlState('forward', true)
    await sleep(100)
  }
  java.setControlState('forward', false)
  await sleep(1300)
  const dirtAfter = java.inventory.items().filter(i => i.name === 'dirt').reduce((a, i) => a + i.count, 0)
  ok('Java でサバイバルで壊した土を拾う', dirtAfter > dirtBefore, 'before=' + dirtBefore + ' after=' + dirtAfter + ' ' + jchat.slice(-2))
  // 殴り合い: 統合版の人を Java の人の横へ
  bed.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'BedB', message: '/spawn', xuid: '', platform_chat_id: '', has_filtered_message: false })
  java.chat('/tp BedB JavaA')
  await sleep(1200)
  let bhealth = 20
  bed.on('update_attributes', p => { const h = p.attributes.find(a => a.name === 'minecraft:health'); if (h) bhealth = h.current })
  const target2 = Object.values(java.entities).find(e => e.type === 'player' && e.username === 'BedB')
  if (target2) java.attack(target2)
  await sleep(800)
  ok('Java の人が統合版の人を殴ると体力が減る', bhealth < 20, 'health=' + bhealth + ' 相手=' + (target2 ? target2.position : 'なし'))
  const jh0 = java.health
  const jid = [...bplayers.values()].find(p => p.username === 'JavaA')?.runtime_id
  bed.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use_on_entity', actions: [], transaction_data: { entity_runtime_id: jid, action_type: 'attack', hotbar_slot: 0, hand: 'main_hand', held_item: { network_id: 0 }, player_pos: { x: 0, y: 0, z: 0 }, click_pos: { x: 0, y: 0, z: 0 } } } })
  await sleep(800)
  ok('統合版の人が Java の人を殴ると体力が減る', java.health < jh0, 'health ' + jh0 + ' -> ' + java.health)
  // Java の人が倒されて起き上がる
  let dead = false
  java.once('death', () => { dead = true })
  java.chat('/kill')
  await sleep(1500)
  if (java.health <= 0) java.respawn?.()
  await sleep(2000)
  ok('Java の人が倒されて起き上がる', dead && java.health === 20, 'dead=' + dead + ' health=' + java.health)
  // 抜ける
  java.quit()
  await sleep(2500)
  ok('Java の人が抜けたら統合版に知らせが届く', btext.some(m => /JavaA がゲームを抜けました/.test(m)), JSON.stringify(btext.slice(-2)))
  bed.disconnect()
  console.log(results.join('\n'))
  const bad = results.filter(r => r.startsWith('❌')).length
  console.log(bad ? '\n❌ ' + bad + ' 件おかしい' : '\n✅ Java と統合版のいっしょの試験: 全部OK')
  if (bad) console.log(serverLog.slice(-2500))
  finish(bad ? 1 : 0)
})().catch(e => { console.log(results.join('\n')); console.log('❌', e.stack || e); console.log(serverLog.slice(-3000)); finish(1) })
