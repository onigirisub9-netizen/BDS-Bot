// ============================================================
// Bedrock Crystal PvP (CPvP) Bot 専用ランチャー
//
// アドオンではなく本物の Bedrock プレイヤー(bedrock-protocol)として接続し、
// 黒曜石設置・エンドクリスタル設置/起爆・サラウンド・オフハンドトーテム即補充を
// 自動で行います。
//
// 使い方:
//   HOST=127.0.0.1 PORT=19132 BOT_NAME=CpvpBot node cpvp.js
//   HOST=play.example.com PORT=19132 AUTH=microsoft BOT_NAME=MyBot node cpvp.js
// ============================================================

process.env.CPVP ??= '1'
process.env.SURVIVAL ??= '0'
process.env.BEHAVIOR ??= 'auto'
process.env.RETALIATE ??= '1'

require('./src/core/bot')
