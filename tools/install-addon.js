#!/usr/bin/env node
// BDS Bot アドオンを BDS に入れる: node tools/install-addon.js <BDS のフォルダ> [ワールド名]
//  1. addon/BDS-Bot を <BDS>/behavior_packs/BDS-Bot にコピーする
//  2. ワールドの world_behavior_packs.json にアドオンを足す(ほかのパックはそのまま)
//  3. ワールドの level.dat で「ベータ API」(gametest)の実験を ON にする(元の level.dat は level.dat.bak-日時 に残す)
// BDS を止めてから使う(動いている間に level.dat を書くと、止めたときに上書きされる)
const fs = require('fs')
const path = require('path')
const nbt = require('prismarine-nbt')

async function main() {
  const [bds, worldArg] = process.argv.slice(2)
  if (!bds) { console.log('使い方: node tools/install-addon.js <BDS のフォルダ> [ワールド名]'); process.exit(1) }
  const props = path.join(bds, 'server.properties')
  if (!fs.existsSync(props)) throw new Error(`${props} がありません(BDS のフォルダを指定してください)`)
  const level = worldArg || (/^level-name=(.*)$/m.exec(fs.readFileSync(props, 'utf8')) || [])[1]?.trim() || 'Bedrock level'
  const world = path.join(bds, 'worlds', level)
  const levelDat = path.join(world, 'level.dat')
  if (!fs.existsSync(levelDat)) throw new Error(`${levelDat} がありません(一度 BDS を起動してワールドを作ってください)`)

  // 1. パックをコピー
  const src = path.join(__dirname, '..', 'addon', 'BDS-Bot')
  const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'))
  const dest = path.join(bds, 'behavior_packs', 'BDS-Bot')
  // (いったん別の名前にコピーしてから入れかえる。コピーに失敗しても、前のパックは残る)
  const tmp = dest + '.new'
  const old = dest + '.old'
  // (前回、入れかえの途中で止まっていたら、先に前のパックを戻す)
  if (!fs.existsSync(dest) && fs.existsSync(old)) fs.renameSync(old, dest)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.cpSync(src, tmp, { recursive: true })
  if (!fs.existsSync(path.join(tmp, 'manifest.json')) || !fs.existsSync(path.join(tmp, 'scripts', 'main.js'))) throw new Error('パックのコピーが足りません')
  fs.rmSync(old, { recursive: true, force: true })
  if (fs.existsSync(dest)) fs.renameSync(dest, old)
  try { fs.renameSync(tmp, dest) } catch (e) { if (fs.existsSync(old)) fs.renameSync(old, dest); throw e }
  fs.rmSync(old, { recursive: true, force: true })
  console.log(`✅ パックを入れました: ${dest}`)

  // 2. ワールドで使うパックに足す
  const listFile = path.join(world, 'world_behavior_packs.json')
  let list = []
  if (fs.existsSync(listFile)) list = JSON.parse(fs.readFileSync(listFile, 'utf8'))
  list = list.filter(p => p.pack_id !== manifest.header.uuid)
  list.push({ pack_id: manifest.header.uuid, version: manifest.header.version })
  fs.writeFileSync(listFile + '.new', JSON.stringify(list, null, 2) + '\n')
  fs.renameSync(listFile + '.new', listFile)
  console.log(`✅ ワールド「${level}」で使うようにしました`)

  // 3. ベータ API を ON(level.dat は 8 バイトの頭 + リトルエンディアンの NBT)
  const buf = fs.readFileSync(levelDat)
  const { parsed } = await nbt.parse(buf.subarray(8), 'little')
  const exp = parsed.value.experiments?.value || {}
  if (exp.gametest?.value === 1) {
    console.log('✅ ベータ API はもう ON でした')
  } else {
    const backup = `${levelDat}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
    fs.copyFileSync(levelDat, backup)
    exp.gametest = { type: 'byte', value: 1 }
    exp.experiments_ever_used = { type: 'byte', value: 1 }
    exp.saved_with_toggled_experiments = { type: 'byte', value: 1 }
    parsed.value.experiments = { type: 'compound', value: exp }
    const body = nbt.writeUncompressed(parsed, 'little')
    const head = Buffer.alloc(8)
    head.writeInt32LE(buf.readInt32LE(0), 0)
    head.writeInt32LE(body.length, 4)
    // (別のファイルに書いて、読み直して確かめてから置きかえる。書いている途中で止まっても level.dat が壊れない)
    const tmpDat = levelDat + '.new'
    fs.writeFileSync(tmpDat, Buffer.concat([head, body]))
    const check = await nbt.parse(fs.readFileSync(tmpDat).subarray(8), 'little')
    if (check.parsed.value.experiments?.value?.gametest?.value !== 1) throw new Error('level.dat を正しく書けませんでした(元のまま)')
    fs.renameSync(tmpDat, levelDat)
    console.log(`✅ ベータ API を ON にしました(元の level.dat: ${backup})`)
    console.log('   ⚠️ 実験を一度 ON にしたワールドは、実績(トロフィー)が取れなくなります')
  }

  // permissions.json(使ってよい Script API)に gametest が入っているか
  const perm = path.join(bds, 'config', 'default', 'permissions.json')
  if (fs.existsSync(perm)) {
    const p = JSON.parse(fs.readFileSync(perm, 'utf8'))
    if (Array.isArray(p.allowed_modules) && !p.allowed_modules.includes('@minecraft/server-gametest')) {
      p.allowed_modules.push('@minecraft/server-gametest')
      fs.writeFileSync(perm + '.new', JSON.stringify(p, null, 2) + '\n')
      fs.renameSync(perm + '.new', perm)
      console.log('✅ config/default/permissions.json に @minecraft/server-gametest を足しました')
    }
  }
  console.log('BDS を起動して、チャットで !bot help と打ってください(bot を出せるのは OP だけ。!bot members on で誰でも)')
}
main().catch(e => { console.error('❌', e.message); process.exit(1) })
