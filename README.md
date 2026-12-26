# BDS Bot

[![CI](https://github.com/onigirisub9-netizen/BDS-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/onigirisub9-netizen/BDS-Bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/onigirisub9-netizen/BDS-Bot)](https://github.com/onigirisub9-netizen/BDS-Bot/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-参加-5865F2?logo=discord&logoColor=white)](https://discord.gg/jkxAbYFhUh)

[English](README.en.md) | 日本語

🌐 **サイト:** https://onigirisub9-netizen.github.io/BDS-Bot/ (ダウンロード・リクエスト・バグ報告・コメント)

Minecraft 統合版(Bedrock Edition)の **bot** と、**自作サーバー** のアプリです。
自作サーバーには、統合版と Java 版の人がいっしょに入れます。アドオン・mod・スクリプトにも対応しています。
すべて JavaScript(Node.js)で書いていて、Android・iPhone・iPad・Mac・Windows・Linux・Termux で動きます。

<p align="center">
  <img src=".github/images/iphone.png" alt="iPhone" height="420">
  <img src=".github/images/ipad.png" alt="iPad" height="420">
</p>
<p align="center"><img src=".github/images/mac-server.png" alt="自作サーバー(Mac・ダーク)" width="820"></p>

## できること
### bot
- Microsoft アカウント・LAN のワールド・フレンドのワールド・Realms・自分の BDS に入る
- 歩く・道を探す・掘る・建てる・戦う・サバイバルの作業をこなす
- ゲームの中のコマンドで動かす(`!come`・`!pvp 名前`・`!pvplevel hard @p` など)
- 形でまとめて建てる: `!shape sphere glass 5 hollow`(直線・壁・床・直方体・円・円柱・球・ドーム・ピラミッド・円錐・坂。材料はサバイバルなら持ち物から、クリエイティブなら出して使う)
  - ブロックを混ぜる `stone,andesite*2`・同じ形を並べる `x3`(`x3up` で上へ・`x3front` で前へ・`gap2` で間)・反対側にも `mirror`・最後に建てた形を元に戻す `!shape undo`
- 物を手に入れる: `!get 鉄のツルハシ`・`!get bucket 2`。木を切る → 石を掘る → 鉄を焼く → 作る、の順番を bot が自分で考えます(作り方が分かる物は約 420 種類)
- 動き方が「自由」(`!mode auto`)なら、鉄の装備がそろったあと、次に要る物(水バケツ・弓矢・火打石と打ち金)を自分で決めてそろえます
- 高い所から落ちたら、水バケツで着地して、水をすくい直します(水バケツを持っているとき)
- 管理画面から、いくつもの bot をまとめて動かす。日本語・English・简体中文・한국어
- 🛡️ ファイル保護(管理画面の「🛡️ ファイル保護」): 端末の中だけで、ファイルを暗号化(AES-256-GCM)・JavaScript / Python を元にもどせる形で難読化・JSON を詰める・ZIP の中の指定ファイルを保護。自作の玄盾(AegisGuard)を組み込み

### 自作サーバー(`mcserver/`)
- BDS も Java 版のサーバーも使わずに、一から書いたサーバー
- 統合版 1.26.60〜1.26.70 と Java 版 26.1・26.3 の人が同じワールドで遊べる(Java 版への訳は自作)
- モブ 88 種類(Java 版に合わせた考え方・道探し)・空腹と食べ物・戦い・チェスト・作業台
- 統合版のアドオン(`.mcpack`・`.mcaddon`)・Script API・`.js` プラグイン
- BDS と同じ「動きの予測で見張るずる対策」
- ワールドのバックアップ(今すぐ・1日1回自動)と「戻す」、落ちたときの理由の説明と自動の起動し直し
- Android では、bot やサーバーが動いている間、本体が熱いとき・電池が少ないときに通知

### ☕ Java 版サーバー(本物。管理画面の「☕ Java 版サーバー」)
- バニラ・Paper・Fabric・Quilt・Forge・NeoForge の本物のサーバーを、スマホ(Android)や PC から入れて動かす。Minecraft 1.18 以降の正式版
- MOD(Paper はプラグイン)の .jar を入れる・オン/オフ・消す。前提 MOD が足りない・版やローダーが合わない MOD を知らせる
- ワールドをいくつも持てる・コンソール(よく使うコマンドを選べる)・参加中の人・server.properties の設定・毎日のバックアップと「戻す」
- 落ちたら理由(MOD が合わない・ポート・メモリ)を出して、10秒後に起動し直す(10分に3回まで。起動の途中で MOD のせいで落ちたときはしない)
- Android では Termux の Java を、PocketCube Server と同じやり方(`/system/bin/linker64` で起動)で動かします。Java とサーバー本体は、初めて準備するときに公式の配布元からダウンロードします(数百MB)。PC では入っている Java を使います
- Minecraft の EULA は、使う人が画面で読んで自分でチェックします(アプリが代わりに同意することはありません)
- 遊ぶ側(PC)には、正規に買った Minecraft: Java Edition と、同じ MOD が要ります
- 🌐 家の外から(playit.gg): ルーターの設定なしで、家の外の友達も入れます。「準備する」で playit のエージェントを入れ、「アカウントと連携する」で開く playit.gg のページで、ご自身でログインして承認します。playit.gg のページで「Minecraft Java」のトンネル(ローカルのポート 25565)を作ると、アドレスが画面に出ます。「サーバーの起動と一緒に公開する」もできます(PocketCube Server と同じやり方)

### そのほか
- 自作 Nukkit・Nukkit-MOT(Java)・PMMP(PHP)
- アドオン版の bot(`addon/`)

### 画面は端末に合わせて自動で変わる
| 端末 | 並べ方 |
|---|---|
| iPhone・Android | 1列・下に切りかえ |
| 折りたたみ(開いたとき)・iPad の分割 | 2列・左に細い切りかえ |
| iPad・Mac・PC | 左に切りかえ、真ん中に bot、右にほかの項目。Mac は `⌘1`・`⌘2` で切りかえ |

## ダウンロード
[Releases](https://github.com/onigirisub9-netizen/BDS-Bot/releases/latest) から選んでください。

| ファイル | 対象 | 入れ方 |
|---|---|---|
| `bds-bot.apk` | Android 8 以降 | 開いて入れる(「提供元不明のアプリ」を許可) |
| `bds-bot.ipa` | iPhone・iPad(iOS 14 以降) | 署名なし。ESign・Sideloadly などで署名して入れる(Mac には入りません。Mac は下の `BDS-Bot.command`) |
| (ソース) | Mac | クローンして `BDS-Bot.command` をダブルクリック(下の「Mac で動かす」) |
| `bds-bot-windows.zip` | Windows 10/11 x64 | 展開して `BDS-Bot.exe` |
| `bds-bot-linux-x64.tar.gz`・`bds-bot-linux-arm64.tar.gz` | Linux | 展開して `./start.sh` |
| `bds-bot-termux.tar.gz` | Android の Termux | [README-termux.md](README-termux.md) |
| `SHA256SUMS.txt` | 照らし合わせ | `sha256sum -c SHA256SUMS.txt` |

## はじめての使い方
1. アプリを開くと管理画面が出ます(PC は http://127.0.0.1:8080)。
2. 「bot を追加」で名前と行き先(LAN のワールド・サーバーのアドレスなど)を選んで「追加」。
3. bot の「起動」を押す。はじめてのときは Microsoft のログイン用のコードが出るので、microsoft.com/link で入れます(bot 用に別のアカウントがおすすめ)。
4. 自作サーバーは「🖥️ サーバー」から ▶ 起動。統合版は「サーバー」タブにこの端末の IP とポート 19132、Java 版は IP:25565 で入れます。

## ソースから動かす
Node.js 20 以降が要ります。

```sh
git clone https://github.com/onigirisub9-netizen/BDS-Bot.git
cd BDS-Bot
npm ci
node web.js                     # 管理画面(http://127.0.0.1:8080)
BOT_NAME=Bot node bot.js        # bot を1つだけ動かす
node mcserver                   # 自作サーバー
npm test                        # 試験
```

### Mac で動かす
iPhone/iPad 用の `.ipa` は Mac には入りません(署名なし＋iOS 専用のため、「整合性を検証できません」で止まります)。Mac はパソコンなので、上のソースをそのまま動かすのが確実です。かんたんにするため `BDS-Bot.command` を同梱しています:

```sh
brew install node git   # まだ入れていなければ
git clone https://github.com/onigirisub9-netizen/BDS-Bot.git
cd BDS-Bot
```

あとは Finder で `BDS-Bot.command` を**ダブルクリック**するだけ(初回だけ依存を入れて、ブラウザで http://127.0.0.1:8080 を自動で開きます)。止めるときは開いたターミナルで `Control+C`。

- 設定の例: `bot.conf.example`
- 中の作り: [ARCHITECTURE.md](ARCHITECTURE.md)
- 自作サーバーとプラグインの書き方: [mcserver/README.md](mcserver/README.md)
- 配布物の作り方: `android/build.sh`・`windows/build.sh`・`linux/build.sh`・`termux/build.sh`、まとめて `tools/release.sh`。IPA は GitHub Actions(`.github/workflows/ios.yml`)

## 参加・問い合わせ
- バグ・提案: [Issues](https://github.com/onigirisub9-netizen/BDS-Bot/issues)
- 直したコード: Pull Request([CONTRIBUTING.md](CONTRIBUTING.md))
- セキュリティの問題: [SECURITY.md](SECURITY.md)
- Discord: https://discord.gg/jkxAbYFhUh
- YouTube: https://youtube.com/@bzmwy_233
- 作者: bzmwy_233

## 注意
- Minecraft・Mojang・Microsoft とは関係のない、非公式のツールです。
- 入るサーバーの決まりを守って使ってください。公開サーバーで決まりに反する使い方をすると、BAN されることがあります。

## ライセンス
MIT License([LICENSE](LICENSE))。ほかの人が作った部品とデータは、それぞれのライセンスに従います([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md))。
