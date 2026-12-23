'use strict'
// Java 版サーバーの起動・停止・ログ・参加中のプレイヤー・自動の再起動・毎日のバックアップ。
// (PocketCube Server の ServerManager・ServerService・Crash・Stability と同じ動き。MIT・しろのAIあそびば)
const fs = require('fs')
const path = require('path')
const os = require('os')

const PORT = 25565
const RESTART_DELAY_MS = Number(process.env.JAVASERVER_RESTART_MS) || 10000
const RESTART_WINDOW_MS = 10 * 60 * 1000
const RESTART_MAX = 3
const MAX_LINES = 3000
const ESC = String.fromCharCode(27)
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
// (サーバー自身の行だけ見る。チャットは「]: <名前> …」なので、< より前の所で切る。チャットで同じ文を書かれても間違えない)
const HEAD = '^\\[[^<]*?\\]: '
const JOIN = new RegExp(HEAD + '([A-Za-z0-9_]{2,16}) joined the game$')
const LEFT = new RegExp(HEAD + '([A-Za-z0-9_]{2,16}) left the game$')
const SAVED = new RegExp(HEAD + '(Saved the game|Saved the world)')
const DONE = new RegExp(HEAD + 'Done \\([0-9.,]+m?s\\)! For help')
const MAX_LINE = 16384
const CHAT = /\]: (?:\[[^\]]{1,20}\] )*<[^>]{1,40}> /
const TPS = [/Mean TPS: ([0-9.]+)/, /TPS from last 1m, 5m, 15m: \*?([0-9.]+)/, /Overall\s*:?\s*([0-9.]+) TPS/]
const MSPT = /Average time per tick: ([0-9.]+) ?ms/

const STATES = { idle: '停止中', preparing: '準備中', starting: '起動中', running: '動作中', stopping: '停止処理中' }
const isKilled = c => c === 137 || c === 9 || c === 'SIGKILL'
const KILLED_LOG = 'サーバーが外から強制終了されました(終了コード 137)。Android が電池を守るために止めたかもしれません。電池の最適化を外す・アプリをロックする・「子プロセスの制限」を外すと止まりにくくなります'

// ---- 止まった理由(ログから) ----
const FABRIC_LINE = /Mod '(.+?)' \((.+?)\) (\S+) requires (.+?) of '(.+?)' \((.+?)\), (?:but only the wrong version is present: (\S+?)!|which is missing!)/g
function explain(lines) {
  lines = lines.slice(-4000)
  const all = lines.join('\n')
  if (/Incompatible mods found|Incompatible mod set|are incompatible with the game or each other/.test(all)) {
    // (行ごとに見る。長い文全体に正規表現をかけると遅くなる)
    let d = lines.filter(l => l.length < 2000 && l.includes(' requires ')).flatMap(l => [...l.matchAll(FABRIC_LINE)]).map(m => {
      const need = m[4].replace(/^any version/, '').replace(/^version /, '').trim()
      return m[7] ? '「' + m[1] + '」は ' + m[5] + ' ' + (need || 'の別のバージョン') + ' 用です(今は ' + m[7] + ')' : '「' + m[1] + '」には ' + m[5] + ' が必要ですが、入っていません'
    })
    d = [...new Set(d)].slice(0, 6)
    if (!d.length) d = [...new Set(lines.map(l => l.trim()).filter(l => l.startsWith('- ')))].slice(0, 6)
    return { summary: 'MOD がこのワールドの Minecraft のバージョンや、ほかの MOD と合わないため、Fabric が起動を止めました。', details: d, modProblem: true }
  }
  if (/Missing or unsupported mandatory dependencies|Mod Loading has failed|ModLoadingException/.test(all)) {
    const d = [...new Set(lines.map(l => l.trim()).filter(l => l.startsWith('Mod ID:') || /Requested by:|Expected range:|Actual version:|requires/.test(l)))].slice(0, 8)
    return { summary: 'MOD の前提 MOD が足りないか、バージョンが合わないため、起動できませんでした。', details: d, modProblem: true }
  }
  if (/UnsupportedClassVersionError/.test(all)) return { summary: 'MOD かサーバーが、今の Java より新しい Java を必要としています。', details: [], modProblem: true }
  if (/FAILED TO BIND TO PORT/.test(all)) return { summary: 'ポート ' + PORT + ' がほかのアプリで使われています。ほかのサーバーを止めてから起動してください。', details: [], modProblem: false }
  if (/OutOfMemoryError/.test(all)) return { summary: 'メモリが足りなくなりました。設定でメモリ上限を変えるか、MOD を減らしてください。', details: [], modProblem: false }
  return null
}
// クラッシュレポートの中の手がかり
function hints(text) {
  const lines = text.split(/\r?\n/), out = []
  for (let i = 0; i < lines.length && out.length < 12; i++) {
    const t = lines[i].trim()
    if (t.startsWith('Description:')) out.push(t)
    else if (t.startsWith('Suspected Mod')) { out.push(t); lines.slice(i + 1, i + 5).map(s => s.trim()).filter(s => s && !s.startsWith('Stacktrace')).forEach(s => out.push(s)) }
    else if (t.startsWith('Caused by:') && !out.some(s => s.startsWith('Caused by:'))) out.push(t)
    else if (t.includes('is missing') || (t.includes('requires') && t.includes('mod'))) out.push(t)
  }
  return [...new Set(out)]
}

class Manager {
  constructor({ runner, profiles, settings, backup, log }) {
    Object.assign(this, { runner, profiles, settings, backup })
    this.appLog = log || (() => {})
    this.state = 'idle'
    this.profileId = null
    this.startedAt = 0
    this.tps = null
    this.lagWarnings = 0
    this.lines = []
    this.seq = 0
    this.events = []
    this.online = new Map()
    this.proc = null
    this.lastDown = null // { id, time, code, report, willRestart, reason }
    this.autoRestartAt = 0
    this.restartTimer = null
    this.restartDecide = null
    this.restartRequested = false
    this.savedWaiters = []
    this.lastServerLineAt = 0
    this.lastBusyNoticeAt = 0
    this.backingUp = false
    this.restartDelayMs = RESTART_DELAY_MS
    this.monitor = setInterval(() => this.checkDailyBackup().catch(() => {}), 60000)
    this.monitor.unref?.()
  }

  // ---- ログ ----
  add(text, level) {
    const line = { n: ++this.seq, t: Date.now(), text, level }
    this.lines.push(line)
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES)
  }
  log(text) { this.add(text, 'app'); this.appLog(text) }
  event(text) { this.events.unshift({ t: Date.now(), text }); this.events.length = Math.min(this.events.length, 30) }
  linesSince(n, max = 500) { const out = this.lines.filter(l => l.n > n); return out.slice(-max) }

  isLive() { return this.state === 'running' || this.state === 'starting' }

  // ---- 起動(落ちたら、決まりの中で起動し直す) ----
  start(p) {
    if (this.state !== 'idle' || this.restartDecide || this.looping) return '今は ' + STATES[this.state] + ' なので起動できません'
    if (!p.installed || !p.launch.length) return 'この構成はまだ準備ができていません'
    if (!this.profiles.eulaAccepted(p)) return 'EULA に同意していないので起動できません'
    if (!this.runner.findJavaHome(p.java)) return 'Java ' + p.java + ' が見つかりません。「準備する」からもう一度準備してください'
    this.lastDown = null
    this.looping = true
    this.loop(p).catch(e => this.log('サーバーでエラー: ' + e.message)).finally(() => { this.looping = false })
    return null
  }

  async loop(p0) {
    let p = p0
    const crashes = []
    let failedBoots = 0
    while (true) {
      this.restartRequested = false
      const t0 = Date.now()
      const r = await this.runOnce(p)
      p = this.profiles.get(p.id) || p
      if (this.restartRequested) { this.log('再起動します'); continue }
      if (r.code == null && !r.signal) break
      if (r.userStopped) break
      if (r.code === 0 && !r.crashed) break
      // ここから先は落ちたとき
      const code = r.code != null ? r.code : r.signal
      if (isKilled(code) && !r.forceKilled) this.log(KILLED_LOG)
      const report = this.newestReport(p, t0 - 5000)
      const reason = explain(this.lines.filter(l => l.n >= r.firstLine && l.level !== 'app').map(l => l.text))
      failedBoots = r.reached ? 0 : failedBoots + 1
      const now = Date.now()
      while (crashes.length && now - crashes[0] > RESTART_WINDOW_MS) crashes.shift()
      let why
      if (!this.settings.get().autoRestart) why = null
      else if (reason && reason.modProblem && !r.reached) why = 'MOD が合わないため起動できませんでした。自動の再起動はしません。MOD を直してから起動してください'
      else if (report && !r.reached) why = '起動の途中でクラッシュしたので、自動の再起動はしません。MOD の組み合わせなどを直してから起動してください'
      else if (failedBoots >= 2) why = '起動の途中で2回続けて止まったので、自動の再起動はしません。ログを確かめてください'
      else if (crashes.length >= RESTART_MAX) why = '10分の間に' + RESTART_MAX + '回落ちたので、自動の再起動はやめます'
      else why = ''
      const restart = why === ''
      if (why) this.log(why)
      this.lastDown = { id: p.id, name: p.name, time: now, code, report: report ? path.basename(report) : null, willRestart: restart, reason }
      this.event('サーバーがダウン(コード ' + code + ')')
      this.log(report ? 'サーバーがダウンしました。クラッシュレポート: ' + path.basename(report) : 'サーバーがダウンしました。クラッシュレポートは出ていません(ログ: logs/latest.log)')
      if (!restart) break
      crashes.push(now)
      this.log(Math.round(this.restartDelayMs / 1000) + '秒後に自動で再起動します(' + crashes.length + '回目)')
      this.event('落ちたので自動で再起動')
      if (!(await this.waitAutoRestart(this.restartDelayMs))) break
      this.log('自動で再起動します')
    }
  }

  async runOnce(p) {
    try { return await this.runOnce2(p) } catch (e) {
      // (起動の前の準備で失敗しても、起動中のまま固まらない)
      this.log('起動できませんでした: ' + e.message)
      if (!this.proc) { this.state = 'idle'; this.profileId = null }
      return { code: null, reached: false, userStopped: false, forceKilled: false, crashed: false }
    }
  }
  runOnce2(p) {
    const none = { code: null, reached: false, userStopped: false, forceKilled: false, crashed: false }
    if (this.state !== 'idle') return Promise.resolve(none)
    this.profileId = p.id
    this.stopRequested = false; this.stopping = false; this.forceKilled = false
    this.crashSeen = false; this.oomWarned = false; this.startingNoticeShown = false
    this.online.clear(); this.tps = null; this.lagWarnings = 0
    this.state = 'starting'
    const memoryMb = this.settings.get().memoryMb
    const dir = this.profiles.serverDir(p)
    const jvm = ['-Dbdsbot.profile=' + p.id, '-Xms' + Math.min(1024, memoryMb) + 'M', '-Xmx' + memoryMb + 'M',
      // コンソールを普通の入出力にする(jline を使わない・色の記号を出さない)
      '-Dterminal.jline=false', '-Dterminal.ansi=false',
      // 日本語のチャットやコマンドが文字化けしないように
      '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8']
    this.profiles.touch(p)
    this.log('サーバーを起動します: ' + this.profiles.describe(p) + '(メモリ上限 ' + memoryMb + 'MB)')
    const firstLine = this.seq + 1
    const warn = this.preStartWarning(memoryMb)
    if (warn) this.log('※ ' + warn)
    this.event('サーバーを起動')
    let proc
    try { proc = this.runner.spawn(p.java, [...jvm, ...p.launch], dir) } catch (e) { proc = null; this.log('起動できませんでした: ' + e.message) }
    if (proc === null) this.log('Java ' + p.java + ' を起動できませんでした')
    if (!proc) { this.state = 'idle'; this.profileId = null; return Promise.resolve(none) }
    this.proc = proc
    this.memPid = null
    let reached = false
    return new Promise(resolve => {
      // (標準出力とエラー出力は、行を別々に集める。文字が途中で切れないよう UTF-8 で読む)
      const reader = stream => {
        let rest = ''
        stream.setEncoding('utf8')
        stream.on('data', d => {
          const parts = (rest + d).split(/\r?\n/); rest = parts.pop()
          if (rest.length > MAX_LINE) { parts.push(rest); rest = '' } // (改行の無い長い出力でメモリを使いきらない)
          for (const l of parts) { this.onServerLine(l.slice(0, MAX_LINE)); if (this.state === 'running') reached = true }
        })
        stream.on('end', () => { if (rest) this.onServerLine(rest.slice(0, MAX_LINE)) })
      }
      reader(proc.stdout); reader(proc.stderr)
      proc.stdin.on('error', () => {})
      let done = false
      const finish = (code, signal) => {
        if (done) return; done = true
        this.log('サーバーが終了しました(終了コード ' + (code != null ? code : signal) + ')')
        this.event(code === 0 ? 'サーバーを停止' : 'サーバーが終了(コード ' + (code != null ? code : signal) + ')')
        this.proc = null; this.startedAt = 0; this.online.clear(); this.state = 'idle'; this.memPid = null
        clearTimeout(this.killTimer)
        const w = this.savedWaiters; this.savedWaiters = []; w.forEach(f => f(false))
        resolve({ code, signal, reached, userStopped: this.stopRequested, forceKilled: this.forceKilled, crashed: this.crashSeen, firstLine })
      }
      // (起動できなかったときだけ終わりにする。動いたあとの error は、終わりの合図ではない)
      proc.on('error', e => { this.log('Java のプロセスでエラー: ' + e.message); if (proc.pid == null) finish(null, null) })
      // (close は出力を読み終えてから来る。落ちた理由をログから探すので、全部読んでから終わりにする)
      proc.on('close', (code, signal) => finish(code, signal))
    })
  }

  onServerLine(raw0) {
    this.lastServerLineAt = Date.now()
    const raw = raw0.includes(ESC) ? raw0.replace(ANSI, '') : raw0
    const level = /\/ERROR\]| ERROR |\/FATAL\]/.test(raw) ? 'error' : /\/WARN\]| WARN /.test(raw) ? 'warn' : 'info'
    this.add(raw, level)
    // (プレイヤーのチャット「]: <名前> …」「]: [Not Secure] <名前> …」で、落ちた・保存したなどと間違えない)
    const chat = CHAT.test(raw)
    if (chat) return
    if (this.state === 'starting' && DONE.test(raw)) { this.startedAt = Date.now(); this.state = 'running'; this.event('起動完了') }
    let m
    if ((m = JOIN.exec(raw))) { this.online.set(m[1], Date.now()); this.event(m[1] + ' が参加') }
    if ((m = LEFT.exec(raw))) { this.online.delete(m[1]); this.event(m[1] + ' が退出') }
    if (raw.includes("Can't keep up!")) this.lagWarnings++
    if (!chat) { // (チャットの行は数えない)
      for (const re of TPS) if ((m = re.exec(raw)) && Number.isFinite(Number(m[1]))) this.tps = Number(m[1])
      if ((m = MSPT.exec(raw)) && Number.isFinite(Number(m[1]))) this.tps = Math.min(20, 1000 / Math.max(Number(m[1]), 0.1))
    }
    if (SAVED.test(raw)) { const w = this.savedWaiters; this.savedWaiters = []; w.forEach(f => f(true)) }
    if (raw.includes('This crash report has been saved to') || raw.includes('Encountered an unexpected exception')) this.crashSeen = true
    if (!this.oomWarned && raw.includes('java.lang.OutOfMemoryError')) { this.oomWarned = true; this.log('メモリが足りなくなりました。設定でメモリ上限を上げるか、MOD を減らしてください'); this.event('メモリ不足') }
  }

  // コンソールにコマンドを送る(先頭の / は付けなくてよい)
  sendCommand(cmd, echo = true) {
    const p = this.proc
    if (!p) { this.log('サーバーが動いていません'); return false }
    const line = String(cmd).replace(/[\r\n]/g, ' ').trim().replace(/^\//, '')
    if (!line) return false
    if (echo) this.add('> ' + line, 'app')
    const st = this.state
    if (echo && st === 'starting' && !this.startingNoticeShown) { this.startingNoticeShown = true; this.log('まだ起動中です。コマンドは起動が終わってから実行されます') }
    const sentAt = Date.now()
    try { p.stdin.write(line + '\n') } catch (e) { this.log('コマンドを送れませんでした: ' + e.message); return false }
    // 5秒たってもサーバーから何も出ないときは、重いかもしれないと知らせる
    if (echo && st === 'running') setTimeout(() => {
      if (this.proc !== p || this.state !== 'running' || this.lastServerLineAt >= sentAt) return
      if (Date.now() - this.lastBusyNoticeAt < 15000) return
      this.lastBusyNoticeAt = Date.now()
      this.log('5秒たっても返事がありません。サーバーが重くて、コマンドの実行が遅れているかもしれません' + (this.tps != null ? '(TPS ' + this.tps.toFixed(1) + ')' : ''))
    }, 5000).unref?.()
    return true
  }

  tpsCommand(p) { return p.type === 'forge' ? 'forge tps' : p.type === 'neoforge' ? 'neoforge tps' : p.type === 'paper' ? 'tps' : 'tick query' }

  // 止める: 動いていれば stop コマンド、起動中なら終了の合図。90秒たっても止まらなければ強制終了
  stop() {
    this.restartRequested = false // (再起動を頼んだあとに止めたら、止めるほうを選ぶ)
    this.cancelAutoRestart()
    const st = this.state
    if (st !== 'starting' && st !== 'running' && st !== 'stopping') return
    this.stopRequested = true
    if (this.proc) this.beginStop(this.proc)
  }
  restart() {
    if (!this.proc || this.stopping) return false
    this.restartRequested = true
    this.beginStop(this.proc)
    return true
  }
  beginStop(proc) {
    if (this.stopping) return
    this.stopping = true
    const wasRunning = this.state === 'running'
    this.state = 'stopping'
    if (wasRunning) this.sendCommand('stop')
    else { this.log('起動の途中なので、終了の合図を送って止めます'); try { proc.kill('SIGTERM') } catch (_) {} }
    this.killTimer = setTimeout(() => {
      if (this.proc === proc) { this.log('止まらないので強制終了します'); this.forceKilled = true; try { proc.kill('SIGKILL') } catch (_) {} }
    }, 90000)
  }

  waitAutoRestart(ms) {
    return new Promise(resolve => {
      this.autoRestartAt = Date.now() + ms
      this.restartDecide = go => { clearTimeout(this.restartTimer); this.autoRestartAt = 0; this.restartDecide = null; resolve(go) }
      this.restartTimer = setTimeout(() => this.restartDecide && this.restartDecide(true), ms)
    })
  }
  cancelAutoRestart() { if (this.restartDecide) { this.restartDecide(false); this.log('自動の再起動をやめました') } }
  restartNow() { if (this.restartDecide) this.restartDecide(true) }

  // ---- クラッシュレポート ----
  reports(p) {
    const sd = this.profiles.serverDir(p), out = []
    try { if (fs.lstatSync(path.join(sd, 'crash-reports')).isDirectory()) for (const n of fs.readdirSync(path.join(sd, 'crash-reports'))) if (n.endsWith('.txt')) out.push(path.join(sd, 'crash-reports', n)) } catch (_) {}
    try { for (const n of fs.readdirSync(sd)) if (n.startsWith('hs_err_pid')) out.push(path.join(sd, n)) } catch (_) {}
    // (リンクは読まない。外のファイルを画面に出さないように)
    return out.map(f => { try { const s = fs.lstatSync(f); return s.isFile() ? { f, t: s.mtimeMs } : null } catch (_) { return null } }).filter(Boolean).sort((a, b) => b.t - a.t)
  }
  newestReport(p, since) { const r = this.reports(p).find(x => x.t >= since); return r ? r.f : null }
  readReport(p, name) {
    const f = name === 'latest.log' ? path.join(this.profiles.serverDir(p), 'logs', 'latest.log') : (this.reports(p).map(x => x.f).find(x => path.basename(x) === name))
    if (!f) return null
    try { if (!fs.lstatSync(f).isFile() || !fs.lstatSync(path.dirname(f)).isDirectory()) return null } catch (_) { return null }
    let fd
    try { fd = fs.openSync(f, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)) } catch (_) { return null } // (確かめたあとにリンクへ差し替えられても読まない)
    try {
      const size = fs.fstatSync(fd).size, max = 200000
      const start = Math.max(0, size - max), buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      let text = buf.toString('utf8').replace(/\0/g, '')
      if (start > 0) text = '(長いので後ろの部分だけ出しています)\n' + text.slice(text.indexOf('\n') + 1)
      return { name: path.basename(f), time: fs.fstatSync(fd).mtimeMs, text, hints: hints(text) }
    } finally { fs.closeSync(fd) }
  }

  // ---- バックアップ ----
  waitSaved(ms) {
    return new Promise(resolve => {
      const f = ok => { clearTimeout(t); this.savedWaiters = this.savedWaiters.filter(x => x !== f); resolve(ok) }
      const t = setTimeout(() => f(false), ms)
      this.savedWaiters.push(f)
    })
  }
  async backupNow(p, reason = 'manual') {
    if (this.backingUp) throw new Error('バックアップの途中です')
    const keep = this.settings.get().keepBackups
    this.backingUp = true
    try {
      if (this.proc && this.profileId === p.id) {
        // 起動中はコマンドが実行されず、ワールドも書きかけなので待ってもらう
        if (this.state !== 'running') throw new Error('起動が終わってからバックアップしてください')
        const proc = this.proc
        const saved = this.waitSaved(60000)
        this.sendCommand('save-off', false)
        this.sendCommand('save-all flush', false)
        try {
          // (保存が終わったと分かったときだけ写す。書きかけのワールドを写さない)
          if (!(await saved) || this.proc !== proc) throw new Error('ワールドの保存が終わったことを確かめられなかったので、バックアップしませんでした')
          return this.backup.create(p, reason, keep, t => this.log(t))
        } finally { if (this.proc === proc) this.sendCommand('save-on', false) }
      }
      return this.backup.create(p, reason, keep, t => this.log(t))
    } finally { this.backingUp = false }
  }
  // 毎日のバックアップ(朝4時台に、動いているワールドを1回)
  async checkDailyBackup() {
    const s = this.settings.get()
    if (!s.autoBackup || this.state !== 'running' || !this.profileId) return
    const now = new Date()
    if (now.getHours() !== 4) return
    const z = n => String(n).padStart(2, '0')
    const today = now.getFullYear() + z(now.getMonth() + 1) + z(now.getDate())
    if ((s.lastBackupDay || {})[this.profileId] === today) return
    // (失敗したら15分あけてやり直す。うまくいったら今日は済み)
    if (this.dailyFailedAt && Date.now() - this.dailyFailedAt < 15 * 60000) return
    const id = this.profileId
    const p = this.profiles.get(id)
    if (!p) return
    this.log('毎日のバックアップを始めます')
    try {
      const b = await this.backupNow(p, 'auto')
      this.settings.setLastBackupDay(id, today); this.dailyFailedAt = 0
      if (b) this.event('バックアップ完了(' + Math.round(b.size / 1048576) + 'MB)')
    } catch (e) { this.dailyFailedAt = Date.now(); this.log('バックアップでエラー: ' + e.message) }
  }

  // ---- 本体の様子 ----
  // 起動の前に、メモリ上限が多すぎないか見る(Java は上限のほかに 0.5〜1GB ほど使う)
  preStartWarning(memoryMb) {
    const free = os.freemem() / 1048576
    if (memoryMb + 768 > free) return 'メモリの空き(約' + (free / 1024).toFixed(1) + 'GB)より上限(' + (memoryMb / 1024).toFixed(1) + 'GB)のほうが大きいので、落ちやすいかもしれません。ほかのアプリを閉じるか、設定でメモリ上限を下げてください'
    return null
  }
  // サーバーの Java の使用メモリ(MB)。/proc から目印付きのプロセスを探す
  memoryMb() {
    if (!this.proc || !this.profileId || process.platform === 'win32') return null
    const mark = 'bdsbot.profile=' + this.profileId
    const pids = [this.memPid, this.proc.pid].filter(Boolean)
    for (const pid of pids) {
      try {
        if (!fs.readFileSync('/proc/' + pid + '/cmdline', 'latin1').includes(mark)) continue
        const m = /VmRSS:\s*(\d+)/.exec(fs.readFileSync('/proc/' + pid + '/status', 'latin1'))
        if (m) { this.memPid = pid; return Math.round(Number(m[1]) / 1024) }
      } catch (_) {}
    }
    return null
  }
  status() {
    return {
      state: this.state, stateLabel: STATES[this.state], profileId: this.profileId, startedAt: this.startedAt,
      tps: this.tps, lagWarnings: this.lagWarnings, memoryMb: this.memoryMb(),
      players: [...this.online.entries()].map(([name, since]) => ({ name, since })),
      events: this.events.slice(0, 15), lastDown: this.lastDown, autoRestartAt: this.autoRestartAt, seq: this.seq, backingUp: this.backingUp
    }
  }
}

module.exports = { Manager, explain, hints, isKilled, PORT, STATES }
