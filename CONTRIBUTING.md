# 参加のしかた / Contributing

BDS Bot に参加してくれてありがとうございます。/ Thanks for helping out!

## はじめに / Getting started
```sh
git clone https://github.com/onigirisub9-netizen/BDS-Bot.git
cd BDS-Bot
npm ci
npm test
```
Node.js 20 以降が要ります。iOS 版は nodejs-mobile(Node 18)で動くので、Node 18 で動かない新しい書き方は使わないでください。
Node.js 20+ is required. The iOS app runs on Node 18, so please avoid syntax that Node 18 cannot run.

## 場所 / Where things are
[ARCHITECTURE.md](ARCHITECTURE.md) に、フォルダごとの役目があります。/ See ARCHITECTURE.md for the layout.
- `src/core/`: bot 本体 / the bot
- `src/web/`: 管理画面 / web panel(画面の並べ方は `src/web/public/adaptive.js`)
- `mcserver/`: 自作サーバー / own server(Java 版との訳は `mcserver/src/java/`)
- `servers/`: 自作 Nukkit・Nukkit-MOT・PMMP
- `addon/`: アドオン版の bot
- `android/` `ios/` `windows/` `linux/` `termux/`: 配布物の作り方 / packaging

## 試験 / Tests
- `npm test`: ふだんの試験(ネットにつながなくても動く)/ offline tests
- `npm run test:mcserver`・`test:java263`・`test:movement`・`test:crossplay`: 自作サーバーに bot を入れる試験 / live tests against mcserver
Pull Request では CI が同じ試験を動かします。/ CI runs these on every pull request.

## 書き方 / Style
- 画面とログの文は、やさしい日本語で書いて、`src/web/public/i18n.js`・`src/i18n/lang.js` に英語・中国語・韓国語も足してください。
  User-facing text lives in i18n files (ja / en / zh / ko).
- 1つの Pull Request には、1つの変更だけを入れてください。/ One change per pull request.

## 受け付けない物 / What we do not accept
公開サーバーの決まりに反する使い方(チート・ずるの見張りのすり抜け・アイテムの増殖・荒らし)のための変更。
Anything aimed at breaking public servers' rules: cheats, anti-cheat bypasses, duping, griefing.

## ライセンス / License
送ったコードは MIT License で公開されます。/ Contributions are released under the MIT License.
