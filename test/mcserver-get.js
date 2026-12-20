// !get(材料をたどって手に入れる)と水バケツ着地を、自作サーバーと本物の bot で試す
//   npm run test:get
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createClient } = require('../src/core/bedrock-client')
const PART = process.env.GET_PART
if (!PART) {
  // 落ちる係・頼まれる係・自分で決める係を、別々のサーバーで同時に試す(同じ所にいると、戦い始める)
  let left = 3
  let bad = 0
  for (const part of ['fall', 'get', 'auto']) {
    let out = ''
    const c = spawn(process.execPath, [__filename], { env: { ...process.env, GET_PART: part }, stdio: ['ignore', 'pipe', 'inherit'] })
    c.stdout.on('data', d => { out += d })
    c.on('close', code => { console.log(`--- ${part} ---\n${out}`); if (code) bad++; if (--left === 0) process.exit(bad ? 1 : 0) })
  }
  return
}
const port = Number(process.env.MCSERVER_TEST_PORT || ({ fall: 19400, get: 19600, auto: 19800 })[PART] + Math.floor(Math.random() * 150))
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-get-'))
const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcserver', 'index.js'), '--port', String(port), '--no-lan', '--no-java'], { env: { ...process.env, MCSERVER_DATA: dataDir, MCSERVER_STDIN: '1', MCSERVER_SEED: process.env.MCSERVER_SEED || '4242' }, stdio: ['pipe', 'pipe', 'pipe'] })
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const ok = (name, cond, extra = '') => results.push((cond ? '✅ ' : '❌ ') + name + (extra ? ' (' + String(extra).slice(0, 400) + ')' : ''))
const bots = []
const finish = code => {
  for (const b of bots) b.proc.kill()
  server.kill()
  console.log(results.join('\n'))
  if (process.env.DEBUG) for (const b of bots) fs.writeFileSync(path.join(process.env.DEBUG, b.name + '.log'), b.log)
  console.log(code ? '\n❌ !get・水バケツ: 失敗あり' : '\n✅ !get・水バケツ: 全部OK')
  setTimeout(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch (_) {} process.exit(code) }, 1500)
}

;(async () => {
  const t0 = Date.now()
  while (!/サーバーを起動しました/.test(serverLog)) { if (Date.now() - t0 > 60000) { ok('サーバーが起動する', false, serverLog.slice(-500)); return finish(1) } await sleep(200) }
  const boss = createClient({ host: '127.0.0.1', port, username: 'Boss', version: require('../mcserver/src/registry').LATEST, transport: 'raknet', auth: 'offline' })
  await new Promise((resolve, reject) => { boss.on('spawn', resolve); boss.on('error', reject); setTimeout(() => reject(new Error('Boss が入れない')), 30000) })
  boss.on('start_game', p => { boss.sg = p })
  const placed = new Map() // "x,y,z" → ブロックの番号
  const updates = [] // ["x,y,z", 番号] を来た順に
  boss.on('update_block', p => { if (p.layer === 0 || p.layer === undefined) { const k = p.position.x + ',' + p.position.y + ',' + p.position.z; placed.set(k, p.block_runtime_id); updates.push([k, p.block_runtime_id]) } })
  const say = msg => boss.queue('text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Boss', message: msg, xuid: '', platform_chat_id: '', has_filtered_message: false, filtered_message: '' })
  const chats = []
  boss.on('text', p => { if (p.source_name === 'GetBot' || /GetBot/.test(p.message || '')) chats.push(p.message) })
  const wait = async (sec, cond) => { const end = Date.now() + sec * 1000; while (Date.now() < end) { if (cond()) return true; await sleep(100) } return false }
  const cmd = line => server.stdin.write(line + '\n')
  const join = async (name, owner, env) => {
    const b = { name, log: '' }
    b.proc = spawn(process.execPath, ['bot.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BOT_NAME: name, OWNER: owner, BOT_LANG_FIXED: 'ja', NETHERNET: '0', TEAM_DIR: dataDir, ...env } })
    b.proc.stdout.on('data', d => { b.log += d })
    b.proc.stderr.on('data', d => { b.log += d })
    bots.push(b)
    ok(name + ' が入れた', await wait(60, () => serverLog.includes(name + ' がゲームに参加')), '')
    return b
  }
  const lines = (b, from, re) => b.log.slice(from).split('\n').filter(l => re.test(l)).slice(-10).join(' / ')
  const give = async (name, item, n) => { const from = serverLog.length; cmd(`give ${name} ${item} ${n}`); await wait(5, () => serverLog.slice(from).includes('個渡しました')); await sleep(500) }

  // ---- 落ちる係(自由に動く・自分の仕事はしない) ----
  const falling = async () => {
    const b = await join('FallBot', 'Boss', { BEHAVIOR: 'auto', SURVIVAL: '0' })
    await sleep(9000) // 入った直後は、地形を待ってわざと止まっている
    await give('FallBot', 'water_bucket', 1)
    for (const high of [12, 20, 12, 30, 60]) {
      const from = b.log.length
      cmd(`tp FallBot ~ ~${high} ~`)
      const back = await wait(20, () => /🪣 (水をすくって戻した|着地した|水をすくえなかった)|死んだ場所/.test(b.log.slice(from)))
      ok(`${high} ブロック落ちても、水バケツで傷つかない`, back && /水を置いた/.test(b.log.slice(from)) && !/💔|💀/.test(b.log.slice(from)), lines(b, from, /🪣|💔|💀|clutch/))
      ok('置いた水をすくい直した', /水をすくって戻した/.test(b.log.slice(from)))
      await sleep(1500)
    }
    // 水バケツがなければ、ふつうに落ちて死ぬ(試験のしかたが正しいことの確かめ)
    cmd('clear FallBot')
    await sleep(1000)
    cmd('tp FallBot ~ ~40 ~')
    ok('水バケツがなければ、40 ブロックで死ぬ', await wait(20, () => /FallBot は高い所から落ちた/.test(serverLog)))
  }

  // ---- 頼まれる係(初めの動き方 = 止まったまま) ----
  const getting = async () => {
    const b = await join('GetBot', 'Boss', { BEHAVIOR: 'stay' })
    await sleep(4000)
    const ask = async (msg, re, sec) => {
      const from = chats.length
      const at = b.log.length
      say(msg)
      await wait(sec, () => re.test(chats.slice(from).join('\n')) || b.log.slice(at).includes('📋 やめた'))
      const good = re.test(chats.slice(from).join('\n'))
      ok(msg, good, good ? '' : chats.slice(from).join(' / ') + ' | ' + lines(b, at, /🧭|🔨|⚠️|🎯|⏱️/))
    }
    await ask('!get ないもの', /という物が分かりません/, 10)
    await ask('!get elytra', /elytra の取り方が分かりません/, 10)
    await give('GetBot', 'birch_log', 3)
    await give('GetBot', 'cobblestone', 3)
    await ask('!get 石のツルハシ', /stone_pickaxe を手に入れました/, 90)
    await give('GetBot', 'iron_ingot', 3)
    await ask('!get バケツ', /bucket を手に入れました/, 60)
    cmd('clear GetBot')
    await sleep(1000)
    await ask('!get ladder 3', /ladder を手に入れました/, 300) // 何もない所から: 木を切る所から
    await ask('!get 石の剣', /stone_sword を手に入れました/, 300) // 石を掘る所から
  }
  // ---- 自分で決める係: 鉄の道具がそろっていれば、頼まなくても次の目標を決めて、そろえる ----
  const deciding = async () => {
    const b = await join('AutoBot', 'Boss', { BEHAVIOR: 'auto' })
    await sleep(3000)
    for (const [item, n] of [['iron_pickaxe', 1], ['iron_sword', 1], ['iron_axe', 1], ['iron_shovel', 1], ['iron_helmet', 1], ['iron_chestplate', 1], ['iron_leggings', 1], ['iron_boots', 1], ['bed', 1], ['cooked_beef', 32], ['torch', 32], ['arrow', 32], ['iron_ingot', 4], ['flint', 1], ['string', 3], ['stick', 6], ['crafting_table', 1], ['cobblestone', 64]]) await give('AutoBot', item, n)
    for (const item of ['bow', 'flint_and_steel', 'water_bucket']) ok('自分で決めて ' + item + ' をそろえた', await wait(300, () => b.log.includes('🎯 そろった: ' + item)), lines(b, 0, /🧭|🎯|⏱️|⚠️/))
  }

  cmd('mobs off')
  cmd('mobs clear')
  await ({ fall: falling, get: getting, auto: deciding })[PART]()
  finish(results.some(r => r.startsWith('❌')) ? 1 : 0)
})().catch(e => { ok('例外なし', false, e.stack); finish(1) })
setTimeout(() => { ok('時間内に終わる', false); finish(1) }, 900000)