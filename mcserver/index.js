#!/usr/bin/env node
// 自作サーバーの入口。中身は main.js
// アドオンのスクリプトを本物の ES モジュールで動かすため、node に --experimental-vm-modules を付けて起動し直す
// (付いていなければ。iPad 版のようにスレッドで動かすときは付けられないので、簡単な変換で動かす)
if (!require('vm').SourceTextModule && !process.env.MCSERVER_NO_REEXEC && require('worker_threads').isMainThread) {
  const { spawn } = require('child_process')
  const child = spawn(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', require('path').join(__dirname, 'main.js'), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, MCSERVER_NO_REEXEC: '1' } })
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig) } catch (_) {} })
  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 1 : 0)))
  child.on('error', () => process.exit(1))
} else {
  require('./main.js')
}
