// 自作サーバー(mcserver/)を、つながずに調べる
//   node test/mcserver.js
//  - 作った地形を通信の形にして、bot の読み取り(src/core/world.js)で読み戻すと同じブロックになるか
//  - 保存の形で書いて読み戻すと同じか
//  - 持ち物の操作(クリエイティブから取る・移す・作業台で作る・おかしな操作を断って元に戻す)
//  - 管理画面から来る設定の検査、コマンドの OP の決まり
const fs = require('fs')
const os = require('os')
const path = require('path')

let bad = 0
const check = (label, ok, detail = '') => {
  if (!ok) bad++
  console.log(ok ? '✅' : '❌', label, ok ? '' : detail)
}

const { Registry } = require('../mcserver/src/registry')
const { Generator } = require('../mcserver/src/generator')
const { Chunk } = require('../mcserver/src/chunk')
const { Inventory } = require('../mcserver/src/inventory')
const r = new Registry()

// ---- ブロックの番号(BDS と同じハッシュ) ----
check('石の番号が BDS と同じ', r.block('stone') === -2144268767, r.block('stone'))
check('丸太の軸を変えられる', r.blockStates(r.withStates(r.block('oak_log'), { pillar_axis: 'x' })).pillar_axis === 'x')

// ---- 地形 -> 通信の形 -> bot の読み取り ----
{
  const { World } = require('../src/core/world')
  const botWorld = new World(require('minecraft-data')('bedrock_1.26.60'))
  for (const type of ['normal', 'flat']) {
    const gen = new Generator(r, 12345, type)
    const c = gen.generate(3, -2)
    c.set(5, 100, 5, r.block('glass')) // (段の途中に置いた物も混ぜる)
    const { count, payload } = c.encode()
    botWorld.loadChunk({ x: 3, z: -2, sub_chunk_count: count, payload })
    let same = 0
    const diff = []
    for (let i = 0; i < 400; i++) {
      const x = (i * 7) % 16, z = (i * 11) % 16, y = -64 + ((i * 37) % 200)
      const want = r.blockName(c.get(x, y, z))
      const got = botWorld.getBlock(3 * 16 + x, y, -2 * 16 + z)?.name
      if (want === got || (want === 'air' && !got)) same++
      else if (diff.length < 5) diff.push([x, y, z, want, got])
    }
    check(type + ': 送った地形を bot が同じに読める(400 か所)', same === 400, JSON.stringify(diff))
    check(type + ': 途中に置いたガラスも読める', botWorld.getBlock(3 * 16 + 5, 100, -2 * 16 + 5)?.name === 'glass')
    const back = Chunk.deserialize(3, -2, r.AIR, c.serialize())
    check(type + ': 保存して読み戻すと同じ', back.encode().payload.equals(c.encode().payload))
  }
  const a = new Generator(r, 1).generate(0, 0).encode().payload
  const b = new Generator(r, 1).generate(0, 0).encode().payload
  const c2 = new Generator(r, 2).generate(0, 0).encode().payload
  check('同じシードなら同じ地形', a.equals(b))
  check('違うシードなら違う地形', !a.equals(c2))
}

// ---- 持ち物 ----
{
  const slot = (container_id, s, stack_id = 0) => ({ slot_type: { container_id }, slot: s, stack_id })
  const inv = new Inventory(r)
  const creativeId = [...r.creative.entries()].find(([, w]) => r.itemName(w.network_id) === 'stone')[0]
  let res = inv.handle({ request_id: 1, actions: [
    { type_id: 'craft_creative', item_id: creativeId, times_crafted: 1 },
    { type_id: 'take', count: 64, source: slot('creative_output', 50), destination: slot('hotbar', 0) }
  ] }, { creative: true })
  check('クリエイティブから石を 64 個取れる', res.response.status === 'ok' && inv.inv[0]?.name === 'stone' && inv.inv[0].count === 64, JSON.stringify(res))
  res = inv.handle({ request_id: 2, actions: [{ type_id: 'craft_creative', item_id: creativeId, times_crafted: 1 }, { type_id: 'take', count: 1, source: slot('creative_output', 50), destination: slot('hotbar', 1) }] }, { creative: false })
  check('サバイバルではクリエイティブから取れない', res.response.status === 'error' && !inv.inv[1])
  res = inv.handle({ request_id: 3, actions: [{ type_id: 'take', count: 32, source: slot('hotbar', 0), destination: slot('inventory', 20) }] })
  check('半分を別の枠に移せる', res.response.status === 'ok' && inv.inv[0].count === 32 && inv.inv[20].count === 32)
  check('返事に変わった枠が入っている', res.response.containers.length === 2 && res.response.containers.every(c => c.slots[0].count === 32))
  res = inv.handle({ request_id: 4, actions: [
    { type_id: 'take', count: 10, source: slot('hotbar', 0), destination: slot('inventory', 21) },
    { type_id: 'take', count: 999, source: slot('hotbar', 0), destination: slot('inventory', 22) }
  ] })
  check('おかしな操作は断って元に戻す', res.response.status === 'error' && inv.inv[0].count === 32 && !inv.inv[21])
  const planks = [...r.recipes.values()].find(x => r.itemName(x.output?.[0]?.network_id) === 'oak_planks' && x.input?.some(i => i.name === 'minecraft:oak_log'))
  inv.ui.set(28, { ...r.item('oak_log', 1), stack_id: 999 })
  res = inv.handle({ request_id: 5, actions: [
    { type_id: 'craft_recipe', recipe_network_id: planks.network_id, times_crafted: 1 },
    { type_id: 'consume', count: 1, source: slot('crafting_input', 28) },
    { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 5) }
  ] })
  check('丸太から板材を作れる', res.response.status === 'ok' && inv.inv[5]?.name === 'oak_planks' && inv.inv[5].count === 4 && !inv.ui.get(28), JSON.stringify(res))
  res = inv.handle({ request_id: 6, actions: [{ type_id: 'craft_recipe', recipe_network_id: planks.network_id, times_crafted: 1 }, { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 6) }] })
  check('材料がないと作れない', res.response.status === 'error' && !inv.inv[6])
  const changed = []
  const left = inv.add({ ...r.item('stone', 40), stack_id: 1000 }, changed)
  check('拾った物を重ねて入れる', left === 0 && inv.inv[0].count === 64 && changed.includes(0), JSON.stringify(inv.inv.slice(0, 3)))
  // 材料を減らさずに結果だけ取る(consume を送らない)のは断る
  inv.ui.set(28, { ...r.item('oak_log', 1), stack_id: 1001 })
  res = inv.handle({ request_id: 7, actions: [
    { type_id: 'craft_recipe', recipe_network_id: planks.network_id, times_crafted: 1 },
    { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 7) }
  ] })
  check('材料を減らさずに作った物だけ取るのは断る', res.response.status === 'error' && !inv.inv[7] && inv.ui.get(28)?.count === 1, JSON.stringify(res.response))
  inv.ui.delete(28)
  // 材料を作業台の枠から持ち物に戻しただけでは「使った」にならない
  inv.ui.set(28, { ...r.item('oak_log', 1), stack_id: 1002 })
  res = inv.handle({ request_id: 12, actions: [
    { type_id: 'craft_recipe', recipe_network_id: planks.network_id, times_crafted: 1 },
    { type_id: 'take', count: 1, source: slot('crafting_input', 28), destination: slot('inventory', 33) },
    { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 7) }
  ] })
  check('材料を戻すだけで作った物を取るのは断る', res.response.status === 'error' && !inv.inv[7] && !inv.inv[33] && inv.ui.get(28)?.count === 1)
  inv.ui.delete(28)
  // 作業台を開いていなければ、3×3 のレシピは作れない
  const pick = [...r.recipes.values()].find(x => r.itemName(x.output?.[0]?.network_id) === 'wooden_pickaxe' && x.width === 3)
  for (let s = 32; s <= 40; s++) inv.ui.set(s, { ...r.item('oak_planks', 1), stack_id: 2000 + s })
  res = inv.handle({ request_id: 13, actions: [{ type_id: 'craft_recipe', recipe_network_id: pick.network_id, times_crafted: 1 }] })
  check('作業台を開かずに 3×3 は作れない', res.response.status === 'error')
  for (let s = 32; s <= 40; s++) inv.ui.delete(s)
  // カーソルなど、ほかの名前で材料の枠の番号を指させない
  res = inv.handle({ request_id: 16, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 0), destination: slot('cursor', 28) }] })
  check('カーソルの名前で材料の枠を指せない', res.response.status === 'error' && !inv.ui.get(28))
  // 形のあるレシピ: 棒は板材を縦に2つ。横に並べても作れない
  const stick = [...r.recipes.values()].find(x => r.itemName(x.output?.[0]?.network_id) === 'stick' && x.type === 'shaped_recipes' && x.height === 2 && x.input?.[0]?.tag === 'minecraft:planks')
  const bambooStick = [...r.recipes.values()].find(x => r.itemName(x.output?.[0]?.network_id) === 'stick' && /bamboo/.test(x.input?.[0]?.name || ''))
  check('「minecraft:bamboo:0」のような材料の名前も読める', inv.matches(bambooStick.input[0], { ...r.item('bamboo', 1) }))
  inv.ui.set(28, { ...r.item('oak_planks', 1), stack_id: 3001 })
  inv.ui.set(29, { ...r.item('oak_planks', 1), stack_id: 3002 })
  res = inv.handle({ request_id: 17, actions: [{ type_id: 'craft_recipe', recipe_network_id: stick.network_id, times_crafted: 1 }, { type_id: 'consume', count: 1, source: slot('crafting_input', 28) }, { type_id: 'consume', count: 1, source: slot('crafting_input', 29) }, { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 7) }] })
  check('形の違う並べ方では作れない(棒を横に並べる)', res.response.status === 'error' && !inv.inv[7])
  inv.ui.delete(29)
  inv.ui.set(30, { ...r.item('oak_planks', 1), stack_id: 3003 })
  res = inv.handle({ request_id: 18, actions: [{ type_id: 'craft_recipe', recipe_network_id: stick.network_id, times_crafted: 1 }, { type_id: 'consume', count: 1, source: slot('crafting_input', 28) }, { type_id: 'consume', count: 1, source: slot('crafting_input', 30) }, { type_id: 'take', count: 4, source: slot('creative_output', 50), destination: slot('hotbar', 7) }] })
  check('縦に並べれば棒を作れる', res.response.status === 'ok' && inv.inv[7]?.name === 'stick' && inv.inv[7].count === 4, JSON.stringify(res.response))
  inv.inv[7] = null
  res = inv.handle({ request_id: 19, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 0), destination: slot('creative_output', 50) }] })
  check('できた物の枠には置けない(置いた物が消えない)', res.response.status === 'error' && inv.inv[0].count === 64)
  // 作業台の上の物も保存して、読み込むと持ち物に戻る
  inv.ui.set(29, { ...r.item('apple', 3), stack_id: 4000 })
  const saved3 = JSON.parse(JSON.stringify(inv.toJSON()))
  inv.ui.delete(29)
  const inv3 = new Inventory(r)
  inv3.load(saved3)
  check('作業台の上の物も保存されて、読み込むと持ち物に戻る', inv3.inv.some(x => x?.name === 'apple' && x.count === 3))
  // おかしな枠の番号・数
  res = inv.handle({ request_id: 14, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', -1), destination: slot('inventory', 34) }] })
  check('負の枠の番号は断る', res.response.status === 'error' && inv.inv[-1] === undefined)
  res = inv.handle({ request_id: 15, actions: [{ type_id: 'take', count: 0.5, source: slot('hotbar', 0), destination: slot('inventory', 34) }] })
  check('小数の数は断る', res.response.status === 'error' && Number.isInteger(inv.inv[0].count))
  // 捨てたあとに失敗したら、捨てた物も出さない
  const dropped = []
  res = inv.handle({ request_id: 8, actions: [
    { type_id: 'drop', count: 1, source: slot('hotbar', 0), randomly: false },
    { type_id: 'take', count: 999, source: slot('hotbar', 0), destination: slot('inventory', 30) }
  ] }, { drop: d => dropped.push(d) })
  check('失敗した操作の中で捨てた物は外に出さない', res.response.status === 'error' && dropped.length === 0 && inv.inv[0].count === 64)
  // 防具の枠には防具だけ
  res = inv.handle({ request_id: 9, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 0), destination: slot('armor', 0) }] })
  check('防具の枠に石は入らない', res.response.status === 'error' && !inv.armor[0])
  // 古い束の番号の操作は断る
  res = inv.handle({ request_id: 10, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 0, inv.inv[0].stack_id + 12345), destination: slot('inventory', 31) }] })
  check('枠の中身が変わった後の古い操作は断る', res.response.status === 'error' && !inv.inv[31])
  res = inv.handle({ request_id: 11, actions: [{ type_id: 'take', count: 1, source: slot('hotbar', 0, inv.inv[0].stack_id), destination: slot('inventory', 31) }] })
  check('今の束の番号なら通る', res.response.status === 'ok' && inv.inv[31]?.count === 1)
  inv.inv[31] = null
  inv.inv[0].count = 64
  const inv2 = new Inventory(r)
  inv2.load(JSON.parse(JSON.stringify(inv.toJSON())))
  check('持ち物を保存して読み戻せる', inv2.inv[5]?.name === 'oak_planks' && inv2.inv[5].count === 4 && inv2.inv[20].count === inv.inv[20].count && inv2.inv[0].count === 64)
}

// ---- 管理画面の設定の検査 ----
{
  process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcserver-test-'))
  delete require.cache[require.resolve('../src/paths')]
  const { cleanConfig } = require('../src/web/mcserver-api')
  const c = cleanConfig({ name: 'a\x07b', world: 'ok_world', port: 80, maxPlayers: 9999, gamemode: 'god', ops: 'A, B,,C', lan: false, raknet: false, java: false, seed: 'x', evil: 1 })
  check('名前の制御文字を消す', c.name === 'ab', c.name)
  check('ポート・人数を範囲に入れる', c.port === 1024 && c.maxPlayers === 100)
  check('知らないゲームモードは使わない', c.gamemode === 'survival')
  check('OP の一覧を分ける', JSON.stringify(c.ops) === '["A","B","C"]')
  check('入口を両方切ったら RakNet を残す', c.raknet === true)
  check('知らない項目は捨てる', !('evil' in c))
  for (const w of ['..', '.', '.hidden', 'a/b']) check('ワールドの名前「' + w + '」は断る', cleanConfig({ world: w }).errors.length === 1)
  check('"true" という文字では「はい」にしない(今の値のまま)', cleanConfig({ offlineOps: 'true', onlineMode: 'false' }).offlineOps === false)
  check('空の欄・null の数は今の値のまま(1024 などにしない)', cleanConfig({ port: '', maxPlayers: null, viewDistance: true }).port === 19132 && cleanConfig({ maxPlayers: null }).maxPlayers === 10)
  check('数だけの文字は数として読む', cleanConfig({ port: '19133' }).port === 19133)
  const { validWorldName } = require('../mcserver/src/server')
  const { checkConfig } = require('../mcserver/src/config')
  check('使えないポートの設定を見つける', checkConfig({ port: 65536 }) && checkConfig({ port: 19132.5 }) && !checkConfig({ port: 19132 }))
  check('壊れた形の設定を見つける', checkConfig(null) && checkConfig([]) && checkConfig({ ops: 'Alice' }) && checkConfig({ whitelist: [false] }) && checkConfig({ onlineMode: 'yes' }) && !checkConfig({ ops: ['A'], port: 19132 }))
  check('文字でない物がまざった許可リストは使わない', cleanConfig({ whitelist: [false, {}] }).whitelist.length === 0 && JSON.stringify(cleanConfig({ whitelist: ['A', false] }).whitelist) === '[]')
  check('サーバーもワールドの名前を確かめる', !validWorldName('..') && !validWorldName('../x') && validWorldName('my_world-2'))
  const { World } = require('../mcserver/src/world')
  const files = new Set(['a b', 'a!b', 'a_b', '../x'].map(n => World.prototype.playerFile.call({ dir: '/w' }, 'offline-' + n)))
  check('記号だけ違う名前の保存はぶつからない', files.size === 4)
  check('保存のファイルはフォルダの外を指さない', [...files].every(f => path.dirname(f) === '/w/players'))
}

// ---- コマンドの OP の決まり ----
{
  const { runCommand } = require('../mcserver/src/commands')
  const told = []
  const { Game } = require('../mcserver/src/server')
  const game = { isOp: n => n === 'Boss', log() {}, world: { seed: 5 }, players: new Map(), config: { maxPlayers: 10, offlineOps: false }, playerByName: () => null }
  game.opOf = Game.prototype.opOf.bind(game)
  const p = name => ({ name, game, r, tell: t => told.push([name, t]), setGamemode(m) { this.mode = m } })
  const user = p('User')
  runCommand(user, 'gamemode creative')
  check('OP でない人は /gamemode を使えない', user.mode === undefined && /OP だけ/.test(told.at(-1)[1]))
  const fake = p('Boss') // アカウントなしで Boss を名乗った人
  runCommand(fake, 'gamemode creative')
  check('アカウントなしで OP の名前を名乗っても OP にならない', fake.mode === undefined)
  const boss = { ...p('Boss'), authed: true }
  runCommand(boss, 'gamemode creative')
  check('Xbox で入った OP は /gamemode を使える', boss.mode === 'creative')
  game.config.offlineOps = true
  const fake2 = p('Boss')
  runCommand(fake2, 'gamemode creative')
  check('offlineOps なら、アカウントなしでも OP になれる', fake2.mode === 'creative')
  runCommand(user, 'seed')
  check('だれでも /seed を使える', /5/.test(told.at(-1)[1]))
  const { tokens } = require('../mcserver/src/commands')
  check('"..." で空白を含む名前を1つにできる', JSON.stringify(tokens('gamemode creative "Some Name 123"')) === '["gamemode","creative","Some Name 123"]')
  const before = told.length
  runCommand({ ...boss, game: { ...game, playerByName: () => ({ name: 'First', kick() { throw new Error('先頭の人を追い出した') } }) } }, 'kick')
  check('名前のない /kick は先頭の人を追い出さない', told.length > before && /いません/.test(told.at(-1)[1]), JSON.stringify(told.slice(before)))
}

// ---- Java 版との対応表・プラグイン ----
;(async () => {
  const { JavaMappings } = require('../mcserver/src/java/mappings')
  const m = await JavaMappings.load(r)
  check('Java の全部のブロックが統合版の番号に直せる', m.missingBlocks === 0, m.missingBlocks)
  let back = 0
  const names = ['stone', 'grass_block', 'oak_log', 'water', 'oak_stairs', 'chest', 'torch', 'glass', 'diamond_ore', 'oak_leaves']
  for (const n of names) if (r.blockName(m.bedrockBlock(m.javaBlock(r.block(n)))) === n) back++
  check('統合版 -> Java -> 統合版で同じブロックに戻る', back === names.length, back)
  const it = m.javaSlot({ name: 'diamond_sword', count: 1 })
  check('アイテムを Java の形にして戻せる', m.bedrockItemName(it) === 'diamond_sword')
  const { encodeJavaChunk } = require('../mcserver/src/java/chunk-java')
  const gen = new Generator(r, 7)
  const ch = gen.generate(1, 1)
  const enc = encodeJavaChunk(ch, m)
  const CC = require('prismarine-chunk')('26.1')
  const col = new CC({ minY: -64, worldHeight: 384 })
  col.load(enc.chunkData)
  const { Vec3 } = require('vec3')
  let same = 0
  for (let i = 0; i < 100; i++) {
    const x = (i * 7) % 16, z = (i * 3) % 16, y = -64 + ((i * 53) % 200)
    if (m.javaBlockName[col.getBlockStateId(new Vec3(x, y, z))] === m.javaBlockName[m.javaBlock(ch.get(x, y, z))]) same++
  }
  check('Java 版に送る地形を読み戻すと同じ(100 か所)', same === 100, same)
  ch.set(0, 100, 0, r.block('glass'))
  check('ブロックが変わったら Java の形を作り直す', encodeJavaChunk(ch, m) !== enc)

  // プラグイン
  const { PluginManager } = require('../mcserver/src/plugins')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'))
  fs.writeFileSync(path.join(dir, 'a.js'), "module.exports = api => { api.on('chat', (p, msg, ev) => { if (msg === 'NG') ev.cancel() }); api.command('abc', {}, p => p.tell('ABC')) }")
  fs.writeFileSync(path.join(dir, 'b.js'), "module.exports = api => { throw new Error('壊れている') }")
  fs.writeFileSync(path.join(dir, '_off.js'), "throw new Error('読まないはず')")
  fs.writeFileSync(path.join(dir, 'c.js'), "module.exports = api => { throw null }")
  fs.writeFileSync(path.join(dir, 'd.js'), "module.exports = api => { api.on('chat', async () => { throw null }) }")
  try { fs.symlinkSync(path.join(dir, 'nothing.js'), path.join(dir, 'dead.js')) } catch (_) {}
  const logs = []
  const fakeGame = { log: l => logs.push(l), players: new Map(), opOf: () => false, isOp: () => false, playerByName: () => null, registry: r, world: { seed: 1 }, config: { maxPlayers: 10 } }
  const pm = new PluginManager(fakeGame, dir)
  fakeGame.plugins = pm
  pm.load()
  check('プラグインを読む(壊れたもの・throw null は印を付けて飛ばす・_ で始まるもの・切れたリンクは読まない)', pm.plugins.length === 4 && pm.plugins.find(p => p.name === 'b').error && pm.plugins.find(p => p.name === 'c').error && !pm.plugins.find(p => p.name === '_off'), JSON.stringify(pm.list()))
  const fake = { isPlayerObject: true, name: 'X', pos: { x: 0, y: 0, z: 0 } }
  check('プラグインがチャットを止められる(async のエラーでも落ちない)', pm.fire('chat', fake, 'NG') === false && pm.fire('chat', fake, 'OK') === true)
  await new Promise(r => setTimeout(r, 50))
  const { runCommand: run2, COMMANDS: CMDS } = require('../mcserver/src/commands')
  const told = []
  run2({ name: 'X', game: fakeGame, tell: t => told.push(t) }, 'abc')
  check('プラグインのコマンドが使える', told.includes('ABC'), JSON.stringify(told))
  pm.reload()
  check('読み直してもコマンドが1つ(重ならない)', CMDS.abc && pm.plugins.length === 4)
  for (const p of pm.plugins) pm.unload(p)
  check('止めたらコマンドが消える', !CMDS.abc)

  console.log(bad ? '\n❌ ' + bad + ' 件おかしい' : '\n✅ 自作サーバー: 全部OK')
  process.exit(bad ? 1 : 0)
})()
