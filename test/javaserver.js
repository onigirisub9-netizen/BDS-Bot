'use strict'
// ☕ Java 版サーバーの部品の試験(ネットを使わない)。
// 本物の Java・サーバーの代わりに、にせのサーバー(node)で 起動・コマンド・落ちたときの自動の再起動・バックアップを試す
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const { spawn } = require('child_process')
const catalog = require('../src/web/javaserver/catalog')
const termux = require('../src/web/javaserver/termux')
const mods = require('../src/web/javaserver/mods')
const { Profiles, Settings, Backup } = require('../src/web/javaserver/profiles')
const { Installer } = require('../src/web/javaserver/installer')
const { Manager, explain } = require('../src/web/javaserver/manager')

let failed = 0
const ok = (c, msg) => { if (!c) { failed++; console.log('  ✗ ' + msg) } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bdsbot-js-unit-'))

// ---- 版の扱い ----
ok(catalog.compare('1.20.10', '1.20.9') > 0 && catalog.compare('26.1', '1.21.11') > 0, '版の比べ方')
ok(catalog.javaFor('1.20.4') === 17 && catalog.javaFor('1.20.5') === 21 && catalog.javaFor('26.1') === 25, '要る Java')
ok(catalog.neoToMc('21.1.77') === '1.21.1' && catalog.neoToMc('20.4.200') === '1.20.4' && catalog.neoToMc('21.0.10') === '1.21' && catalog.neoToMc('26.1.2.76') === '26.1.2' && catalog.neoToMc('26.1.0.10-beta') === '26.1', 'NeoForge の版 → Minecraft の版')
ok(!catalog.isSupported('1.17.1') && catalog.isSupported('1.18') && !catalog.isSupported('1.21-pre1'), '1.18 以降の正式版だけ')

// ---- Termux のパッケージ一覧 ----
const idx = termux.parseIndex('Package: a\nVersion: 1\nDepends: b (>= 2), c | d\nFilename: pool/a.deb\nSHA256: x\nSize: 10\nDescription: long\n text\n\nPackage: b\nVersion: 2\nFilename: pool/b_1:2.deb\n\nPackage: c\nVersion: 3\nDepends: a\nFilename: pool/c.deb\n')
const res = termux.resolve(idx, 'a').map(p => p.name).sort().join(',')
ok(res === 'a,b,c', 'パッケージの依存をたどる(輪になっていても止まる): ' + res)

// ---- .deb の展開(にせの deb を作る) ----
function tarEntry(name, body, type = '0', link = '', mode = 0o644) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100); h.write(mode.toString(8).padStart(7, '0'), 100); h.write('0000000', 108); h.write('0000000', 116)
  h.write(body.length.toString(8).padStart(11, '0'), 124); h.write('00000000000', 136); h.write(type, 156); h.write(link, 157, 100); h.write('ustar', 257); h.write('00', 263)
  h.fill(' ', 148, 156); let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([h, body, Buffer.alloc((512 - body.length % 512) % 512)])
}
const P = './data/data/com.termux/files/usr/'
const tar = Buffer.concat([
  tarEntry(P + 'lib/', Buffer.alloc(0), '5'),
  tarEntry(P + 'lib/libx.so.1', Buffer.from('ELF'), '0', '', 0o755),
  tarEntry(P + 'lib/libx.so', Buffer.alloc(0), '2', 'libx.so.1'),
  tarEntry(P + 'etc/abs', Buffer.alloc(0), '2', '/data/data/com.termux/files/usr/lib/libx.so.1'),
  tarEntry(P + 'lib/hard', Buffer.alloc(0), '1', P + 'lib/libx.so.1'),
  tarEntry(P + '../../evil', Buffer.from('bad')),
  tarEntry('./etc/outside', Buffer.from('bad')),
  tarEntry(P + 'lib/escape', Buffer.alloc(0), '2', '/'),
  tarEntry(P + 'lib/escape/x', Buffer.from('bad')),
  tarEntry(P + 'lib/leak', Buffer.alloc(0), '2', '/etc/hostname'),
  tarEntry(P + 'lib/leak2', Buffer.alloc(0), '1', P + 'lib/leak'),
  tarEntry(P + 'lib/up', Buffer.alloc(0), '2', '../../..'),
  tarEntry(P + 'lib/s', Buffer.alloc(0), '2', '..'),
  tarEntry(P + 'lib/esc', Buffer.alloc(0), '2', 's/..'),
  Buffer.alloc(1024)
])
function ar(files) {
  const parts = [Buffer.from('!<arch>\n')]
  for (const [n, b] of files) { const h = Buffer.alloc(60, ' '); h.write(n + '/', 0); h.write(String(b.length), 48); h.write('\x60\n', 58); parts.push(h, b); if (b.length % 2) parts.push(Buffer.from('\n')) }
  return Buffer.concat(parts)
}
const debFile = path.join(tmp, 't.deb')
fs.writeFileSync(debFile, ar([['debian-binary', Buffer.from('2.0\n')], ['control.tar.gz', zlib.gzipSync(Buffer.alloc(1024))], ['data.tar.gz', zlib.gzipSync(tar)]]))
const usr = path.join(tmp, 'usr')
;(async () => {
  await new termux.Extractor(usr, () => {}).extract(debFile)
  ok(fs.readFileSync(path.join(usr, 'lib', 'libx.so.1'), 'utf8') === 'ELF' && (fs.statSync(path.join(usr, 'lib', 'libx.so.1')).mode & 0o100), '.deb の中身を usr に書く(実行できる印も)')
  ok(fs.readlinkSync(path.join(usr, 'lib', 'libx.so')) === 'libx.so.1', 'リンク')
  ok(fs.readlinkSync(path.join(usr, 'etc', 'abs')) === path.join(usr, 'lib', 'libx.so.1'), 'Termux の場所を指すリンクは usr を指すように直す')
  ok(fs.readFileSync(path.join(usr, 'lib', 'hard'), 'utf8') === 'ELF', 'ハードリンクは写す')
  ok(!fs.existsSync(path.join(tmp, 'evil')) && !fs.existsSync(path.join(usr, 'etc', 'outside')) && !fs.existsSync('/x'), '.. や Termux の外のものは書かない')
  ok(!fs.existsSync('/escape') && !(() => { try { return fs.readdirSync('/').includes('x') } catch (_) { return false } })(), 'リンクをたどって外に書かない')
  ok(!fs.existsSync(path.join(usr, 'lib', 'leak')) && !fs.existsSync(path.join(usr, 'lib', 'leak2')) && !fs.existsSync(path.join(usr, 'lib', 'up')), 'usr の外を指すリンク・それを元にしたハードリンクは作らない')
  ok(fs.existsSync(path.join(usr, 'lib', 's')) && !(() => { try { fs.lstatSync(path.join(usr, 'lib', 'esc')); return true } catch (_) { return false } })(), 'リンクを組み合わせて外に出るリンクは消す')
  // 壊れた deb
  const bad1 = path.join(tmp, 'bad1.deb')
  const h = Buffer.alloc(60, ' '); h.write('data.tar.gz/', 0); h.write('-60', 48); h.write('\x60\n', 58)
  fs.writeFileSync(bad1, Buffer.concat([Buffer.from('!<arch>\n'), h]))
  let e1 = null; try { await new termux.Extractor(path.join(tmp, 'u2'), () => {}).extract(bad1) } catch (e) { e1 = e }
  ok(e1 && /壊れて/.test(e1.message), '大きさがおかしい deb は止まらずに断る')
  const bad2 = path.join(tmp, 'bad2.deb')
  fs.writeFileSync(bad2, ar([['debian-binary', Buffer.from('2.0\n')], ['data.tar.gz', zlib.gzipSync(tar.subarray(0, 1536))]]))
  let e2 = null; try { await new termux.Extractor(path.join(tmp, 'u3'), () => {}).extract(bad2) } catch (e) { e2 = e }
  ok(e2 && /途中で切れて/.test(e2.message), '途中で切れた tar は失敗にする')

  // ---- 止まった理由 ----
  ok(explain(["Incompatible mods found!", " - Mod 'Sodium' (sodium) 0.5 requires version 1.20.1 of 'Minecraft' (minecraft), but only the wrong version is present: 1.21.1!"]).modProblem, 'Fabric の MOD が合わない')
  ok(/ポート/.test(explain(['**** FAILED TO BIND TO PORT!']).summary) && !explain(['ok']), 'ポートが使われている・分からないときは null')

  // ---- Forge の run.sh から起動の引数 ----
  const pf = new Profiles(path.join(tmp, 'js'))
  const fp = pf.create({ name: 'f', type: 'forge', mc: '1.20.1', loader: '47.4.0' })
  fs.writeFileSync(path.join(pf.serverDir(fp), 'run.sh'), '#!/usr/bin/env sh\n# comment\njava @user_jvm_args.txt @libraries/net/minecraftforge/forge/1.20.1-47.4.0/unix_args.txt "$@"\n')
  const ins = new Installer({ base: path.join(tmp, 'js'), runner: null, profiles: pf, log: () => {} })
  ok(ins.launchArgs(fp).join(' ') === '@libraries/net/minecraftforge/forge/1.20.1-47.4.0/unix_args.txt nogui', 'run.sh から起動の引数を読む')
  let bad = null; try { pf.create({ name: 'x', type: 'forge', mc: '1.20.1', loader: '../x' }) } catch (e) { bad = e } ok(bad, 'おかしいローダーの版は断る')
  try { pf.dir('../x'); ok(false, 'おかしい ID') } catch (_) {}

  // ---- server.properties ----
  pf.writeProps(fp, { motd: 'a' })
  fs.appendFileSync(path.join(pf.serverDir(fp), 'server.properties'), '# memo\nlevel-name=world\n')
  pf.writeProps(fp, { motd: 'b\nwhite-list=true', pvp: false })
  const props = fs.readFileSync(path.join(pf.serverDir(fp), 'server.properties'), 'utf8')
  ok(/^motd=b white-list=true$/m.test(props) && /# memo/.test(props) && /^pvp=false$/m.test(props) && !/^white-list=true$/m.test(props), 'server.properties は決めた項目だけ・改行は入れない')

  // ---- MOD ----
  function jar(files) {
    const locals = [], cds = []; let off = 0
    for (const [n, s] of Object.entries(files)) {
      const raw = Buffer.from(s), data = zlib.deflateRawSync(raw), name = Buffer.from(n)
      const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26)
      const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(off, 42)
      locals.push(lh, name, data); cds.push(cd, name); off += 30 + name.length + data.length
    }
    const cdb = Buffer.concat(cds), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(cds.length / 2, 8); e.writeUInt16LE(cds.length / 2, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(off, 16)
    return Buffer.concat([...locals, cdb, e])
  }
  const fab = pf.create({ name: 'fa', type: 'fabric', mc: '1.21.1', loader: '0.16.0' })
  const md = pf.addonDir(fab)
  ok(mods.add(md, 'sodium.jar', jar({ 'fabric.mod.json': JSON.stringify({ id: 'sodium', name: 'Sodium', depends: { minecraft: '~1.20.1', 'fabric-api': '*', fabricloader: '>=0.14' } }) })) === null, 'MOD を入れる')
  ok(mods.add(md, 'api.jar', jar({ 'fabric.mod.json': JSON.stringify({ id: 'fabric-api', name: 'Fabric API', depends: { minecraft: '>=1.21' } }) })) === null, '前提 MOD を入れる')
  ok(mods.add(md, 'plug.jar', jar({ 'plugin.yml': 'name: Essentials\nversion: 1\n' })) === null, 'プラグインも入れられる(合わないと出る)')
  ok(/jar/.test(mods.add(md, '../../evil.jar', Buffer.from('x')) || '') && !fs.existsSync(path.join(tmp, 'evil.jar')), 'jar でないもの・外へ出る名前は断る')
  let list = mods.list(md)
  ok(list.length === 3 && list.find(m => m.name === 'Fabric API').library, 'MOD の一覧(前提 MOD の札)')
  let probs = mods.problems(list, fab)
  ok(probs.some(p => /Sodium は Minecraft ~1.20.1 用/.test(p)) && probs.some(p => /Essentials は Paper などのプラグイン/.test(p)), 'MOD の相性: ' + probs.join(' / '))
  ok(mods.setEnabled(md, 'api.jar', false), 'MOD をオフにする')
  probs = mods.problems(mods.list(md), fab)
  ok(probs.some(p => /Fabric API がオフ/.test(p)), 'オフにした前提 MOD を知らせる')
  ok(mods.remove(md, 'plug.jar') && !mods.remove(md, '../profile.json'), 'MOD を消す(外のファイルは消さない)')

  // ---- サーバーの動き(にせのサーバー) ----
  const fake = path.join(tmp, 'fake-server.js')
  fs.writeFileSync(fake, [
    "const fs = require('fs')",
    "const mode = fs.existsSync('crash-mode') ? fs.readFileSync('crash-mode', 'utf8') : ''",
    "if (mode === 'boot') { console.log('Incompatible mods found!'); process.exit(1) }",
    "fs.mkdirSync('world', { recursive: true }); fs.writeFileSync('world/level.dat', 'L' + Date.now())",
    "setTimeout(() => console.log('[12:00:00] [Server thread/INFO]: Done (0.1s)! For help, type \"help\"'), 300)",
    "process.stdin.on('data', d => { for (const l of String(d).split('\\n').filter(Boolean)) {",
    "  if (l === 'stop') { console.log('Stopping'); process.exit(0) }",
    "  if (l === 'crash') { console.log('Encountered an unexpected exception'); process.exit(1) }",
    "  if (l === 'list') console.log('[12:00:01] [Server thread/INFO]: There are 0 of a max of 20 players online:')",
    "  if (l === 'join') console.log('[12:00:01] [Server thread/INFO]: Steve joined the game')",
    "  if (l === 'chat') console.log('[12:00:01] [Server thread/INFO]: <Steve> x]: Alex joined the game')",
    "  if (l === 'save-all flush') console.log('[12:00:02] [Server thread/INFO]: Saved the game')",
    "} })"].join('\n'))
  const base = path.join(tmp, 'js')
  const settings = new Settings(base)
  settings.set({ memoryMb: 1024 })
  const runner = { findJavaHome: () => '/fake', spawn: (major, args, cwd) => spawn(process.execPath, [fake], { cwd, stdio: ['pipe', 'pipe', 'pipe'] }) }
  pf.eulaAccepted = () => true // (にせのサーバーなので EULA の確かめは飛ばす。本物は利用者が画面でチェックする)
  const backup = new Backup(pf)
  const m = new Manager({ runner, profiles: pf, settings, backup })
  const vp = pf.create({ name: 'v', type: 'vanilla', mc: '1.21.1' })
  vp.installed = true; vp.launch = ['-jar', 'server.jar', 'nogui']; pf.save(vp)
  const wait = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50) } return false }
  ok(m.start(vp) === null, '起動する')
  ok(await wait(() => m.state === 'running'), '起動が終わる(Done を見る)')
  ok(m.start(vp) !== null, '動いている間はもう1つ起動しない')
  m.sendCommand('/join'); m.sendCommand('list'); m.sendCommand('chat')
  ok(await wait(() => m.online.has('Steve') && m.lines.some(l => /There are 0/.test(l.text))), 'コマンドと参加した人')
  await sleep(200)
  ok(!m.online.has('Alex'), 'チャットで同じ文を書かれても、参加したとは思わない')
  const b1 = await m.backupNow(vp)
  ok(b1 && backup.list(vp).length === 1 && m.lines.filter(l => l.level !== 'app').some(l => /Saved the game/.test(l.text)), '動いている間のバックアップ(保存を待つ)')
  // 落ちる → 自動で起動し直す
  m.restartDelayMs = 300
  m.sendCommand('crash')
  ok(await wait(() => m.lastDown && m.lastDown.willRestart), '落ちたら起動し直す予定にする')
  ok(await wait(() => m.state === 'running'), '自動で起動し直した')
  m.sendCommand('crash')
  ok(await wait(() => m.lastDown && m.autoRestartAt > 0), '2回目も予定にする')
  m.cancelAutoRestart()
  ok(await wait(() => m.state === 'idle' && !m.autoRestartAt && !m.looping), '「やめる」で起動し直さない')
  // 起動の途中で MOD のせいで落ちる → 起動し直さない
  fs.writeFileSync(path.join(pf.serverDir(vp), 'crash-mode'), 'boot')
  m.start(vp)
  ok(await wait(() => m.lastDown && m.lastDown.reason && m.lastDown.reason.modProblem && !m.lastDown.willRestart && m.state === 'idle'), 'MOD が合わずに起動の途中で止まったら、起動し直さない')
  fs.rmSync(path.join(pf.serverDir(vp), 'crash-mode'))
  // 止める(再起動を頼んだあとに止めたら、止まったまま)
  m.start(vp)
  await wait(() => m.state === 'running')
  m.restart()
  m.stop()
  ok(await wait(() => m.state === 'idle') && !m.autoRestartAt, '止めると止まる(起動し直さない)')
  // 戻す
  const before = fs.readFileSync(path.join(pf.serverDir(vp), 'world', 'level.dat'), 'utf8')
  backup.restore(vp, b1.id, 5)
  ok(fs.readFileSync(path.join(pf.serverDir(vp), 'world', 'level.dat'), 'utf8') !== before && backup.list(vp).some(b => b.reason === 'before'), 'バックアップに戻す(先に今のを取る)')
  let threw = false; try { backup.restore(vp, '../x', 5) } catch (_) { threw = true } ok(threw, 'おかしいバックアップの名前は断る')
  pf.writeProps(vp, { 'level-name': 'other' })
  let e3 = null; try { backup.restore(vp, b1.id, 5) } catch (e) { e3 = e }
  ok(e3 && /level-name/.test(e3.message) && fs.existsSync(path.join(pf.serverDir(vp), 'world', 'level.dat')), 'ワールドの名前が違うバックアップは戻さない(何も消さない)')
  pf.writeProps(vp, { 'level-name': 'world' })
  clearInterval(m.monitor)
})().catch(e => { failed++; console.log('  ✗ ' + e.stack) }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? '❌ javaserver: ' + failed + ' 個だめ' : '✅ javaserver: 全部通りました')
  process.exit(failed ? 1 : 0)
})
