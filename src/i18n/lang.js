// ============================================================
// bot がアプリのチャット欄・ログに出す文の言葉(日本語・English・简体中文・한국어)
//
// 言語はアプリの画面で選んだもの(端末の言語)。画面が ui-lang に書き、bot はそれを読む
// (動いている bot も、2秒以内に切り替わる)。ui-lang がなければ BOT_LANG、それもなければ日本語。
// L('キー', { 差し込む値 })
// ============================================================

const fs = require('fs')
const path = require('path')

const LANG_FILE = require('../paths').root('ui-lang')
const SUPPORTED = ['ja', 'en', 'zh', 'ko']

const WORDS = {
  ja: {
    "musicPrepare": "🎵 「{name}」の準備: まわりの音ブロック {n}個の高さを調べる", "musicTune": "🎵 音ブロック {n}個の高さを合わせる(右クリック {clicks}回)", "musicStart": "🎵 演奏する: 「{name}」(約{sec}秒・鳴らせる音 {playable}/{total})", "musicDone": "🎵 「{name}」を弾き終わった", "musicStopped": "🎵 「{name}」をやめた", "musicList": "🎵 曲 {n}個: {list}", "musicNoSongs": "🎵 曲がまだありません(アプリの「🎵 演奏」で音楽ファイルを読み込んでください)", "musicIdle": "🎵 今は演奏していません", "musicNoSong": "🎵 「{name}」という曲はありません(!cmd music list で一覧)", "musicStatus": "🎵 手の届く音ブロック: {n}個・今: {job}(!cmd music list / play 曲名 [速さ] / prepare 曲名 / stop)", "musicCannot.notSpawned": "🎵 まだサーバーに入っていません", "musicCannot.creative": "🎵 クリエイティブでは叩くと音ブロックが壊れるので、弾けません(サバイバルにしてください)", "musicCannot.adventure": "🎵 アドベンチャーでは叩いても音ブロックが鳴らないので、弾けません(サバイバルにしてください)", "musicCannot.noBlocks": "🎵 手の届く所(5ブロック以内)に音ブロックがありません。音ブロックのそばに bot を連れてきてください(!来て)", "musicEnd.prepared": "🎵 「{name}」の準備ができた(使う高さ {pitches}個・足りない高さ {missing})", "musicEnd.learnTimeout": "🎵 音ブロックの高さを調べられなかった(叩いても音が返ってこない)", "musicEnd.noPitched": "🎵 高さのある音ブロックがない(下が石・砂・ガラス・頭のブロックは打楽器なので、メロディーに使えない)", "musicEnd.tuneFailed": "🎵 音ブロック {wrong}個の高さを合わせられなかった", "musicEnd.creative": "🎵 クリエイティブになったので、演奏をやめた(叩くと壊れる)", "musicEnd.adventure": "🎵 アドベンチャーになったので、演奏をやめた(叩いても鳴らない)", "musicEnd.left": "🎵 サーバーから抜けた・死んだので、演奏をやめた",
    'blocked.hiveAlt': 'Hive に断られた: 「サブ垢が多すぎる」(Hive の決まり。同じ端末・回線で使えるアカウントの数に上限がある。決まりなので、すり抜けはしない)', serverNone: 'このサーバー用の設定はありません(Hive・CubeCraft・Lifeboat で使えます)', serverLobby: 'ロビーに戻る: {cmd}', serverMenuOpen: 'メニューを開く: 「{item}」を使った(管理画面の「🎮 サーバー」にボタンが出ます)', 'serverMenu.noMenuItem': 'メニューを開く道具が手持ちにない(ロビーにいるときに使えます)', 'serverMenu.notSpawned': 'まだサーバーに入っていません', serverNoForm: '開いているメニューがありません(!cmd menu で開く)', serverPicked: 'メニューで「{button}」を選んだ', serverPickNone: 'メニューに「{want}」はない(あるのは {buttons})', serverMenuClosed: 'メニューを閉じた', serverCommands: 'このサーバーのコマンド({n}個): {list}', nothingToWake: '今は待っていません(もう入っているか、つないでいる最中)', behaviorNow: '動き方: {mode}(!mode auto / stop / protect / ghost)', 'behavior.auto': '自由に動く', 'behavior.stay': '止まったまま', 'behavior.ghost': '幽霊(止まったまま・死んだら復活しない)', 'behavior.protect': '守る(ふだんは動かず、近づいてきた敵だけ殴る)', bridgeStatus: 'Discord・AI: Webhook={webhook} Discord={discord}(admin {admins}人) AI={groq} ふつうの発言にも答える={ai}', bridgeUsage: '使い方: !cmd bridge webhook URL / discord トークン チャンネルID / admin ユーザーID|off / groq キー [モデル] / ai on|mention|off / off', bridgeSendFail: 'Discord に送れない: {error}', bridgeAiFail: 'AI が答えられない: {error}', bridgeDiscordReady: 'Discord につないだ({name})', bridgeDiscordRejected: 'Discord に断られた(コード {code}。トークンか、Message Content Intent がオフ)', bridgeFromDiscord: 'Discord の {name} から: {text}', autochatOn: 'チャット: オン(bot がチャットを送る。!cmd autochat off で全部止める)', autochatOff: 'チャット: オフ(bot はチャットを一切送らない。アプリから打った文・loop・オウム返し・/tell なども送らない)', repeatStart: '{n}回続けて打つ({ms}ミリ秒おき): {text}(!cmd stop でやめる)', repeatDone: '{n}回打ち終わった', repeatStopped: '続けて打つのをやめた', wsReady: 'WebSocket: 自分の Minecraft で「/connect 127.0.0.1:{port}」と打つとつながる(つながらなければ、設定の「暗号化された WebSocket を要求する」をオフに)', wsConnected: 'WebSocket: {player} がつながった', wsClosed: 'WebSocket: 切れた', wsFrom: 'WebSocket から: {text}', wsClientOpen: 'bot が WebSocket につないだ({url})。持ち主がゲームのチャットに !cmd … と書くと bot が打つ', wsClientClosed: 'bot の WebSocket が切れた({url})。5秒後につなぎ直す', wsClientFail: 'bot が WebSocket につなげない({url}): {error}', wsClientStatus: 'bot の WebSocket: {url}({state})(!cmd ws connect URL / own / off / on)', wsClientDisabled: 'bot の WebSocket: つながない(!cmd ws on でつなぐ)', wsOn: 'つながっている', wsOff: 'つながっていない', connectVersion: 'バージョン {version} で接続します({note})', connecting: '{host}:{port} に接続中...', rejoin: '入り直す({why})', fromApp: 'アプリから', skinChanged: 'スキンを着替えた(サーバーが受け付けなければ、次に入るときから)', skinNextJoin: 'まだ入っていないので、次に入るときからこのスキンにする',
    disconnected: '切断({reason}) → {sec}秒後に再接続',
    quietChat0: '(チャットがオフなので送らない)', quietHome: '(家ではないサーバーなので言わない)',
    translated: '(翻訳)', invite: '誘い(お知らせ)', shownInChat: 'チャットに出た', command: 'コマンド',
    appError: 'アプリからのチャットでエラー: {error}', slow: 'bot が {sec} 秒止まっていた(重い処理・メモリ不足など。反応が遅れる)',
    fromAppSaid: 'アプリから: {text}',
    toUsage: '使い方: !cmd to 名前 /w メッセージ', noTargets: '送る相手がいない(自分と仲間の bot しかいない)', sendTo: '{n}人に送る: {names}',
    cleared: '自動のコマンド(auto・every・loop・echo・suffix・mention・attack)を全部消した',
    mentionOn: 'ランダムメンション: {sec}秒ごと(例: {sample})(!cmd mention on / 秒 文 / off)', attackOn: '近くの相手を攻撃: する(半径 {radius}・{kinds})(!cmd attack on / 半径 / players / mobs / all / off)', attackOff: '近くの相手を攻撃: しない(殴られたら反撃はする)(!cmd attack on / off)', attackAnimals: '動物', mentionOff: 'ランダムメンション: しない(!cmd mention on / 秒 文 / off)', mentionTooFast: 'mention は{min}秒からです(速すぎるとスパムで蹴られる)',
    suffixOn: '文のあとのランダムな英数字: 付ける({n}文字。例: こんにちは {sample})(!cmd suffix on / 文字数 / off)',
    suffixOff: '文のあとのランダムな英数字: 付けない(!cmd suffix on / 文字数 / off)',
    echoOff: 'オウム返し: しない(!cmd echo on / 名前 / off)', echoNames: 'オウム返し: {names} の発言だけ(!cmd echo on / 名前 / off)',
    echoAll: 'オウム返し: チャットに出たもの全部(!cmd echo on / 名前 / off)',
    loopStopped: '言い続けるのをやめた', loopTooFast: 'loop は{min}秒からです(速すぎるとスパムで蹴られる)',
    loopAdded: '{sec}秒ごとに言い続ける: {text}(やめるときは !cmd stop)', loopUsage: '使い方: !cmd loop 秒 言うこと(例: !cmd loop 30 こんにちは)',
    loopList: '言い続けていること({n}個): {list}', everySec: '{sec}秒ごと {text}',
    autoAdded: '入るたびに打つコマンドに足した: {spec}', autoList: '入るたびに打つコマンド({n}個): {list}',
    everyTooFast: 'every は1分からです(速すぎるとスパムで蹴られる)', everyAdded: '{min}分ごとに打つコマンドに足した: {spec}',
    everyUsage: '使い方: !cmd every 分 /コマンド(例: !cmd every 10 all /w こんにちは)', everyList: 'くり返し打つコマンド({n}個): {list}', everyMin: '{min}分ごと {spec}',
    none: 'なし', notReady: 'まだ起動中なので、入り直せなかった', notSpawned: 'まだサーバーに入っていないので、送れなかった',
    cmdUsage: '使い方: !cmd /コマンド ・ !cmd all|random|to 名前 /w … ・ !cmd auto … ・ !cmd every 分 … ・ !cmd clear',
    unknownCommand: 'わからないコマンドです(!tell !go !stop !let !come !info !pvp)',
    'scan.head': '半径 {radius} の中(bot が見えているのは約 {seen} ブロックまで): {counts}',
    'scan.players': 'プレイヤー {n}人', 'scan.mobs': 'mob {n}匹', 'scan.chests': 'チェストなど {n}個',
    'scan.items': 'アイテム {n}個', 'scan.entities': 'エンティティ {n}個', 'scan.particles': 'パーティクル {n}個', 'scan.kind.item': 'アイテム', 'scan.kind.entity': 'エンティティ', 'scan.kind.particle': 'パーティクル', 'scan.morePlayers': 'ほか {n}人', 'scan.moreKinds': 'ほか {n}種類', 'scan.moreChests': 'ほか {n}個',
    'scan.nearestOf': 'いちばん近い {pos}({d}m)', 'scan.nearest': 'いちばん近い', 'scan.farthest': 'いちばん遠い',
    'scan.kind.player': 'プレイヤー', 'scan.kind.mob': 'mob', 'scan.kind.chest': 'チェストなど', 'scan.took': '({ms}ms で調べた)',
    startedFromPanel: '画面から起動', processEnded: 'プロセスが終わった(終了コード {code})。5秒後に起動し直す',
    'where.lan': 'LAN のワールド', 'where.bds': 'BDS サーバー', 'where.friend': 'フレンドのワールド'
  },
  en: {
    "musicPrepare": "🎵 Preparing \"{name}\": checking the pitch of {n} note blocks nearby", "musicTune": "🎵 Tuning {n} note blocks ({clicks} right-clicks)", "musicStart": "🎵 Playing \"{name}\" (about {sec} s, playable notes {playable}/{total})", "musicDone": "🎵 Finished \"{name}\"", "musicStopped": "🎵 Stopped \"{name}\"", "musicList": "🎵 {n} songs: {list}", "musicNoSongs": "🎵 No songs yet (load a music file in the app's 🎵 Music screen)", "musicIdle": "🎵 Not playing right now", "musicNoSong": "🎵 No song called \"{name}\" (!cmd music list to see them)", "musicStatus": "🎵 Note blocks in reach: {n}, now: {job} (!cmd music list / play NAME [SPEED] / prepare NAME / stop)", "musicCannot.notSpawned": "🎵 Not in the server yet", "musicCannot.creative": "🎵 In creative, hitting a note block breaks it, so the bot cannot play (switch to survival)", "musicCannot.adventure": "🎵 In adventure, hitting a note block does not play it, so the bot cannot play (switch to survival)", "musicCannot.noBlocks": "🎵 No note blocks within reach (5 blocks). Bring the bot next to the note blocks (!come)", "musicEnd.prepared": "🎵 \"{name}\" is ready ({pitches} pitches used, missing: {missing})", "musicEnd.learnTimeout": "🎵 Could not read the note blocks' pitch (no sound came back when hit)", "musicEnd.noPitched": "🎵 No pitched note blocks (blocks on stone, sand, glass or heads are drums and cannot play a melody)", "musicEnd.tuneFailed": "🎵 Could not tune {wrong} note blocks", "musicEnd.creative": "🎵 Switched to creative, so stopped playing (hitting breaks the blocks)", "musicEnd.adventure": "🎵 Switched to adventure, so stopped playing (hitting does not play)", "musicEnd.left": "🎵 Left the server or died, so stopped playing",
    'blocked.hiveAlt': 'Refused by Hive: "Maximum amount of alt accounts exceeded" (Hive limits accounts per device/network. This is their rule, so the bot will not try to get around it)', serverNone: 'No settings for this server (available on Hive, CubeCraft and Lifeboat)', serverLobby: 'Back to lobby: {cmd}', serverMenuOpen: 'Opening the menu with "{item}" (buttons appear under 🎮 Server in the panel)', 'serverMenu.noMenuItem': 'No menu item in the hotbar (use this in the lobby)', 'serverMenu.notSpawned': 'Not in the server yet', serverNoForm: 'No menu is open (!cmd menu to open one)', serverPicked: 'Chose "{button}" in the menu', serverPickNone: 'No "{want}" in the menu (it has {buttons})', serverMenuClosed: 'Closed the menu', serverCommands: 'Commands on this server ({n}): {list}', nothingToWake: 'Not waiting right now (already in or connecting)', behaviorNow: 'Behavior: {mode} (!mode auto / stop / protect / ghost)', 'behavior.auto': 'free (acts on its own)', 'behavior.stay': 'stay still', 'behavior.ghost': 'ghost (stays still, does not respawn after death)', 'behavior.protect': 'protect (stays put, only fights what comes close)', bridgeStatus: 'Discord/AI: webhook={webhook} discord={discord} ({admins} admins) AI={groq} reply to all chat={ai}', bridgeUsage: 'Usage: !cmd bridge webhook URL / discord TOKEN CHANNEL_ID / admin USER_ID|off / groq KEY [MODEL] / ai on|mention|off / off', bridgeSendFail: 'Cannot send to Discord: {error}', bridgeAiFail: 'AI could not answer: {error}', bridgeDiscordReady: 'Connected to Discord ({name})', bridgeDiscordRejected: 'Discord refused (code {code}: bad token or Message Content Intent is off)', bridgeFromDiscord: 'From {name} on Discord: {text}', autochatOn: 'Chat: on (the bot sends chat; !cmd autochat off stops all of it)', autochatOff: 'Chat: off (the bot sends no chat at all, including app messages, loop, echo and /tell)', repeatStart: 'Running {n} times (every {ms} ms): {text} (!cmd stop to stop)', repeatDone: 'Finished {n} times', repeatStopped: 'Stopped repeating', wsReady: 'WebSocket: type "/connect 127.0.0.1:{port}" in your Minecraft to connect (if it fails, turn off "Require Encrypted WebSockets")', wsConnected: 'WebSocket: {player} connected', wsClosed: 'WebSocket: disconnected', wsFrom: 'From WebSocket: {text}', wsClientOpen: 'The bot connected to WebSocket ({url}). When the owner writes !cmd … in game chat, the bot runs it', wsClientClosed: 'The bot WebSocket closed ({url}); reconnecting in 5 s', wsClientFail: 'The bot cannot connect to WebSocket ({url}): {error}', wsClientStatus: 'Bot WebSocket: {url} ({state}) (!cmd ws connect URL / own / off / on)', wsClientDisabled: 'Bot WebSocket: off (!cmd ws on to connect)', wsOn: 'connected', wsOff: 'not connected', connectVersion: 'Connecting with version {version} ({note})', connecting: 'Connecting to {host}:{port}...', rejoin: 'Rejoining ({why})', fromApp: 'from the app', skinChanged: 'Changed skin (if the server does not accept it, it applies from the next join)', skinNextJoin: 'Not in the server yet; the skin applies from the next join',
    disconnected: 'Disconnected ({reason}) → reconnecting in {sec} s',
    quietChat0: '(not sent: chat is off)', quietHome: '(not said: not the home server)',
    translated: '(translated)', invite: 'Invite (notice)', shownInChat: 'Shown in chat', command: 'Command',
    appError: 'Error in chat from the app: {error}', slow: 'The bot was frozen for {sec} s (heavy work or low memory; replies are delayed)',
    fromAppSaid: 'From the app: {text}',
    toUsage: 'Usage: !cmd to NAME /w message', noTargets: 'No one to send to (only me and team bots)', sendTo: 'Sending to {n}: {names}',
    cleared: 'Cleared all auto commands (auto, every, loop, echo, suffix, mention, attack)',
    mentionOn: 'Random mention: every {sec} s (e.g. {sample}) (!cmd mention on / SECONDS text / off)', attackOn: 'Attack nearby: on (radius {radius}, {kinds}) (!cmd attack on / RADIUS / players / mobs / all / off)', attackOff: 'Attack nearby: off (still fights back when hit) (!cmd attack on / off)', attackAnimals: 'animals', mentionOff: 'Random mention: off (!cmd mention on / SECONDS text / off)', mentionTooFast: 'mention needs at least {min} s (too fast gets you kicked for spam)',
    suffixOn: 'Random suffix: on ({n} chars, e.g. hello {sample}) (!cmd suffix on / length / off)',
    suffixOff: 'Random suffix: off (!cmd suffix on / length / off)',
    echoOff: 'Echo: off (!cmd echo on / NAME / off)', echoNames: 'Echo: only {names} (!cmd echo on / NAME / off)',
    echoAll: 'Echo: everything shown in chat (!cmd echo on / NAME / off)',
    loopStopped: 'Stopped all loops', loopTooFast: 'loop needs at least {min} s (too fast gets you kicked for spam)',
    loopAdded: 'Saying every {sec} s: {text} (stop with !cmd stop)', loopUsage: 'Usage: !cmd loop SECONDS text (e.g. !cmd loop 30 hello)',
    loopList: 'Loops ({n}): {list}', everySec: 'every {sec} s {text}',
    autoAdded: 'Added on-join command: {spec}', autoList: 'On-join commands ({n}): {list}',
    everyTooFast: 'every needs at least 1 minute (too fast gets you kicked for spam)', everyAdded: 'Added command every {min} min: {spec}',
    everyUsage: 'Usage: !cmd every MINUTES /command (e.g. !cmd every 10 all /w hello)', everyList: 'Repeating commands ({n}): {list}', everyMin: 'every {min} min {spec}',
    none: 'none', notReady: 'Still starting, could not rejoin', notSpawned: 'Not in the server yet, could not send',
    cmdUsage: 'Usage: !cmd /command · !cmd all|random|to NAME /w … · !cmd auto … · !cmd every MIN … · !cmd clear',
    unknownCommand: 'Unknown command (!tell !go !stop !let !come !info !pvp)',
    'scan.head': 'Within radius {radius} (the bot can see about {seen} blocks): {counts}',
    'scan.players': 'players {n}', 'scan.mobs': 'mobs {n}', 'scan.chests': 'chests etc. {n}',
    'scan.items': 'items {n}', 'scan.entities': 'entities {n}', 'scan.particles': 'particles {n}', 'scan.kind.item': 'item', 'scan.kind.entity': 'entity', 'scan.kind.particle': 'particle', 'scan.morePlayers': '{n} more players', 'scan.moreKinds': '{n} more kinds', 'scan.moreChests': '{n} more',
    'scan.nearestOf': 'nearest {pos} ({d}m)', 'scan.nearest': 'Nearest', 'scan.farthest': 'Farthest',
    'scan.kind.player': 'player', 'scan.kind.mob': 'mob', 'scan.kind.chest': 'chest etc.', 'scan.took': '(scanned in {ms} ms)',
    startedFromPanel: 'started from the app', processEnded: 'Process ended (exit code {code}). Restarting in 5 s',
    'where.lan': 'LAN world', 'where.bds': 'BDS server', 'where.friend': "friend's world"
  },
  zh: {
    "musicPrepare": "🎵 准备「{name}」: 检查附近 {n} 个音符盒的音高", "musicTune": "🎵 调整 {n} 个音符盒的音高(右键 {clicks} 次)", "musicStart": "🎵 开始演奏「{name}」(约 {sec} 秒・可演奏的音 {playable}/{total})", "musicDone": "🎵 「{name}」演奏完毕", "musicStopped": "🎵 已停止「{name}」", "musicList": "🎵 {n} 首曲子: {list}", "musicNoSongs": "🎵 还没有曲子(请在应用的「🎵 演奏」里读取音乐文件)", "musicIdle": "🎵 现在没有在演奏", "musicNoSong": "🎵 没有叫「{name}」的曲子(用 !cmd music list 查看)", "musicStatus": "🎵 够得着的音符盒: {n} 个・现在: {job}(!cmd music list / play 曲名 [速度] / prepare 曲名 / stop)", "musicCannot.notSpawned": "🎵 还没有进入服务器", "musicCannot.creative": "🎵 创造模式下敲音符盒会把它打坏,所以不能演奏(请改为生存模式)", "musicCannot.adventure": "🎵 冒险模式下敲音符盒不会响,所以不能演奏(请改为生存模式)", "musicCannot.noBlocks": "🎵 够得着的地方(5 格以内)没有音符盒。请把机器人带到音符盒旁边(!come)", "musicEnd.prepared": "🎵 「{name}」准备好了(使用 {pitches} 个音高・缺少的音高 {missing})", "musicEnd.learnTimeout": "🎵 无法读取音符盒的音高(敲了也没有声音返回)", "musicEnd.noPitched": "🎵 没有有音高的音符盒(下面是石头・沙子・玻璃・头颅的是打击乐,不能演奏旋律)", "musicEnd.tuneFailed": "🎵 有 {wrong} 个音符盒没能调好音高", "musicEnd.creative": "🎵 变成了创造模式,已停止演奏(敲了会坏)", "musicEnd.adventure": "🎵 变成了冒险模式,已停止演奏(敲了不会响)", "musicEnd.left": "🎵 离开了服务器或死亡,已停止演奏",
    'blocked.hiveAlt': '被 Hive 拒绝:「小号太多」(Hive 规定同一设备・网络可用的账号数有上限。这是规则,所以不会绕过)', serverNone: '没有这个服务器的设置(可用于 Hive・CubeCraft・Lifeboat)', serverLobby: '返回大厅: {cmd}', serverMenuOpen: '打开菜单: 使用了「{item}」(按钮会出现在管理页面的「🎮 服务器」里)', 'serverMenu.noMenuItem': '快捷栏里没有打开菜单的道具(请在大厅使用)', 'serverMenu.notSpawned': '还没有进入服务器', serverNoForm: '没有打开的菜单(用 !cmd menu 打开)', serverPicked: '在菜单中选择了「{button}」', serverPickNone: '菜单里没有「{want}」(有 {buttons})', serverMenuClosed: '已关闭菜单', serverCommands: '这个服务器的命令({n} 个): {list}', nothingToWake: '现在没有在等待(已经进入或正在连接)', behaviorNow: '行动方式: {mode}(!mode auto / stop / protect / ghost)', 'behavior.auto': '自由行动', 'behavior.stay': '保持不动', 'behavior.ghost': '幽灵(保持不动・死后不复活)', 'behavior.protect': '防守(平时不动,只打靠近的敌人)', bridgeStatus: 'Discord・AI: Webhook={webhook} Discord={discord}(管理员 {admins} 人) AI={groq} 回复所有聊天={ai}', bridgeUsage: '用法: !cmd bridge webhook URL / discord 令牌 频道ID / admin 用户ID|off / groq 密钥 [模型] / ai on|mention|off / off', bridgeSendFail: '无法发送到 Discord: {error}', bridgeAiFail: 'AI 无法回答: {error}', bridgeDiscordReady: '已连接 Discord({name})', bridgeDiscordRejected: 'Discord 拒绝了连接(代码 {code}:令牌错误,或未开启 Message Content Intent)', bridgeFromDiscord: '来自 Discord 的 {name}: {text}', autochatOn: '聊天: 开(机器人会发送聊天;!cmd autochat off 全部关闭)', autochatOff: '聊天: 关(机器人完全不发送聊天,包括应用发送的内容、loop、复读和 /tell)', repeatStart: '连续执行 {n} 次(每 {ms} 毫秒): {text}(用 !cmd stop 停止)', repeatDone: '已执行 {n} 次', repeatStopped: '已停止连续执行', wsReady: 'WebSocket: 在你的 Minecraft 中输入「/connect 127.0.0.1:{port}」即可连接(连不上时请关闭「需要加密的 WebSocket」)', wsConnected: 'WebSocket: {player} 已连接', wsClosed: 'WebSocket: 已断开', wsFrom: '来自 WebSocket: {text}', wsClientOpen: '机器人已连接 WebSocket({url})。主人在游戏聊天里写 !cmd … 机器人就会执行', wsClientClosed: '机器人的 WebSocket 断开({url}),5 秒后重连', wsClientFail: '机器人无法连接 WebSocket({url}): {error}', wsClientStatus: '机器人的 WebSocket: {url}({state})(!cmd ws connect URL / own / off / on)', wsClientDisabled: '机器人的 WebSocket: 不连接(!cmd ws on 连接)', wsOn: '已连接', wsOff: '未连接', connectVersion: '使用版本 {version} 连接({note})', connecting: '正在连接 {host}:{port}...', rejoin: '重新加入({why})', fromApp: '来自应用', skinChanged: '已换上皮肤(如果服务器不接受,下次进入时生效)', skinNextJoin: '还没有进入服务器,下次进入时使用这个皮肤',
    disconnected: '已断开({reason})→ {sec} 秒后重连',
    quietChat0: '(未发送:聊天已关闭)', quietHome: '(不说:不是自己的服务器)',
    translated: '(翻译)', invite: '邀请(通知)', shownInChat: '已显示在聊天中', command: '命令',
    appError: '应用聊天出错: {error}', slow: '机器人卡住了 {sec} 秒(处理太重或内存不足,回应会变慢)',
    fromAppSaid: '来自应用: {text}',
    toUsage: '用法: !cmd to 名字 /w 消息', noTargets: '没有可发送的对象(只有自己和队友机器人)', sendTo: '发送给 {n} 人: {names}',
    cleared: '已清除所有自动命令(auto・every・loop・echo・suffix・mention・attack)',
    mentionOn: '随机@: 每 {sec} 秒(例: {sample})(!cmd mention on / 秒 内容 / off)', attackOn: '攻击附近: 开(半径 {radius}・{kinds})(!cmd attack on / 半径 / players / mobs / all / off)', attackOff: '攻击附近: 关(被打时仍会反击)(!cmd attack on / off)', attackAnimals: '动物', mentionOff: '随机@: 关(!cmd mention on / 秒 内容 / off)', mentionTooFast: 'mention 最少 {min} 秒(太快会因刷屏被踢)',
    suffixOn: '随机后缀: 开({n} 个字符,例: 你好 {sample})(!cmd suffix on / 长度 / off)',
    suffixOff: '随机后缀: 关(!cmd suffix on / 长度 / off)',
    echoOff: '复读: 关(!cmd echo on / 名字 / off)', echoNames: '复读: 只复读 {names}(!cmd echo on / 名字 / off)',
    echoAll: '复读: 聊天中出现的一切(!cmd echo on / 名字 / off)',
    loopStopped: '已停止循环发言', loopTooFast: 'loop 最少 {min} 秒(太快会因刷屏被踢)',
    loopAdded: '每 {sec} 秒说: {text}(用 !cmd stop 停止)', loopUsage: '用法: !cmd loop 秒 内容(例: !cmd loop 30 你好)',
    loopList: '循环发言({n} 个): {list}', everySec: '每 {sec} 秒 {text}',
    autoAdded: '已添加进入时执行的命令: {spec}', autoList: '进入时执行的命令({n} 个): {list}',
    everyTooFast: 'every 最少 1 分钟(太快会因刷屏被踢)', everyAdded: '已添加每 {min} 分钟执行的命令: {spec}',
    everyUsage: '用法: !cmd every 分钟 /命令(例: !cmd every 10 all /w 你好)', everyList: '重复命令({n} 个): {list}', everyMin: '每 {min} 分钟 {spec}',
    none: '无', notReady: '还在启动,无法重新加入', notSpawned: '还没进入服务器,无法发送',
    cmdUsage: '用法: !cmd /命令 · !cmd all|random|to 名字 /w … · !cmd auto … · !cmd every 分钟 … · !cmd clear',
    unknownCommand: '未知命令(!tell !go !stop !let !come !info !pvp)',
    'scan.head': '半径 {radius} 内(机器人约能看到 {seen} 格): {counts}',
    'scan.players': '玩家 {n} 人', 'scan.mobs': '生物 {n} 只', 'scan.chests': '箱子等 {n} 个',
    'scan.items': '物品 {n} 个', 'scan.entities': '实体 {n} 个', 'scan.particles': '粒子 {n} 个', 'scan.kind.item': '物品', 'scan.kind.entity': '实体', 'scan.kind.particle': '粒子', 'scan.morePlayers': '另有 {n} 人', 'scan.moreKinds': '另有 {n} 种', 'scan.moreChests': '另有 {n} 个',
    'scan.nearestOf': '最近 {pos}({d}m)', 'scan.nearest': '最近的', 'scan.farthest': '最远的',
    'scan.kind.player': '玩家', 'scan.kind.mob': '生物', 'scan.kind.chest': '箱子等', 'scan.took': '(用时 {ms} ms)',
    startedFromPanel: '从应用启动', processEnded: '进程已结束(退出代码 {code})。5 秒后重新启动',
    'where.lan': '局域网世界', 'where.bds': 'BDS 服务器', 'where.friend': '好友的世界'
  },
  ko: {
    "musicPrepare": "🎵 「{name}」 준비: 주변 소리 블록 {n}개의 음높이를 확인", "musicTune": "🎵 소리 블록 {n}개의 음높이를 맞춤(우클릭 {clicks}번)", "musicStart": "🎵 연주: 「{name}」(약 {sec}초・연주 가능한 음 {playable}/{total})", "musicDone": "🎵 「{name}」 연주를 마침", "musicStopped": "🎵 「{name}」을 멈춤", "musicList": "🎵 곡 {n}개: {list}", "musicNoSongs": "🎵 아직 곡이 없습니다(앱의 「🎵 연주」에서 음악 파일을 불러오세요)", "musicIdle": "🎵 지금은 연주하고 있지 않음", "musicNoSong": "🎵 「{name}」이라는 곡이 없습니다(!cmd music list로 목록 보기)", "musicStatus": "🎵 손이 닿는 소리 블록: {n}개・지금: {job}(!cmd music list / play 곡명 [속도] / prepare 곡명 / stop)", "musicCannot.notSpawned": "🎵 아직 서버에 들어가지 않았습니다", "musicCannot.creative": "🎵 크리에이티브에서는 소리 블록을 치면 부서지므로 연주할 수 없습니다(서바이벌로 바꾸세요)", "musicCannot.adventure": "🎵 모험 모드에서는 소리 블록을 쳐도 소리가 나지 않으므로 연주할 수 없습니다(서바이벌로 바꾸세요)", "musicCannot.noBlocks": "🎵 손이 닿는 곳(5블록 이내)에 소리 블록이 없습니다. 소리 블록 옆으로 봇을 데려오세요(!come)", "musicEnd.prepared": "🎵 「{name}」 준비 완료(쓰는 음높이 {pitches}개・부족한 음높이 {missing})", "musicEnd.learnTimeout": "🎵 소리 블록의 음높이를 확인하지 못함(쳐도 소리가 돌아오지 않음)", "musicEnd.noPitched": "🎵 음높이가 있는 소리 블록이 없음(아래가 돌・모래・유리・머리인 것은 타악기라 멜로디에 못 씀)", "musicEnd.tuneFailed": "🎵 소리 블록 {wrong}개의 음높이를 맞추지 못함", "musicEnd.creative": "🎵 크리에이티브가 되어 연주를 멈춤(치면 부서짐)", "musicEnd.adventure": "🎵 모험 모드가 되어 연주를 멈춤(쳐도 소리가 안 남)", "musicEnd.left": "🎵 서버에서 나갔거나 죽어서 연주를 멈춤",
    'blocked.hiveAlt': 'Hive가 거부함: 「부계정이 너무 많음」(Hive는 같은 기기・회선에서 쓸 수 있는 계정 수에 제한이 있음. 규칙이므로 우회하지 않음)', serverNone: '이 서버용 설정이 없습니다(Hive・CubeCraft・Lifeboat에서 사용 가능)', serverLobby: '로비로 돌아가기: {cmd}', serverMenuOpen: '메뉴 열기: 「{item}」을 사용함(관리 화면의 「🎮 서버」에 버튼이 나옵니다)', 'serverMenu.noMenuItem': '핫바에 메뉴를 여는 도구가 없음(로비에서 사용하세요)', 'serverMenu.notSpawned': '아직 서버에 들어가지 않았습니다', serverNoForm: '열려 있는 메뉴가 없습니다(!cmd menu로 열기)', serverPicked: '메뉴에서 「{button}」을 선택함', serverPickNone: '메뉴에 「{want}」이 없음(있는 것: {buttons})', serverMenuClosed: '메뉴를 닫음', serverCommands: '이 서버의 명령({n}개): {list}', nothingToWake: '지금은 기다리고 있지 않음(이미 들어갔거나 연결 중)', behaviorNow: '행동 방식: {mode}(!mode auto / stop / protect / ghost)', 'behavior.auto': '자유롭게 움직임', 'behavior.stay': '멈춘 채로', 'behavior.ghost': '유령(멈춘 채로・죽으면 부활하지 않음)', 'behavior.protect': '지키기(평소엔 가만히, 다가온 적만 공격)', bridgeStatus: 'Discord・AI: Webhook={webhook} Discord={discord}(관리자 {admins}명) AI={groq} 모든 채팅에 답하기={ai}', bridgeUsage: '사용법: !cmd bridge webhook URL / discord 토큰 채널ID / admin 사용자ID|off / groq 키 [모델] / ai on|mention|off / off', bridgeSendFail: 'Discord로 보낼 수 없음: {error}', bridgeAiFail: 'AI가 답할 수 없음: {error}', bridgeDiscordReady: 'Discord에 연결됨({name})', bridgeDiscordRejected: 'Discord가 거부함(코드 {code}. 토큰이 틀렸거나 Message Content Intent가 꺼짐)', bridgeFromDiscord: 'Discord의 {name}에게서: {text}', autochatOn: '채팅: 켜짐(봇이 채팅을 보냄. !cmd autochat off로 모두 끄기)', autochatOff: '채팅: 꺼짐(봇이 채팅을 전혀 보내지 않음. 앱에서 보낸 글・loop・따라하기・/tell 도 안 보냄)', repeatStart: '{n}번 연속 실행({ms}밀리초마다): {text}(!cmd stop으로 멈추기)', repeatDone: '{n}번 실행 완료', repeatStopped: '연속 실행을 멈췄습니다', wsReady: 'WebSocket: 내 Minecraft에서 「/connect 127.0.0.1:{port}」를 입력하면 연결됨(안 되면 「암호화된 WebSocket 필요」를 끄기)', wsConnected: 'WebSocket: {player} 연결됨', wsClosed: 'WebSocket: 끊김', wsFrom: 'WebSocket에서: {text}', wsClientOpen: '봇이 WebSocket에 연결됨({url}). 주인이 게임 채팅에 !cmd … 를 쓰면 봇이 실행', wsClientClosed: '봇의 WebSocket이 끊김({url}). 5초 후 다시 연결', wsClientFail: '봇이 WebSocket에 연결할 수 없음({url}): {error}', wsClientStatus: '봇의 WebSocket: {url}({state})(!cmd ws connect URL / own / off / on)', wsClientDisabled: '봇의 WebSocket: 연결 안 함(!cmd ws on으로 연결)', wsOn: '연결됨', wsOff: '연결 안 됨', connectVersion: '버전 {version}(으)로 접속합니다({note})', connecting: '{host}:{port}에 접속 중...', rejoin: '재접속({why})', fromApp: '앱에서', skinChanged: '스킨을 바꿨습니다(서버가 받지 않으면 다음 접속부터)', skinNextJoin: '아직 들어가지 않았으므로 다음 접속부터 이 스킨을 씁니다',
    disconnected: '연결 끊김({reason}) → {sec}초 후 재접속',
    quietChat0: '(보내지 않음: 채팅 꺼짐)', quietHome: '(말하지 않음: 내 서버가 아님)',
    translated: '(번역)', invite: '초대(알림)', shownInChat: '채팅에 나옴', command: '명령어',
    appError: '앱 채팅 오류: {error}', slow: '봇이 {sec}초 동안 멈췄습니다(무거운 처리나 메모리 부족. 반응이 늦어짐)',
    fromAppSaid: '앱에서: {text}',
    toUsage: '사용법: !cmd to 이름 /w 메시지', noTargets: '보낼 상대가 없음(나와 팀 봇뿐)', sendTo: '{n}명에게 보냄: {names}',
    cleared: '자동 명령(auto・every・loop・echo・suffix・mention・attack)을 전부 지웠습니다',
    mentionOn: '랜덤 멘션: {sec}초마다(예: {sample})(!cmd mention on / 초 내용 / off)', attackOn: '근처 공격: 켜짐(반경 {radius}・{kinds})(!cmd attack on / 반경 / players / mobs / all / off)', attackOff: '근처 공격: 꺼짐(맞으면 반격은 함)(!cmd attack on / off)', attackAnimals: '동물', mentionOff: '랜덤 멘션: 꺼짐(!cmd mention on / 초 내용 / off)', mentionTooFast: 'mention은 {min}초부터입니다(너무 빠르면 도배로 추방됨)',
    suffixOn: '랜덤 접미사: 켜짐({n}자, 예: 안녕 {sample})(!cmd suffix on / 글자 수 / off)',
    suffixOff: '랜덤 접미사: 꺼짐(!cmd suffix on / 글자 수 / off)',
    echoOff: '따라하기: 꺼짐(!cmd echo on / 이름 / off)', echoNames: '따라하기: {names}의 말만(!cmd echo on / 이름 / off)',
    echoAll: '따라하기: 채팅에 나온 모든 것(!cmd echo on / 이름 / off)',
    loopStopped: '반복 발언을 멈췄습니다', loopTooFast: 'loop는 {min}초부터입니다(너무 빠르면 도배로 추방됨)',
    loopAdded: '{sec}초마다 계속 말함: {text}(멈추려면 !cmd stop)', loopUsage: '사용법: !cmd loop 초 내용(예: !cmd loop 30 안녕)',
    loopList: '반복 발언({n}개): {list}', everySec: '{sec}초마다 {text}',
    autoAdded: '접속 시 명령 추가: {spec}', autoList: '접속 시 명령({n}개): {list}',
    everyTooFast: 'every는 1분부터입니다(너무 빠르면 도배로 추방됨)', everyAdded: '{min}분마다 실행할 명령 추가: {spec}',
    everyUsage: '사용법: !cmd every 분 /명령어(예: !cmd every 10 all /w 안녕)', everyList: '반복 명령({n}개): {list}', everyMin: '{min}분마다 {spec}',
    none: '없음', notReady: '아직 시작 중이라 재접속할 수 없음', notSpawned: '아직 서버에 들어가지 않아 보낼 수 없음',
    cmdUsage: '사용법: !cmd /명령어 · !cmd all|random|to 이름 /w … · !cmd auto … · !cmd every 분 … · !cmd clear',
    unknownCommand: '알 수 없는 명령어(!tell !go !stop !let !come !info !pvp)',
    'scan.head': '반경 {radius} 안(봇이 보이는 범위는 약 {seen}블록): {counts}',
    'scan.players': '플레이어 {n}명', 'scan.mobs': '몹 {n}마리', 'scan.chests': '상자 등 {n}개',
    'scan.items': '아이템 {n}개', 'scan.entities': '엔티티 {n}개', 'scan.particles': '파티클 {n}개', 'scan.kind.item': '아이템', 'scan.kind.entity': '엔티티', 'scan.kind.particle': '파티클', 'scan.morePlayers': '외 {n}명', 'scan.moreKinds': '외 {n}종류', 'scan.moreChests': '외 {n}개',
    'scan.nearestOf': '가장 가까운 {pos}({d}m)', 'scan.nearest': '가장 가까운', 'scan.farthest': '가장 먼',
    'scan.kind.player': '플레이어', 'scan.kind.mob': '몹', 'scan.kind.chest': '상자 등', 'scan.took': '({ms}ms 걸림)',
    startedFromPanel: '앱에서 시작', processEnded: '프로세스가 끝났습니다(종료 코드 {code}). 5초 후 다시 시작',
    'where.lan': 'LAN 월드', 'where.bds': 'BDS 서버', 'where.friend': '친구의 월드'
  }
}

let cached = { lang: null, checkedAt: 0 }
function currentLang() {
  // テストなどで固定する
  if (SUPPORTED.includes(process.env.BOT_LANG_FIXED)) return process.env.BOT_LANG_FIXED
  if (Date.now() - cached.checkedAt < 2000 && cached.lang) return cached.lang
  let lang = null
  try { lang = fs.readFileSync(LANG_FILE, 'utf8').trim() } catch (_) {}
  if (!SUPPORTED.includes(lang)) lang = SUPPORTED.includes(process.env.BOT_LANG) ? process.env.BOT_LANG : 'ja'
  cached = { lang, checkedAt: Date.now() }
  return lang
}

function L(key, vars = {}) {
  const text = WORDS[currentLang()][key] ?? WORDS.ja[key] ?? key
  return text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
}

// 画面から言語が届いた(web.js)
function setLang(lang) {
  if (!SUPPORTED.includes(lang)) return false
  fs.writeFileSync(LANG_FILE, lang)
  cached = { lang, checkedAt: Date.now() }
  return true
}

// 作業の名前(survival の 🧭 の行)。アプリのカードの「今: …」に出すときに訳す
const TASKS = {
  'いらない物を捨てる': { en: 'dropping unneeded items', zh: '丢弃不需要的物品', ko: '필요 없는 물건 버리기' },
  'かまどに戻る': { en: 'going back to the furnace', zh: '回到熔炉', ko: '화로로 돌아가기' },
  'かまどを置く': { en: 'placing a furnace', zh: '放置熔炉', ko: '화로 놓기' },
  'たいまつを置く': { en: 'placing a torch', zh: '放置火把', ko: '횃불 놓기' },
  'エンチャントする': { en: 'enchanting', zh: '附魔', ko: '마법 부여' },
  'エンチャントのために防具を脱ぐ': { en: 'taking off armor to enchant', zh: '为附魔脱下盔甲', ko: '마법 부여를 위해 갑옷 벗기' },
  'エンチャント台を置く': { en: 'placing an enchanting table', zh: '放置附魔台', ko: '마법 부여대 놓기' },
  'サトウキビを刈る': { en: 'harvesting sugar cane', zh: '收割甘蔗', ko: '사탕수수 베기' },
  'スポナーを壊す': { en: 'breaking a spawner', zh: '破坏刷怪笼', ko: '스포너 부수기' },
  'チェストに入れる': { en: 'putting items in a chest', zh: '放进箱子', ko: '상자에 넣기' },
  'チェストに物を返す': { en: 'returning items to a chest', zh: '把物品放回箱子', ko: '상자에 물건 돌려놓기' },
  'チェストの所へ行く': { en: 'going to a chest', zh: '前往箱子', ko: '상자로 가기' },
  'チェストを置きに家へ帰る': { en: 'going home to place a chest', zh: '回家放箱子', ko: '상자를 놓으러 집에 가기' },
  'チェストを置く': { en: 'placing a chest', zh: '放置箱子', ko: '상자 놓기' },
  'チェストを開けて物を取る': { en: 'opening a chest to take items', zh: '打开箱子拿东西', ko: '상자를 열어 물건 꺼내기' },
  'トロッコから物を取る': { en: 'taking items from a minecart', zh: '从矿车拿东西', ko: '광산 수레에서 물건 꺼내기' },
  'ベッドで寝る': { en: 'sleeping in a bed', zh: '在床上睡觉', ko: '침대에서 자기' },
  'ベッドで復活地点を決める': { en: 'setting the spawn point with a bed', zh: '用床设置重生点', ko: '침대로 부활 지점 정하기' },
  'ベッドを置く': { en: 'placing a bed', zh: '放置床', ko: '침대 놓기' },
  'ベッドを置く(復活地点にする)': { en: 'placing a bed (as spawn point)', zh: '放置床(作为重生点)', ko: '침대 놓기(부활 지점으로)' },
  '仲間のそばにいる': { en: 'staying near teammates', zh: '待在队友身边', ko: '동료 곁에 있기' },
  '体力が少ないので穴にこもる': { en: 'low health, hiding in a hole', zh: '生命值低,躲进洞里', ko: '체력이 낮아 구멍에 숨기' },
  '体力が戻るまで隠れ家で待つ': { en: 'waiting in the shelter until health recovers', zh: '在藏身处等待生命恢复', ko: '체력이 회복될 때까지 은신처에서 기다리기' },
  '余った石を捨てる': { en: 'dropping extra stone', zh: '丢弃多余的石头', ko: '남은 돌 버리기' },
  '作業台を置く': { en: 'placing a crafting table', zh: '放置工作台', ko: '작업대 놓기' },
  '家にチェストを置く': { en: 'placing a chest at home', zh: '在家里放箱子', ko: '집에 상자 놓기' },
  '家に帰る': { en: 'going home', zh: '回家', ko: '집에 가기' },
  '家の中で夜を越す': { en: 'spending the night inside the house', zh: '在家里过夜', ko: '집 안에서 밤 보내기' },
  '寝ている': { en: 'sleeping', zh: '睡觉中', ko: '자는 중' },
  '屋根の板材を作る': { en: 'making planks for the roof', zh: '制作屋顶木板', ko: '지붕용 판자 만들기' },
  '敵が多いので穴にこもり続ける': { en: 'too many enemies, staying in the hole', zh: '敌人太多,继续躲在洞里', ko: '적이 많아 구멍에 계속 숨기' },
  '暗くなる前に穴にこもる': { en: 'hiding in a hole before dark', zh: '天黑前躲进洞里', ko: '어두워지기 전에 구멍에 숨기' },
  '木を集める': { en: 'gathering wood', zh: '收集木头', ko: '나무 모으기' },
  '本棚を置く': { en: 'placing a bookshelf', zh: '放置书架', ko: '책장 놓기' },
  '板材を作る': { en: 'making planks', zh: '制作木板', ko: '판자 만들기' },
  '溶岩を埋める': { en: 'covering lava', zh: '填埋岩浆', ko: '용암 메우기' },
  '焼けた物を取り出す': { en: 'taking out smelted items', zh: '取出烧好的东西', ko: '구운 것 꺼내기' },
  '燃料の板材を作る': { en: 'making planks for fuel', zh: '制作燃料木板', ko: '연료용 판자 만들기' },
  '石を集める': { en: 'gathering stone', zh: '收集石头', ko: '돌 모으기' },
  '砥石でエンチャントを落とす': { en: 'removing enchantments with a grindstone', zh: '用砂轮去除附魔', ko: '숫돌로 마법 부여 제거' },
  '砥石を置く': { en: 'placing a grindstone', zh: '放置砂轮', ko: '숫돌 놓기' },
  '穴にこもって体力を戻す': { en: 'recovering health in a hole', zh: '在洞里恢复生命', ko: '구멍에서 체력 회복' },
  '穴にこもって夜を越す': { en: 'spending the night in a hole', zh: '在洞里过夜', ko: '구멍에서 밤 보내기' },
  '経験値ボトルでレベルを上げる': { en: 'leveling up with bottles of enchanting', zh: '用附魔之瓶升级', ko: '경험치 병으로 레벨 올리기' },
  '羊を探す': { en: 'looking for sheep', zh: '寻找羊', ko: '양 찾기' },
  '落とした物を拾いに行く': { en: 'going to pick up dropped items', zh: '去捡掉落的物品', ko: '떨어뜨린 물건 주우러 가기' },
  '落とした物を拾う': { en: 'picking up dropped items', zh: '捡起掉落的物品', ko: '떨어뜨린 물건 줍기' },
  '隠れ家から出る': { en: 'leaving the shelter', zh: '离开藏身处', ko: '은신처에서 나가기' },
  '食べ物を探しに地上へ出る': { en: 'going up to look for food', zh: '到地面上找食物', ko: '음식을 찾으러 지상으로 나가기' },
  '食べ物を探す': { en: 'looking for food', zh: '寻找食物', ko: '음식 찾기' },
}
const TASK_PATTERNS = [
  [/^(.+) に撃たれている$/, { en: 'being shot by {1}', zh: '正被 {1} 射击', ko: '{1}에게 공격받는 중' }],
  [/^(.+) がいる$/, { en: '{1} is nearby', zh: '附近有 {1}', ko: '{1}이(가) 있음' }],
  [/^(.+)を探して掘る$/, { en: 'searching for and mining {1}', zh: '寻找并挖掘 {1}', ko: '{1} 찾아서 캐기' }],
  [/^(.+) を掘る$/, { en: 'mining {1}', zh: '挖掘 {1}', ko: '{1} 캐기' }],
  [/^チェストにしまう\((.+)\)$/, { en: 'storing in a chest ({1})', zh: '放进箱子({1})', ko: '상자에 넣기({1})' }],
  [/^家の中に (.+) を置く$/, { en: 'placing {1} in the house', zh: '在家里放置 {1}', ko: '집 안에 {1} 놓기' }],
  [/^敵に囲まれた\((\d+)体\)$/, { en: 'surrounded by enemies ({1})', zh: '被敌人包围({1} 个)', ko: '적에게 둘러싸임({1}마리)' }],
  [/^空きを作るために (.+) を捨てる$/, { en: 'dropping {1} to make room', zh: '为腾出空间丢弃 {1}', ko: '공간을 만들려고 {1} 버리기' }],
  [/^クリエイティブから (.+) を出す$/, { en: 'taking {1} from creative', zh: '从创造模式取出 {1}', ko: '크리에이티브에서 {1} 꺼내기' }],
]
function translateTask(text) {
  const lang = currentLang()
  if (!text || lang === 'ja') return text
  if (TASKS[text]) return TASKS[text][lang]
  for (const [re, words] of TASK_PATTERNS) {
    const m = re.exec(text)
    if (m) return words[lang].replace(/\{(\d)\}/g, (_, i) => m[i])
  }
  return text
}

module.exports = { L, setLang, currentLang, translateTask, WORDS, SUPPORTED }
