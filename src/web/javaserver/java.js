'use strict'
// Java を見つけて起動する。
// Android: Termux の OpenJDK を /system/bin/linker64 に読み込ませて動かす(Android 10 から、アプリが書いたファイルは直接 exec できないため)。
// パソコン: 入っている Java(同梱の runtime/java・/usr/lib/jvm・JAVA_HOME・PATH)を使う。
// (PocketCube Server の JavaRunner と同じ動き。MIT・しろのAIあそびば)
const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const ANDROID = process.platform === 'android' || process.env.BOT_APP === '1'
const MAJORS = [17, 21, 25]
const EXE = process.platform === 'win32' ? '.exe' : ''

class JavaRunner {
  constructor(base, log = () => {}) {
    this.base = path.resolve(base) // (javaserver のフォルダ。linker64 には絶対の場所を渡す)
    this.usr = path.join(this.base, 'usr')
    this.tmp = path.join(this.base, 'cache', 'tmp')
    this.log = log
    this.found = new Map()
  }
  // (管理用のファイルは usr の外に置く。.deb の中身が usr に作ったリンクで書き換えられないように)
  installingMark(major) { return path.join(this.base, 'state', 'installing-java-' + major) }
  // Android: usr/lib/jvm/java-<major>-openjdk。入れている途中で止まったものは無いことにする
  findJavaHome(major, ignoreMark = false) {
    if (!ANDROID) return this.desktopHome(major)
    if (!ignoreMark && fs.existsSync(this.installingMark(major))) return null
    const jvm = path.join(this.usr, 'lib', 'jvm')
    const exact = path.join(jvm, 'java-' + major + '-openjdk')
    if (fs.existsSync(path.join(exact, 'bin', 'java'))) return exact
    let names = []
    try { names = fs.readdirSync(jvm).sort() } catch (_) {}
    const n = names.find(x => x.startsWith('java-' + major) && fs.existsSync(path.join(jvm, x, 'bin', 'java')))
    return n ? path.join(jvm, n) : null
  }
  installedMajors() { return MAJORS.filter(m => this.findJavaHome(m)) }
  // その版そのものがあるか(パソコンでは、新しい版で代わりに動かすこともある)
  exactMajor(major) { const h = this.findJavaHome(major); if (!h) return false; return ANDROID || this.versionOf(path.join(h, 'bin', 'java' + EXE)) === major }
  // パソコン: その版の Java を探す(無ければ、それより新しいもの)
  desktopHome(major) {
    if (this.found.has(major) && fs.existsSync(path.join(this.found.get(major), 'bin', 'java' + EXE))) return this.found.get(major)
    const cands = []
    const runtime = path.join(require('../../paths').ROOT, '..', 'runtime', 'java')
    cands.push(runtime)
    for (const dir of ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines', 'C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium']) {
      try { for (const n of fs.readdirSync(dir).sort()) { cands.push(path.join(dir, n)); cands.push(path.join(dir, n, 'Contents', 'Home')) } } catch (_) {}
    }
    if (process.env.JAVA_HOME) cands.push(process.env.JAVA_HOME)
    const seen = []
    for (const h of cands) {
      const bin = path.join(h, 'bin', 'java' + EXE)
      if (!fs.existsSync(bin)) continue
      const v = this.versionOf(bin)
      if (v) seen.push({ home: h, v })
    }
    // (PATH の java)
    const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['java'], { encoding: 'utf8' })
    const p = (which.stdout || '').split(/\r?\n/)[0].trim()
    if (p) { try { const real = fs.realpathSync(p); const h = path.dirname(path.dirname(real)); const v = fs.existsSync(path.join(h, 'bin', 'java' + EXE)) && this.versionOf(path.join(h, 'bin', 'java' + EXE)); if (v) seen.push({ home: h, v }) } catch (_) {} }
    const pick = seen.find(s => s.v === major) || seen.filter(s => s.v > major).sort((a, b) => a.v - b.v)[0]
    const home = pick ? pick.home : null
    if (home) this.found.set(major, home) // (見つからなかったことは覚えない。あとで入れたら見つかるように)
    return home
  }
  versionOf(bin) {
    const r = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 30000 })
    const m = /version "(\d+)(?:\.(\d+))?/.exec((r.stderr || '') + (r.stdout || ''))
    if (!m) return null
    return m[1] === '1' ? Number(m[2]) : Number(m[1])
  }
  environment(home) {
    fs.mkdirSync(this.tmp, { recursive: true })
    const env = { ...process.env, JAVA_HOME: home, LANG: 'C.UTF-8', TERM: 'dumb' }
    // (node 用・ほかの Java 用の設定は渡さない。Termux の LD_PRELOAD が linker64 の起動を邪魔することもある)
    for (const k of ['NODE_OPTIONS', 'OPENSSL_CONF', 'LD_PRELOAD', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH']) delete env[k]
    if (ANDROID) {
      // lib/server(libjvm.so のある所)はわざと入れない。入れると java が自分を起動し直そうとして、
      // linker64 経由だと起動元の場所が分からず失敗する(「expected absolute path」)
      env.LD_LIBRARY_PATH = [path.join(home, 'lib'), path.join(this.usr, 'lib')].join(':')
      env.HOME = this.base
      env.TMPDIR = this.tmp
      env.PREFIX = this.usr
    }
    return env
  }
  cacerts(home) {
    try { const f = fs.realpathSync(path.join(home, 'lib', 'security', 'cacerts')); return fs.statSync(f).size > 0 ? f : null } catch (_) { return null }
  }
  // java を動かす命令 { cmd, args, env }。見つからなければ null
  command(major, args, ignoreMark = false) {
    const home = this.findJavaHome(major, ignoreMark)
    if (!home) return null
    const java = path.join(home, 'bin', 'java' + EXE)
    const pre = []
    if (ANDROID) {
      pre.push(
        // Termux の Java は一時フォルダが Termux の場所になっているので、アプリの中に変える
        '-Djava.io.tmpdir=' + this.tmp, '-Duser.home=' + this.base,
        // スマホの回線では IPv6 がうまく使えないことがあるので IPv4 だけにする
        '-Djava.net.preferIPv4Stack=true',
        // 中間証明書を送ってこないサーバーでも確かめられるように、足りない証明書を取りに行かせる
        '-Dcom.sun.security.enableAIAcaIssuers=true')
      const ca = this.cacerts(home)
      if (ca) pre.push('-Djavax.net.ssl.trustStore=' + ca)
      return { cmd: '/system/bin/linker64', args: [java, ...pre, ...args], env: this.environment(home), home }
    }
    return { cmd: java, args: [...pre, ...args], env: this.environment(home), home }
  }
  spawn(major, args, cwd, ignoreMark = false) {
    const c = this.command(major, args, ignoreMark)
    if (!c) return null
    return spawn(c.cmd, c.args, { cwd, env: c.env, stdio: ['pipe', 'pipe', 'pipe'] })
  }
  // java -version を試す。終了コードを返す
  version(major, ignoreMark = false) {
    return new Promise(resolve => {
      const p = this.spawn(major, ['-version'], this.base, ignoreMark)
      if (!p) return resolve(null)
      let out = ''
      p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8')
      p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d })
      p.stdin.end()
      const t = setTimeout(() => p.kill('SIGKILL'), 60000)
      p.on('error', e => { clearTimeout(t); this.log('Java を起動できませんでした: ' + e.message); resolve(null) })
      p.on('close', code => { clearTimeout(t); out.split(/\r?\n/).filter(Boolean).slice(-40).forEach(l => this.log('  ' + l)); resolve(code) })
    })
  }
}

module.exports = { JavaRunner, ANDROID, MAJORS }
