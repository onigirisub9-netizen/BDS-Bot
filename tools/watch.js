// ============================================================
// ボットとサーバーのログを、まとめて見張る
//
//   node tools/watch.js [ログのファイル ...]
//   (省くと: このフォルダの *.log と、~/bds/server.log、~/geyser-test/server.log)
//
// キック・切断(と理由)・クラッシュ・移動の異常(位置の補正・moved too quickly など)・通信の切れ・死亡を拾って、
// 時刻とどこのログかを付けて、画面と watch.log に出す。
// キック・切断・クラッシュのときは、そのボットのログの直前10行を「原因の手がかり」として一緒に出す。
// ============================================================

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const HOME = process.env.HOME || '/root'
const OUT = process.env.WATCH_LOG || path.join(ROOT, 'watch.log')
const POLL_MS = 1000

// 見張るファイル
function defaultFiles() {
  const bots = fs.readdirSync(ROOT).filter(f => f.endsWith('.log') && f !== path.basename(OUT)).map(f => path.join(ROOT, f))
  return [...bots, path.join(HOME, 'bds/server.log'), path.join(HOME, 'geyser-test/server.log')]
}
const files = (process.argv.slice(2).length ? process.argv.slice(2) : defaultFiles()).filter(f => fs.existsSync(f))

// 拾う行の種類(上から順に見る)。server = サーバーのログ用、bot = ボットのログ用
const RULES = [
  // ---- キック・切断 ----
  { kind: 'キック', re: /👢 Kicked: (.*)|Server requested disconnect: (.*)/, bot: true, context: true },
  { kind: '切断', re: /🔌 切断\(([^)]*)\)/, bot: true, context: r => !/transfer/.test(r) },
  { kind: '切断', re: /(\S+) has disconnected from the Java server because of (.*)|(\S+) lost connection: (.*)|Player disconnected: (\S+)/, server: true },
  { kind: '通信', re: /通信で落ちたパケット(.*)|Checksum mismatch|タイムアウト|timed out/i, context: true },
  // ---- クラッシュ ----
  { kind: 'クラッシュ', re: /^(\w*Error|TypeError|RangeError|ReferenceError): (.*)|Uncaught|unhandledRejection|FATAL|Segmentation fault|core dumped|Exiting program|Crash report|Exception in server tick|java\.lang\.\w+Exception/, context: true },
  { kind: 'サーバー停止', re: /Server stop requested|Stopping server|Stopping the server/, server: true },
  // ---- 移動の異常 ----
  { kind: '移動', re: /moved too quickly|moved wrongly|was kicked for floating|Flying is not enabled/i, server: true },
  { kind: '移動', re: /\[debug\] 補正 ([0-9.]+)/, bot: true, when: m => Number(m[1]) >= 0.5 },
  { kind: '移動', re: /⏳ 足もとに地面|⏳ 入って\d+秒たっても|🚧 たどり着けない|⛏️ どちらにも掘って進めない/, bot: true },
  // ---- Geyser の警告 ----
  { kind: 'Geyser', re: /\[Geyser[^\]]*\].*(WARN|warning|tried to break|Unknown block break|Invalid|failed)/i, server: true },
  { kind: 'Geyser', re: /WARN\].*\[Geyser/, server: true },
  // ---- アンチチート ----
  { kind: 'アンチチート', re: /anticheat|anti-cheat|cheat|hack/i, context: true },
  // ---- 死亡 ----
  { kind: '死亡', re: /☠️ 死因: (.*)/, bot: true },
  { kind: '死亡', re: /(\S+) (was slain|died|fell|drowned|burned|blew up|was shot)/, server: true },
  // ---- ボットのエラー ----
  { kind: 'エラー', re: /^⚠️ (.*)|^❌ (.*)/, bot: true }
]

// サーバーのログ = ファイル名が server.log(置き場所の名前で見分けると、bds-bot の中のボットのログまでサーバーと間違える)
const isServerLog = file => path.basename(file) === 'server.log'
const label = file => (isServerLog(file) ? (path.basename(path.dirname(file)) === 'geyser-test' ? 'Geyser' : 'BDS') : path.basename(file, '.log'))
const clean = line => line.replace(/\x1b\[[0-9;]*m/g, '').replace(/§./g, '').trim()

const out = fs.createWriteStream(OUT, { flags: 'a' })
const counts = {}
function emit(text) {
  console.log(text)
  out.write(text + '\n')
}

const state = new Map() // ファイル -> { pos, rest, recent: 直前の行 }
// WATCH_FROM_START=1: ファイルの最初から読む(前のログを調べ直す)
for (const file of files) state.set(file, { pos: process.env.WATCH_FROM_START ? 0 : fs.statSync(file).size, rest: '', recent: [] })

function onLine(file, raw) {
  const line = clean(raw)
  if (!line) return
  // ボットが自分の発言として出したもの(エラーをチャットに出した [エラー] など)は、同じことの2回目なので拾わない
  if (/^🗣️/.test(line)) return pushRecent(state.get(file), line)
  const st = state.get(file)
  const server = isServerLog(file)
  for (const rule of RULES) {
    if (rule.server && !server) continue
    if (rule.bot && server) continue
    const m = rule.re.exec(line)
    if (!m || (rule.when && !rule.when(m))) continue
    counts[rule.kind] = (counts[rule.kind] || 0) + 1
    const time = new Date().toTimeString().slice(0, 8)
    emit(`${time} [${label(file)}] ${rule.kind}: ${line.slice(0, 220)}`)
    const wantContext = typeof rule.context === 'function' ? rule.context(m[1] || '') : rule.context
    if (wantContext && !server && st.recent.length) {
      emit('   原因の手がかり(直前のボットのログ):')
      for (const r of st.recent.slice(-10)) emit('     | ' + r.slice(0, 200))
    }
    break
  }
  pushRecent(st, line)
}

// 直前の様子として覚えておく(細かすぎるデバッグ行は除く)
function pushRecent(st, line) {
  if (/subchunk|inv:|\[stats\]|\[probe\]/.test(line)) return
  st.recent.push(line)
  if (st.recent.length > 30) st.recent.shift()
}

function poll() {
  for (const [file, st] of state) {
    let size
    try { size = fs.statSync(file).size } catch (_) { continue }
    if (size < st.pos) st.pos = 0 // 作り直された
    if (size === st.pos) continue
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(Math.min(size - st.pos, 4 * 1024 * 1024))
    fs.readSync(fd, buf, 0, buf.length, st.pos)
    fs.closeSync(fd)
    st.pos += buf.length
    const text = st.rest + buf.toString('utf8')
    const lines = text.split('\n')
    st.rest = lines.pop()
    for (const line of lines) onLine(file, line)
  }
}

emit(`${new Date().toTimeString().slice(0, 8)} 👀 見張り開始: ${files.map(label).join(', ')}`)
setInterval(poll, POLL_MS)
// あとからできたボットのログも見張る(ファイルを指定しなかったときだけ。10秒ごとに探す)
if (!process.argv.slice(2).length) {
  setInterval(() => {
    for (const file of defaultFiles()) {
      if (state.has(file) || !fs.existsSync(file)) continue
      state.set(file, { pos: 0, rest: '', recent: [] })
      emit(`${new Date().toTimeString().slice(0, 8)} 👀 見張りに追加: ${label(file)}`)
    }
  }, 10000)
}
// 10分ごとに、それまでの数をまとめて出す
setInterval(() => {
  const summary = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' / ') || 'なし'
  emit(`${new Date().toTimeString().slice(0, 8)} 📊 ここまで: ${summary}`)
}, 10 * 60000)
process.on('SIGINT', () => { out.end(); process.exit(0) })

module.exports = { RULES, onLine, state }
