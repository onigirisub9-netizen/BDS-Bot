// 大きな公開サーバーごとの設定(公開版には入っていない)
const { decodeCommands } = require('./command-list')
module.exports = { SERVERS: {}, serverFor: () => null, decodeCommands }
