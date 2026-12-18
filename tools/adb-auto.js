#!/usr/bin/env node
// adb でスマホに自動でつなぐ: node tools/adb-auto.js
//   もうつながっていれば何もしない。つながっていなければ、ワイヤレスデバッグのポートを探して adb connect する
//   (ワイヤレスデバッグのポートは ON にするたびに変わる。この adb は mdns が使えないので、30000〜49999 を調べる)
//   前に使った「IP:ポート」は ~/.cache/bds-bot/adb-last.txt に残し、まずそれを試す
//   最初の1回だけ、スマホの「ワイヤレスデバッグ」→「ペア設定コード」で adb pair IP:ポート コード が要る
//   成功したら、つないだ相手(serial)を1行だけ出す。だめなら何も出さず終了コード 1
const { execFileSync } = require('child_process')
const net = require('net')
const os = require('os')
const fs = require('fs')
const path = require('path')

const CACHE = path.join(os.homedir(), '.cache', 'bds-bot', 'adb-last.txt')
const adb = (...a) => { try { return execFileSync('adb', a, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { return String(e.stdout || '') } }
const ready = () => adb('devices').split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(x => x[1] === 'device').map(x => x[0])
const log = m => process.stderr.write(m + '\n')

function connect(target) {
  const out = adb('connect', target)
  if (!/connected to/.test(out)) return false
  for (let i = 0; i < 10; i++) { if (ready().includes(target)) return true; execFileSync('sleep', ['0.5']) }
  adb('disconnect', target)
  return false
}

// この端末の IPv4(ワイヤレスデバッグは Wi-Fi の IP で待っている)
function myIps() {
  const ips = new Set()
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.add(a.address)
  try { for (const ip of execFileSync('hostname', ['-I'], { encoding: 'utf8' }).trim().split(/\s+/)) if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) ips.add(ip) } catch (_) {}
  ips.add('127.0.0.1')
  return [...ips]
}

function scan(host, from = 30000, to = 49999) {
  return new Promise(done => {
    const open = []
    let port = from, active = 0
    const next = () => {
      while (active < 400 && port <= to) {
        const p = port++
        active++
        const s = net.connect({ host, port: p })
        s.setTimeout(400)
        const end = () => { s.destroy(); active--; if (port > to && active === 0) done(open); else next() }
        s.on('connect', () => { open.push(p); end() })
        s.on('timeout', end)
        s.on('error', end)
      }
    }
    next()
  })
}

async function main() {
  // (前のポートのまま残っている「offline」の相手は外す。残っていると adb が「相手が2つ」と言って動かない)
  for (const l of adb('devices').split('\n').slice(1)) { const [s, st] = l.trim().split(/\s+/); if (s && st && st !== 'device' && s.includes(':')) adb('disconnect', s) }
  const now = ready()
  if (now.length) { console.log(now[0]); return }
  let last = ''
  try { last = fs.readFileSync(CACHE, 'utf8').trim() } catch (_) {}
  if (last && connect(last)) { console.log(last); return }
  for (const ip of myIps()) {
    log('adb: ' + ip + ' のワイヤレスデバッグのポートを探しています...')
    for (const p of await scan(ip)) {
      const t = ip + ':' + p
      if (connect(t)) {
        fs.mkdirSync(path.dirname(CACHE), { recursive: true })
        fs.writeFileSync(CACHE, t + '\n')
        log('adb: ' + t + ' につなぎました')
        console.log(t)
        return
      }
    }
  }
  log('adb: つなげる相手が見つかりませんでした(スマホの「開発者向けオプション」→「ワイヤレスデバッグ」を ON に。初めてなら adb pair も)')
  process.exit(1)
}
main()
