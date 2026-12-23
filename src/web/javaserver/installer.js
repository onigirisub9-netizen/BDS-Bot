'use strict'
// 構成の準備: 要る Java を入れて、サーバー本体(ローダー)を入れる。
// (PocketCube Server の Installer と同じ動き。MIT・しろのAIあそびば)
const fs = require('fs')
const path = require('path')
const http = require('./http')
const termux = require('./termux')
const catalog = require('./catalog')
const { ANDROID } = require('./java')

function checkSpace(dir, need) {
  try { const s = fs.statfsSync(dir); const free = s.bavail * s.bsize; if (need > 0 && free < need) { const e = new Error('No space left(あと約 ' + Math.ceil((need - free) / 1e6) + 'MB 必要)'); e.code = 'ENOSPC'; throw e } } catch (e) { if (e.code === 'ENOSPC') throw e }
}

class Installer {
  constructor({ base, runner, profiles, log }) {
    this.base = base; this.runner = runner; this.profiles = profiles; this.log = log
    this.progress = null // { id, stage, javaText, loaderText, loaderFraction, error, done }
    this.busy = null
  }
  set(k) { Object.assign(this.progress, k); this.progress.at = Date.now() }

  // 終わるまで戻らない。成功したら true
  async setup(p) {
    if (this.busy) throw new Error('ほかの構成を準備しています')
    this.busy = p.id
    this.progress = { id: p.id, stage: '', javaText: '', loaderText: '', loaderFraction: -1, error: null, done: false }
    try {
      this.log('準備を始めます: ' + this.profiles.describe(p) + '(Java ' + p.java + ')')
      this.set({ stage: 'Java の準備' })
      await this.ensureJava(p.java)
      this.set({ javaText: 'Java ' + p.java + ' は準備できています' })
      await this.installServer(p)
      const launch = this.launchArgs(p)
      if (!launch.length) throw new Error('起動のしかたが分かりませんでした(インストールの結果が見つかりません)')
      // (準備の間に名前を変えた・消した、を古い中身で上書きしない)
      const cur = this.profiles.get(p.id)
      if (!cur) throw new Error(this.profiles.exists(p.id) ? '構成のファイル(profile.json)が読めません' : '準備の間にワールドが消されました')
      cur.launch = launch; cur.installed = true
      this.profiles.save(cur)
      this.set({ stage: '完了', loaderText: '準備ができました', loaderFraction: 1, done: true })
      this.log('準備ができました。EULA を読んで同意したら起動できます')
      return true
    } catch (e) {
      // (準備の間にワールドが消されていたら、作りかけのフォルダを残さない)
      // (構成のファイルが無いときだけ。読めないだけのときは消さない)
      if (!this.profiles.exists(p.id)) { try { fs.rmSync(this.profiles.dir(p.id), { recursive: true, force: true }) } catch (_) {} }
      const msg = http.friendly(e)
      this.log('準備に失敗しました(' + (this.progress.stage || '') + '): ' + msg)
      if (e && e.stack) console.error(e.stack)
      this.set({ error: msg, done: true })
      return false
    } finally { this.busy = null }
  }

  // ---- Java ----
  async ensureJava(major) {
    if (this.runner.findJavaHome(major)) return
    if (ANDROID && process.arch !== 'arm64') throw new Error('この端末(' + process.arch + ')では Java を入れられません。64bit の ARM(arm64)の端末だけです')
    if (!ANDROID) throw new Error('Java ' + major + ' が見つかりません。入れてからやり直してください(Ubuntu なら apt install openjdk-' + major + '-jre-headless、Windows なら Adoptium の Temurin ' + major + ')')
    const usr = this.runner.usr
    fs.mkdirSync(usr, { recursive: true })
    this.set({ stage: 'Java のパッケージ一覧の取得', javaText: 'パッケージの一覧を取得中' })
    const index = await http.retrying('パッケージ一覧の取得', () => termux.loadIndex(termux.MAIN_INDEX, this.log), { log: this.log })
    const pkgs = termux.resolve(index, 'openjdk-' + major, this.log)
    if (!pkgs.some(x => x.name === 'openjdk-' + major)) throw new Error('Termux に openjdk-' + major + ' が見つかりません')
    // 前に入れたものと同じ版のパッケージは飛ばす(Java 17 と 21 で共通のライブラリなど)
    fs.mkdirSync(path.join(this.base, 'state'), { recursive: true })
    const stampFile = path.join(this.base, 'state', 'java-pkgs')
    const have = {}
    try { for (const l of fs.readFileSync(stampFile, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) have[l.slice(0, i)] = l.slice(i + 1) } } catch (_) {}
    const todo = pkgs.filter(x => have[x.name] !== x.version || x.name === 'openjdk-' + major)
    const total = todo.reduce((n, x) => n + Math.max(0, x.size), 0)
    this.log('Java ' + major + ' に要るパッケージ ' + todo.length + ' 個(合わせて約' + Math.round(total / 1e6) + 'MB)')
    checkSpace(usr, total * 4) // (展開すると数倍になる)
    // 終わるまで「入れている途中」の印を置く(途中で止まったら次にやり直す)
    fs.writeFileSync(this.runner.installingMark(major), 'installing\n')
    const ex = new termux.Extractor(usr, this.log)
    const tmp = path.join(this.base, 'cache', 'debs')
    fs.mkdirSync(tmp, { recursive: true })
    for (let i = 0; i < todo.length; i++) {
      const pkg = todo[i]
      const head = 'ダウンロード中 ' + (i + 1) + ' / ' + todo.length + '(' + pkg.name + ')'
      this.set({ stage: 'Java のダウンロード', javaText: head })
      const deb = path.join(tmp, pkg.name + '.deb')
      let lastLogged = 0
      await http.retrying(pkg.name + ' のダウンロード', () => termux.download(termux.MAIN_BASE, pkg, deb, (done, all) => {
        const t = all > 0 ? all : pkg.size
        if (t > 0) this.set({ javaText: head + ' ' + Math.floor(done * 100 / t) + '%' })
        if (t > 5e6 && done - lastLogged > 1e7) { lastLogged = done; this.log('    ' + Math.round(done / 1e6) + 'MB / ' + Math.round(t / 1e6) + 'MB') }
      }), { log: this.log })
      this.set({ stage: 'Java の展開', javaText: '展開中 ' + (i + 1) + ' / ' + todo.length + '(' + pkg.name + ')' })
      await ex.extract(deb)
      fs.rmSync(deb, { force: true })
      have[pkg.name] = pkg.version
      fs.writeFileSync(stampFile, Object.entries(have).map(([k, v]) => k + '=' + v).join('\n'))
    }
    ex.sweepLinks() // (いくつもの .deb のリンクを組み合わせて外に出るものを消す)
    this.set({ stage: 'Java の動作確認', javaText: '動作確認中' })
    // (印は、動くのを確かめてから消す。確かめる間に止まっても、入れかけのままにしておく)
    const code = await this.runner.version(major, true)
    if (code !== 0) {
      fs.writeFileSync(this.runner.installingMark(major), 'failed\n')
      throw new Error('Java ' + major + ' が動きませんでした(終了コード ' + code + ')。ログを見てください')
    }
    fs.rmSync(this.runner.installingMark(major), { force: true })
  }

  // ---- サーバー本体 ----
  async dl(url, dest, sums = {}) {
    this.set({ stage: 'サーバー本体のダウンロード' })
    this.log('ダウンロード: ' + url)
    await http.retrying(path.basename(dest) + ' のダウンロード', () => http.download(url, dest, {
      ...sums,
      onProgress: (done, all) => all > 0
        ? this.set({ loaderFraction: done / all, loaderText: 'ダウンロード中 ' + Math.floor(done * 100 / all) + '%' })
        : this.set({ loaderFraction: -1, loaderText: 'ダウンロード中 ' + Math.round(done / 1e6) + 'MB' })
    }), { log: this.log })
  }
  runJava(major, args, cwd, tries = 1) {
    this.set({ stage: 'インストール' })
    const once = () => new Promise((resolve, reject) => {
      const proc = this.runner.spawn(major, args, cwd)
      if (!proc) return reject(new Error('Java ' + major + ' が見つかりません'))
      let count = 0
      const reader = stream => {
        let rest = ''
        stream.setEncoding('utf8')
        stream.on('data', d => {
          const parts = (rest + d).split(/\r?\n/); rest = parts.pop()
          for (const line of parts) { this.log('  ' + line); if (++count % 5 === 0) this.set({ loaderText: 'インストール中(' + line.slice(0, 60) + ')' }) }
        })
        stream.on('end', () => { if (rest) this.log('  ' + rest) })
      }
      reader(proc.stdout); reader(proc.stderr)
      proc.stdin.end() // (入力を待って止まらないように)
      // (30分たっても終わらなければ止める。準備中のままにしない)
      let timedOut = false
      const t = setTimeout(() => { timedOut = true; this.log('インストーラーが30分たっても終わらないので止めます'); proc.kill('SIGKILL') }, 30 * 60000)
      proc.on('error', e => { clearTimeout(t); reject(e) })
      proc.on('close', (code, signal) => { clearTimeout(t); if (timedOut) reject(new Error('インストーラーが30分たっても終わりませんでした')); else resolve(code != null ? code : signal) })
    })
    return (async () => {
      for (let attempt = 1; ; attempt++) {
        const code = await once()
        if (code === 0) return
        if (attempt >= tries) throw new Error('インストーラーが失敗しました(終了コード ' + code + ')。ログに原因が出ていることがあります')
        // (ライブラリの取得中に通信が切れることがあるので、もう一度だけ。取得済みの分は使い回される)
        this.log('インストーラーが失敗しました(終了コード ' + code + ')。5秒後にもう一度やります')
        await new Promise(r => setTimeout(r, 5000))
      }
    })()
  }
  async installServer(p) {
    if (!this.profiles.exists(p.id)) throw new Error('準備の間にワールドが消されました')
    const dir = this.profiles.serverDir(p)
    const cache = path.join(this.base, 'cache')
    fs.mkdirSync(cache, { recursive: true })
    this.set({ loaderText: 'ダウンロードを準備中', loaderFraction: -1 })
    checkSpace(dir, 300e6)
    switch (p.type) {
      case 'forge': case 'neoforge': {
        const url = p.type === 'forge' ? catalog.forgeInstallerUrl(p.mc, p.loader) : catalog.neoInstallerUrl(p.loader)
        const inst = path.join(cache, url.split('/').pop())
        await this.dl(url, inst)
        this.set({ loaderFraction: -1, loaderText: 'インストール中(ライブラリを取得します。数分かかります)' })
        await this.runJava(p.java, ['-jar', inst, '--installServer', dir], dir, 2)
        fs.rmSync(inst, { force: true })
        break
      }
      case 'fabric': {
        await this.dl(await http.retrying('Fabric の情報の取得', () => catalog.fabricLauncherUrl(p.mc, p.loader), { log: this.log }), path.join(dir, 'fabric-server-launch.jar'))
        // 起動用の jar は、初めての起動で公式サーバー本体を取りに行く。先に置いておく
        const v = await http.retrying('サーバー本体の情報の取得', () => catalog.vanillaDownload(p.mc), { log: this.log })
        await this.dl(v.url, path.join(dir, 'server.jar'), { sha1: v.sha1 })
        break
      }
      case 'quilt': {
        const work = path.join(cache, 'quilt-install')
        fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true })
        const inst = path.join(work, 'quilt-installer.jar')
        await this.dl(catalog.QUILT_INSTALLER, inst)
        this.set({ loaderFraction: -1, loaderText: 'インストール中' })
        // インストーラーは作業フォルダの server/ に入れるので、あとで構成のフォルダへ移す
        await this.runJava(p.java, ['-jar', inst, 'install', 'server', p.mc, p.loader, '--download-server'], work, 2)
        const out = path.join(work, 'server')
        if (!fs.existsSync(out)) throw new Error('Quilt のインストール結果が見つかりません')
        fs.cpSync(out, dir, { recursive: true, force: true })
        fs.rmSync(work, { recursive: true, force: true })
        break
      }
      case 'paper': {
        const d = await http.retrying('Paper の情報の取得', () => catalog.paperDownload(p.mc, p.loader), { log: this.log })
        await this.dl(d.url, path.join(dir, 'paper.jar'), { sha256: d.sha256 })
        break
      }
      case 'vanilla': {
        const v = await http.retrying('サーバー本体の情報の取得', () => catalog.vanillaDownload(p.mc), { log: this.log })
        await this.dl(v.url, path.join(dir, 'server.jar'), { sha1: v.sha1 })
        break
      }
      default: throw new Error('知らない種類です: ' + p.type)
    }
  }

  // java の後ろに付ける起動の引数(メモリの指定は別に付ける)
  launchArgs(p) {
    const dir = this.profiles.serverDir(p)
    switch (p.type) {
      case 'forge': case 'neoforge': return this.launchArgsFromRunSh(dir, p)
      case 'fabric': return ['-jar', 'fabric-server-launch.jar', 'nogui']
      case 'quilt': return ['-jar', 'quilt-server-launch.jar', 'nogui']
      case 'paper': return ['-jar', 'paper.jar', 'nogui']
      case 'vanilla': return ['-jar', 'server.jar', 'nogui']
    }
    return []
  }
  // Forge・NeoForge のインストーラーが作る run.sh から java の引数を取り出す
  // 例: java @user_jvm_args.txt @libraries/net/minecraftforge/forge/1.20.1-47.4.28/unix_args.txt "$@"
  launchArgsFromRunSh(dir, p) {
    const win = process.platform === 'win32'
    try {
      // (Windows は run.bat と win_args.txt)
      const line = fs.readFileSync(path.join(dir, win ? 'run.bat' : 'run.sh'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s.startsWith('java ')).pop()
      if (line) {
        const tokens = (line.match(/"[^"]*"|\S+/g) || []).map(t => t.replace(/^"|"$/g, '')).slice(1).filter(t => t !== '@user_jvm_args.txt' && t !== '$@' && t !== '%*')
        if (tokens.length) return [...tokens, 'nogui']
      }
    } catch (_) {}
    // run.sh が無いとき: この版の unix_args.txt を探す
    const group = path.join(dir, 'libraries', ...(p.type === 'neoforge' ? ['net', 'neoforged', 'neoforge'] : ['net', 'minecraftforge', 'forge']))
    const name = p.type === 'neoforge' ? p.loader : p.mc + '-' + p.loader
    const args = path.join(group, name, win ? 'win_args.txt' : 'unix_args.txt')
    return fs.existsSync(args) ? ['@' + path.relative(dir, args).split(path.sep).join('/'), 'nogui'] : []
  }
}

module.exports = { Installer }
