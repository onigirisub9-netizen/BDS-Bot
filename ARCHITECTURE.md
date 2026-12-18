# 構造

```
bot.js                 bot の入り口(BOT_NAME=名前 node bot.js)→ src/core/bot.js
web.js                 管理画面の入り口(node web.js)→ src/web/server.js
src/
  paths.js             場所の決まり。bot が書くファイル(ログ・記録・設定)は paths.root(…)、配るデータは paths.data(…)
  core/                bot 本体(Minecraft とのやりとり・体の動き・サバイバル)
    bot.js             接続・パケット・戦い・チャット(いちばん大きい)
    bedrock-client.js  接続(raknet / NetherNet / フレンド・Microsoft ログイン)
    world.js physics.js pathfinder.js inventory.js   ワールド・物理・道さがし・持ち物
    survival.js skills.js work.js build.js blueprint.js   サバイバルの作業
    commands.js        ゲームの中の「!来て」などのコマンド
    team.js chatter.js chat-lang.js version.js raknet-compat.js skin.js xbox-friends.js
  app/                 アプリ(管理画面のチャット欄)から bot を動かす部分
    index.js           まとめ役。機能を並べて、bot 本体への差し込み口を作る
    features/          機能を1つずつ(suffix・attack・mention・echo・loop・schedule・rejoin・scan・music など)
    targets.js         送る相手(all / random / to 名前)
    settings.js        bot ごとの設定のファイル
    inbox.js           管理画面からの受け取り口(<名前>.inbox)
    scan.js            まわりの一覧の文
  music/               🎵 演奏(音楽ファイル・MIDI → 音ブロックの曲)
    transcribe.js      PCM から音の高さとタイミングを取り出す(FFT・倍音・叩き始め)
    midi.js            MIDI を読む
    arrange.js         曲の音を、そこにある音ブロックの範囲に入れる・どのブロックで鳴らすか・右クリックで合わせる回数
    songs.js           曲を ROOT/songs/ に保存する(管理画面のサーバーが作り、bot は id で読む)
  i18n/lang.js         bot が出す文の言葉(日本語・English・简体中文・한국어)
  web/
    server.js          管理画面のサーバー(bot の起動・停止、/api/…)
    music-api.js       🎵 演奏の受け口(/api/music/convert で PCM・MIDI から曲を作る・曲の一覧)
    public/            画面(index.html 一覧、chat.html チャット・ログ、i18n.js 画面の言葉)
android/               APK を作る(bash android/build.sh)
test/                  テスト(npm test)
tools/                 道具(chat-logger・duel・watch など)
data/ blueprints/      配るデータ(ブロックの番号表・設計図)
```

## bot 本体と app のつながり

bot 本体(src/core/bot.js)は、app を次の口だけで使う:

| 口 | いつ |
|---|---|
| `app.start()` | 起動したとき(受け取りと1秒ごとの仕事を始める) |
| `app.onSpawn(client)` | サーバーに入ったとき |
| `app.decorateChat(message)` / `app.afterChat(message)` | チャットを送る前・送った後 |
| `app.onIncoming(sender, text)` | チャット・お知らせが届いたとき |
| `app.wantsTarget(entity, category, distance)` / `app.attackReach(distance)` | 狙う相手を決めるとき |
| `app.gameTick()` | 1 tick(0.05秒)ごと、入力を送る直前(🎵 演奏が音ブロックを叩く) |

## 機能を足すとき(例: !cmd ○○)

1. `src/app/features/○○.js` を作る。形はほかの機能と同じ(`commands`・`clear`・`tick`・差し込み口のうち使うものだけ)
2. `src/app/index.js` の `FEATURES` に足す
3. 出す文は `src/i18n/lang.js` に4言語で足す(`npm test` がそろっているか調べる)
4. 画面のボタン・説明は `src/web/public/i18n.js` と `index.html` / `chat.html`
5. `test/app.js` にテストを足す

## bot が書くファイル

すべて `paths.root(…)`(ふつうはいちばん上のフォルダ。`BOT_DATA_DIR` で変えられる。テストは一時フォルダを使う)。

`<名前>.log`・`state-<名前>.json`・`team/`・`auth/`・`songs/`・`bot.conf`・`bots.json`・`<名前>.inbox`・`autocmd-` `repeatcmd-` `loopchat-` `echo-` `suffix-` `mention-` `attack-<名前>.json`・`ui-lang`
