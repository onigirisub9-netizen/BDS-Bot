# BDS Bot

Minecraft 統合版(Bedrock Edition)の bot と、自作サーバーのアプリです。
自作サーバーには、統合版と Java 版の人がいっしょに入れます。アドオン・mod・スクリプトにも対応しています。
すべて JavaScript(Node.js)で書いていて、Android・Windows・Linux・Termux で動きます。

## できること
- **bot:**
  - Microsoft アカウント・LAN・フレンドのワールド・Realms・自分の BDS に入る
  - 歩く・道を探す・掘る・建てる・戦う・サバイバルの作業をこなす
  - ゲームの中のコマンド(`!来て`・`!pvplevel hard @p` など)で動かす
  - 管理画面(`node web.js`)から、いくつもの bot をまとめて動かす
- **自作サーバー(`mcserver/`):**
  - BDS も Java 版のサーバーも使わずに動く
  - 統合版 1.26.60〜1.26.70 と Java 版 26.1・26.3 に対応。Java 版の人への訳は自作で、Geyser は使っていない
  - モブ 88 種類(Java 版に合わせた考え方と動き方・道探し)、空腹、戦い、チェスト、作業台
  - 統合版のアドオン(`.mcpack`・`.mcaddon`)、Script API、`.js` プラグイン
  - BDS と同じ「動きの予測で見張るずる対策」
- **ほかの自作サーバー:** Nukkit・Nukkit-MOT(Java)、PMMP(PHP)
- **アドオン版の bot(`addon/`)**

## ダウンロード
ビルド済みの物は [Releases](../../releases) にあります。

| ファイル | 対象 |
|---|---|
| `bds-bot.apk` | Android(8 以降) |
| `bds-bot-windows.zip` | Windows x64(中の `BDS-Bot.exe` を開く) |
| `bds-bot-linux-x64.tar.gz` / `bds-bot-linux-arm64.tar.gz` | Linux(`./start.sh`) |
| `bds-bot-termux.tar.gz` | Termux |

## ソースから動かす
Node.js 20 以降が要ります。

```sh
npm ci
node web.js                     # 管理画面(http://127.0.0.1:8080)
BOT_NAME=Bot node bot.js        # bot を1つだけ動かす
node mcserver                   # 自作サーバー
npm test                        # 試験
```

- 設定の例は `bot.conf.example` にあります。
- 中の作りは [ARCHITECTURE.md](ARCHITECTURE.md) を見てください。
- 配布物の作り方は `android/build.sh`・`windows/build.sh`・`linux/build.sh`・`termux/build.sh` にあります。

## 注意
- Minecraft・Mojang・Microsoft とは関係のない、非公式のツールです。
- 入るサーバーの決まりを守って使ってください。

## ライセンス
MIT License です([LICENSE](LICENSE))。
ほかの人が作った部品とデータは、それぞれのライセンスに従います([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md))。

## 問い合わせ・参加
- 作者: sifkgkgk
- Discord: https://discord.gg/WBUmvwWrtU
- バグの報告・提案は Issues へ、直したコードは Pull Request へどうぞ。
