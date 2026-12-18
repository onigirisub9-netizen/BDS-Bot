// ============================================================
// RakNet の受け口(JavaScript 版 jsp-raknet を使うとき)の直し
//   jsp-raknet のサーバーは RakNet の版 10 しか受け付けない。今の Minecraft(と bot)は 11 で来るので、
//   最初の申し込み(OpenConnectionRequest1)の版の1バイトを 10 に読み替えてから渡す(node_modules の中は変えない)
// ============================================================

let patched = false
function patchJspServer() {
  if (patched) return
  patched = true
  try {
    // 相手の住所(InetAddress)が文字にすると全部「[object Object]」になり、bedrock-protocol が2人目以降を
    // 1人目と同じ相手だと思っていた(2人目のデータが1人目に流れ込み、暗号が合わずにサーバーが落ちた)。「IP/ポート」にする
    const InetAddress = require('jsp-raknet/js/utils/InetAddress').default
    InetAddress.prototype.toString = function () { return this.hash }
    const { Server } = require('jsp-raknet')
    // 1人が抜けた・通信が途切れたとき、jsp-raknet はサーバーの受け口ごと閉じていた(listener.close)。
    // サーバー側の接続なら、その人の接続だけを片付けて「切れた」と知らせる
    const { Connection } = require('jsp-raknet/js/Connection')
    const disconnect = Connection.prototype.disconnect
    Connection.prototype.disconnect = function (reason = 'unknown') {
      if (!(this.listener instanceof Server)) return disconnect.call(this, reason)
      if (this.state === 2) return
      this.state = 2
      if (this.listener.connections.get(this.address.hash) === this) this.listener.connections.delete(this.address.hash)
      this.listener.emit('closeConnection', this, reason)
    }
    // (こちらから閉じるとき: bedrock-protocol は conn.close() を呼ぶ。jsp-raknet は相手に「切断」を送るだけで、
    //  接続の一覧に残したままだった。送り終わるのを少し待ってから片付ける)
    const close = Connection.prototype.close
    Connection.prototype.close = function () {
      close.call(this)
      if (this.listener instanceof Server) setTimeout(() => this.disconnect('server close'), 300)
    }
    const original = Server.prototype.handleOpenConnectionRequest1
    Server.prototype.handleOpenConnectionRequest1 = function (buffer, ...rest) {
      // 形: 種類(1) + 決まった16バイト + 版(1) + 埋め草
      if (buffer.length > 17 && buffer[17] === 11) {
        buffer = Buffer.from(buffer)
        buffer[17] = 10
      }
      return original.call(this, buffer, ...rest)
    }
  } catch (e) {
    console.log('⚠️ jsp-raknet を直せませんでした: ' + e.message)
  }
}

module.exports = { patchJspServer }
