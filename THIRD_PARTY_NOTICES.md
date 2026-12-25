# ほかの人が作った部品(Third-party notices)

BDS Bot 自身のコードは MIT です(LICENSE)。次の物は、それぞれのライセンスに従います。

## リポジトリに入っている物

| 場所 | 中身 | 元 | ライセンス |
|---|---|---|---|
| `mcserver/data/java-26.1/` | Java 版と統合版のブロック・アイテムの対応表 | [GeyserMC/mappings](https://github.com/GeyserMC/mappings) | MIT(`LICENSE-GeyserMC-mappings.txt`) |
| `mcserver/data/1.26.60/protocol.json.gz`・`servers/nukkit/data-mot/` | 統合版の通信の形・アイテムの表 | [PrismarineJS/minecraft-data](https://github.com/PrismarineJS/minecraft-data) | MIT |
| `mcserver/data/1.26.60/` のほかの表 | 統合版のサーバーが送る表(アイテム・レシピなど) | Minecraft の中のデータ | Minecraft のデータは Mojang の物です |
| `src/web/aegis/jszip.min.js` | 🛡️ ファイル保護で ZIP を読み書きする部品 | [JSZip](https://stuk.github.io/jszip/) | MIT(`src/web/aegis/JSZIP_LICENSE.txt`) |

## 配布物(Releases)に入っている物

| 物 | 入っている配布物 | ライセンス | ソース |
|---|---|---|---|
| node の部品(bedrock-protocol・minecraft-data・minecraft-protocol・ws など) | 全部 | MIT・ISC・BSD など(配布物の `THIRD_PARTY_LICENSES.txt` に全文) | npm |
| Node.js | APK・Windows・Linux | MIT ほか | https://github.com/nodejs/node |
| Node.js と PHP の Android 用ビルド・ライブラリ(OpenSSL・ICU・zlib・libxml2・oniguruma・libgmp・readline・ncurses・curl・sqlite など) | APK | それぞれのライセンス(OpenSSL: Apache-2.0、PHP: PHP License 3.01、readline: GPL-3.0、libgmp: LGPL-3.0/GPL-2.0、ほか) | [Termux packages](https://github.com/termux/termux-packages)(ビルドの手順と元のソース) |
| PHP(Windows 版) | Windows | PHP License 3.01(`runtime/php/license.txt`) | https://www.php.net/ ・ https://windows.php.net/ |
| OpenJDK(jlink で小さくした物) | Windows・Linux | GPL-2.0 with Classpath Exception(`runtime/java/legal/`) | [Eclipse Temurin](https://adoptium.net/) |
| Microsoft Visual C++ の実行部品(vcruntime140 など) | Windows | Microsoft の再頒布の条件 | OpenJDK に入っている物 |

## ☕ Java 版サーバーが使うときにダウンロードする物

配布物には入っていません。使う人が「準備する」を押したときに、それぞれの公式の配布元から取ります(アカウントは要りません)。それぞれのライセンス・利用規約に従います。

| 物 | 取る所 | ライセンス |
|---|---|---|
| Java(OpenJDK 17・21・25 と要るライブラリ。Android だけ) | Termux のパッケージ置き場(packages-cf.termux.dev) | OpenJDK: GPL-2.0 with Classpath Exception、ほかはそれぞれ |
| バージョンの一覧・バニラのサーバー本体 | Mojang(piston-meta.mojang.com など) | [Minecraft の EULA](https://aka.ms/MinecraftEULA)(使う人が画面で自分で同意する) |
| Forge・NeoForge・Fabric・Quilt・Paper | maven.minecraftforge.net・maven.neoforged.net・meta.fabricmc.net・quiltmc.org・fill.papermc.io | それぞれのライセンス |
| playit.gg のエージェント(🌐 家の外から。使う人が選んだときだけ) | Android: Termux User Repository(tur.kcubeterm.com)・PC: [playit-cloud/playit-agent](https://github.com/playit-cloud/playit-agent) の GitHub のリリース(SHA256 を確かめる) | BSD-2-Clause。playit.gg のサービスは playit.gg の利用規約(アカウントは使う人が自分で作る) |

| 部品 | ライセンス |
|---|---|
| xz-decompress(.deb の中の xz を読む。WebAssembly) | MIT(配布物の `THIRD_PARTY_LICENSES.txt`) |

APK の PHP は、Termux のパッケージをそのまま使っています(変えていません)。GPL・LGPL の部品のソースは、上の Termux packages と、それぞれの元のプロジェクトから手に入ります。

## 考え方を参考にした物

- [AltoClef](https://github.com/gaucho-matrero/altoclef)(MIT): 材料をたどって物を手に入れる(`src/core/getter.js`)。「大きな目的を小さな仕事に分ける」という考え方を参考にしました。コードは入っていません。
- [PocketCube Server](https://github.com/shiroaiasobiba-byte/PocketCubeServer)(MIT・Copyright (c) 2026 しろのAIあそびば): 自作サーバーのバックアップ・落ちた理由の説明・自動の起動し直し・熱と電池の通知(`src/web/mcserver-care.js`・`BotService.java`)は、どんな機能があると助かるかを参考にしました。
  - ☕ Java 版サーバー(`src/web/javaserver/`・`src/web/javaserver-api.js`・`src/web/public/java.html`)は、PocketCube Server の Kotlin のコード(Termux の Java を linker64 で動かす・.deb の展開・版の一覧・インストール・起動と停止・落ちた理由・MOD の相性・playit.gg との連携)の動きを JavaScript に書き直した物です。MIT の表示は `src/web/javaserver/LICENSE-PocketCubeServer.txt` にあります。

Minecraft は Mojang Synergies AB の商標です。
