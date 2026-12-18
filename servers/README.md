# 自作のサーバー(BDS を使わない)

どれも一から書いた、統合版(Bedrock)のサーバーです。26.66(1.26.60〜1.26.66 / プロトコル 2225)に対応しています。
管理画面の「🖥️ 自作サーバー」の「サーバーの種類」で選んで、起動・停止・コマンドを扱えます。

| 種類 | 言葉 | 場所 | 特長 | プラグイン |
|---|---|---|---|---|
| 自作サーバー | JavaScript | `mcserver/` | Java 版(26.1)の人もいっしょに入れる・LAN の「フレンド」タブ | JavaScript(`plugins/*.js`) |
| 自作 Nukkit | Java | `servers/nukkit/`(`bds-nukkit.jar`) | Nukkit と同じ書き方のプラグイン | `.jar`(`plugin.yml` + `PluginBase`) |
| 自作 Nukkit-MOT | Java | 同じ(`bds-nukkit-mot.jar`) | 1.21.90〜26.66 の15個の版の統合版から入れる | 自作 Nukkit と同じ |
| 自作 PMMP | PHP | `servers/pmmp/` | PMMP と同じ書き方のプラグイン | `plugin.yml` + `src/`(`pocketmine\\...` の名前でも書ける) |

## 3つ(Java・PHP)の作り

- 通信: RakNet(UDP)、まとめ・圧縮(deflate)・暗号(ECDH P-384 → AES-256-CTR)・ログインの読み取りを、それぞれの言葉で一から書いた
- パケット: 通信の形の定義書(protocol.json)を読んで、どのパケットでも読み書きする小さな仕組みを書いた。
  bedrock-protocol と 1 バイトも違わずに一致することを確かめてある(`test/`)
- ゲーム: 地形(自作サーバーと同じ作り方。同じシードなら 3 つとも同じ地形)・保存・ブロック・持ち物(作業台・チェスト)・
  サバイバル(落ちた物を拾う・落下・PvP・死んで起き上がる)・コマンド
- 表のデータ: `mcserver/data/1.26.60/`(アイテム・レシピ・バイオームなど。BDS が送る表を保存したもの)を 3 つで共通に使う

## 試し方

```sh
bash servers/nukkit/build.sh                                   # jar を作る(javac 17 以上)
LIVE_SERVER=nukkit node test/mcserver-live.js                  # 2 人で入って 17 項目
LIVE_SERVER=nukkit-mot LIVE_VERSION_B=1.21.90 node test/mcserver-live.js   # 違う版の 2 人
LIVE_SERVER=pmmp node test/mcserver-live.js
```

## まだないもの

モブ、空腹、かまど、水の流れ、ネザー、ずるの検査(動き・壊す時間)、Xbox の本人の確認(だれでもアカウントなしの扱い。OP は名前で決まるので、ほかの人も入る所では許可リストを使う)。
