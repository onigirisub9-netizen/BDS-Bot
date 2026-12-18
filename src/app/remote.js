// ============================================================
// 管理画面のサーバーと、bot をつなぐ通り道(ROOT/<名前>.sock)
//
// 1行に1つの JSON。{ id, type: 'view' | 'pose' | 'control' | 'release', ... } → { id, ... }
//   view:    まわりのブロック(rev が同じなら { same: true } だけ返す)
//   pose:    位置・向き・近くの相手
//   control: 手で動かす入力
// ============================================================

const net = require('net')
const fs = require('fs')

function startRemote(file, handlers) {
  if (process.platform !== 'win32') try { fs.unlinkSync(file) } catch (_) {}
  const server = net.createServer(socket => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buffer += chunk
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        let request
        try { request = JSON.parse(line) } catch (_) { continue }
        const handler = handlers[request.type]
        Promise.resolve()
          .then(() => (handler ? handler(request) : { error: 'unknown' }))
          .catch(e => ({ error: e.message }))
          .then(reply => { if (!socket.destroyed) socket.write(JSON.stringify({ id: request.id, ...reply }) + '\n') })
      }
    })
    socket.on('error', () => {})
  })
  server.on('error', e => console.log(`⚠️ remote: ${e.message}`))
  server.listen(file)
  // 終わるときに片付ける
  process.on('exit', () => { try { fs.unlinkSync(file) } catch (_) {} })
  return server
}

module.exports = { startRemote }
