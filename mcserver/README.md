# 自作サーバー(mcserver)

BDS も Java 版のサーバーも使わずに、このフォルダのプログラムだけで動く Minecraft のサーバーです。
**統合版と Java 版の人が、同じワールドでいっしょに遊べます**(訳す部分は自作。Geyser は使っていません)。

- 対応する版: 統合版 1.26.60〜1.26.70、Java 版 26.1・26.3
- 入り方:
  - 統合版: 「サーバー」タブの「サーバーを追加」で、この端末の IP アドレスとポート(既定 19132)。同じ Wi-Fi なら「フレンド」タブの LAN にも出る
  - Java 版: 「マルチプレイ」→「サーバーを追加」で、この端末の IP アドレス:25565
- アカウントなしの bot も入れます(設定の「Xbox にログインした人だけ」「Java は正規のアカウントの人だけ」を切った場合。既定は切ってある)

## Java 版と統合版をつなぐしくみ(自作の Geyser)

ワールドは統合版の形(ブロックの番号はハッシュ)で持っています。
Java 版の人には `src/java/javaplayer.js` が、ほかの人の動き・ブロックの変化・チャット・持ち物などを Java 版のパケットに直して送り、
Java 版の人の操作(歩く・置く・壊す・殴る・チャット・コマンド・持ち物)を統合版の人と同じ処理に渡します。
ブロックとアイテムの番号の対応表だけは GeyserMC/mappings(MIT License)のデータを使っています(`data/java-26.1/`)。

## プラグイン

`mcserver-data/plugins/` に JavaScript を置くと、起動のとき(と `/reload`)に読み込みます。
**1つのプラグインが Java 版の人にも統合版の人にも効きます**。書き方は同じフォルダの README.txt(初めて起動したときに作る)。

```js
module.exports = function (api) {
  api.on('join', player => player.tell('ようこそ ' + player.name + '(' + player.edition + ')'))
  api.command('heal', { desc: '体力を戻す', op: true }, player => player.heal())
  api.on('blockBreak', (player, block, ev) => { if (block.name === 'bedrock') ev.cancel() })
}
```

## 起動

- 管理画面(bot の管理)の右上「🖥️ 自作サーバー」から、設定・起動・停止・コマンド
- コマンドラインなら: `node mcserver`(`--port 19133` `--gamemode creative` `--world test` `--flat` `--op 名前` `--no-lan` `--no-raknet`)
- ワールド・設定・ログは、bot のデータのフォルダの `mcserver-data/` に置きます(`MCSERVER_DATA` で変えられる)

## できること

| | |
|---|---|
| 地形 | ふつう(丘・平原・森・海・砂浜・雪山・地下の鉱石・木)とフラット。シードが同じなら同じ地形 |
| 保存 | 変えたチャンクだけ保存。プレイヤーの場所・持ち物・ゲームモード・体力も保存 |
| ブロック | 壊す・置く(丸太・階段・ハーフ・かまど・たいまつなどの向き)、ドア・トラップドア・フェンスゲートの開け閉め |
| 持ち物 | クリエイティブの一覧、移す・入れかえる・捨てる、作業台(2×2 と 3×3)、チェスト |
| サバイバル | 壊すと物が落ちて、近くを通ると拾う(道具の強さで落ちる物が変わる)、落下ダメージ、PvP、死ぬと持ち物を落とす、リスポーン |
| 人 | 2人以上で互いに見える・動き・手を振る・持っている物、チャット、参加・退出の知らせ |
| コマンド | /help /list /me /tell /seed /spawn /pos /plugins、OP だけ: /gamemode /tp /time /give /clear /kill /setworldspawn /say /kick /op /deop /setblock /save /reload /stop |
| Java 版の人 | 統合版の人と互いに見える・動き・チャット・コマンド・置く・壊す・殴り合い・拾う・死んで起き上がる・クリエイティブの持ち物・サバイバルの持ち物(つまむ・シフト・数字キー・捨てる) |

## まだないもの

モブ(動物・敵)、空腹、かまどで焼く、水や溶岩が流れる、重力で落ちる砂、レッドストーン、ネザーとエンド、天気、
ずる(飛ぶ・速すぎる・一瞬で壊す)の検査。
Java 版の人: 作業台・チェストの画面、持ち物のドラッグ・ダブルクリック、スキン(統合版の人にはふつうの見た目で見える)。

## OP について

OP の一覧に名前があっても、OP になるのは **Xbox で本人と確かめられた人だけ**です。
アカウントなしの人は名前をだれでも名乗れるので、OP にしません(自分しか入らない所なら、設定の「アカウントなしの人も OP にする」で変えられます)。
持ち物の保存も、Xbox の人(XUID)とアカウントなしの人(名前)で分けています。

## しくみ

| ファイル | 中身 |
|---|---|
| `src/server.js` | 受け口(RakNet・NetherNet)、時間、落ちているアイテム、保存 |
| `src/player.js` | 1人分: 入る流れ・チャンクを送る・動き・ブロック・攻撃・チャット |
| `src/inventory.js` | 持ち物の操作(item_stack_request)を確かめて当てはめる |
| `src/world.js` `src/chunk.js` `src/generator.js` | ワールド・チャンクの形・地形を作る |
| `src/registry.js` | ブロックの番号(BDS と同じハッシュ)・アイテム・レシピ |
| `src/commands.js` | コマンド |
| `data/1.26.60/` | アイテム・クリエイティブの一覧・レシピ・バイオームの表(BDS 1.26.66 が送ってくる表を保存したもの) |

通信の入口(暗号・圧縮・ログインの確認)は `bedrock-protocol` を使っています。

テスト: `node test/mcserver.js`(つながずに)・`npm run test:mcserver`(本当につないで2人で試す)・
`npm run test:crossplay -- <mineflayer の入った node_modules>`(Java 版と統合版の2人で試す。mineflayer は配る物に入れない)
