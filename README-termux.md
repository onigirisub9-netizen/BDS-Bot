# Termux で動かす

Android の [Termux](https://termux.dev/) で、bot の管理画面と自作サーバーを動かす方法です。
アプリ(APK)を入れるほうが簡単なので、Termux を使うのは、自分で中身をいじりたいときだけで大丈夫です。

## 入れる(1回だけ)
[Releases](https://github.com/onigirisub9-netizen/BDS-Bot/releases/latest) から `bds-bot-termux.tar.gz` をダウンロードして、Termux で次を打ちます。

```sh
termux-setup-storage          # はじめてのときだけ(「ダウンロード」を読めるようにする)
cd ~
tar xzf ~/storage/downloads/bds-bot-termux.tar.gz
cd bds-bot
bash setup-termux.sh          # Node.js などの部品を入れる
npm test                      # 全部 ✅ なら正しく入っています
```

新しい版は、前の版の上にそのまま展開して大丈夫です(設定と bot の記録は消えません)。

## 動かす
```sh
./web-start.sh                # 管理画面を裏で起動 → ブラウザで http://127.0.0.1:8080
node mcserver                 # 自作サーバーだけを動かす(Ctrl+C で止める)
BOT_NAME=Bot node bot.js      # bot を1つだけ、画面なしで動かす(設定は bot.conf)
```

- スリープで止まらないように、Termux の通知の「Acquire wakelock」を押すか、`termux-wake-lock` を打ってください。
- 管理画面は、この端末の中からしか開けません。同じ Wi-Fi のほかの端末から開くときは、管理画面の「📱 ほかの端末から使う」でパスワードを付けてください。
- bot 1人あたり、メモリを 200MB くらい使います。

## 入れる Minecraft の版
- bot: 統合版 1.16.201〜1.26.70(サーバーに版を聞いて自動で合わせます)。`bot.conf` に `MC_VERSION=1.21.130` のように書くと固定できます。
- 自作サーバー: 統合版 1.26.60〜1.26.70、Java 版 26.1・26.3。

## 自分の BDS に入れるとき
BDS の `server.properties` を次のようにしてください。
- `online-mode=false`(アカウントなしの bot を入れるとき)
- `allow-list=false`
- `transport=raknet`(新しい BDS は最初 `nethernet` で、アカウントなしの bot は入れません)

## ゲームの中のコマンド
持ち主がチャットで `!help` と打つと、使えるコマンドの一覧が出ます(`!come`・`!stop`・`!pvp 名前`・`!pvplevel hard @p` など)。
