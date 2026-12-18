#!/usr/bin/env bash
# bot を Windows のアプリ(BDS-Bot.exe を入れた zip)にする: bash windows/build.sh [出力先.zip]
# Electron は使わない(Chromium 同梱で重く、非力な PC や Winlator のような所では
# 仮想メモリを確保できずに落ちた)。Linux 版(linux/build.sh)と同じ作り:
# 公式の node.exe をそのまま入れて、小さいネイティブの起動役(windows/launcher、Win32 API だけ)で動かす。
# 管理画面は、動き出したらふだん使っているブラウザで http://127.0.0.1:8080 を開く(ブラウザを同梱しない)
# 必要: node、curl、unzip、zip、sha256sum、gcc-mingw-w64-x86-64(BDS-Bot.exe を作る)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
W=$ROOT/windows
B=$W/build
OUT=${1:-/storage/emulated/0/Download/bds-bot-windows.zip}
NODE_VERSION=$(node -v)
CACHE=${NODE_WIN_CACHE:-$HOME/.cache/bds-bot}
VERSION=${VERSION_NAME:-$(date +%Y.%m.%d)}

rm -rf "$B"
mkdir -p "$B/BDS-Bot/app" "$CACHE"

echo "[1] bot のファイルを集める(app\\ の下)"
STAGE=$B/BDS-Bot/app
git ls-files -z | grep -zv '^\(android\|windows\|ios\|state-backup\)/\|^state-[^/]*\.json$' | xargs -0 -I{} cp --parents {} "$STAGE/"
mkdir -p "$STAGE/node_modules" && cp -a node_modules/. "$STAGE/node_modules/" # (node_modules がリンクでも、中身を写す。リンクのまま写すと、あとで元の部品を消してしまう)
PRUNE_KEEP_RAKNET=win32 node android/prune.js "$STAGE/node_modules"
find "$STAGE" -type l -exec sh -c 'cp -rL --remove-destination "$(readlink -f "$1")" "$1"' _ {} \; 2>/dev/null || true
echo "$VERSION" > "$STAGE/version.txt"
# 自作 Nukkit・Nukkit-MOT(Java)の jar(javac があれば作って入れる。動かすには、使う PC に Java 17 以上が要る)
if command -v javac >/dev/null && bash servers/nukkit/build.sh >/dev/null; then mkdir -p "$STAGE/servers/nukkit/build" && cp servers/nukkit/build/bds-nukkit.jar servers/nukkit/build/bds-nukkit-mot.jar "$STAGE/servers/nukkit/build/"; fi
node tools/strip-app.js "$STAGE" # (ソース・試験・道具は入れない)
[ -n "${NO_OBFUSCATE:-}" ] || node tools/obfuscate.js "$STAGE"
node tools/licenses.js "$B/BDS-Bot/THIRD_PARTY_LICENSES.txt" >/dev/null; cp LICENSE THIRD_PARTY_NOTICES.md "$B/BDS-Bot/"
echo "[1b] 自作 Nukkit 用の小さい Java と、自作 PMMP 用の PHP(BDS-Bot\\runtime\\ の下。どちらも公式のチェックサムと照らす)"
bash tools/runtime.sh java windows x64 "$B/BDS-Bot/runtime/java"
bash tools/runtime.sh php-windows "$B/BDS-Bot/runtime/php"
# (PHP は VC++ の実行部品を使う。入っていない PC でも動くように、Java に入っている同じ物を写す)
for d in vcruntime140.dll vcruntime140_1.dll msvcp140.dll; do [ -f "$B/BDS-Bot/runtime/java/bin/$d" ] && cp "$B/BDS-Bot/runtime/java/bin/$d" "$B/BDS-Bot/runtime/php/"; done
echo "  $(find "$STAGE" -type f | wc -l) ファイル・$(du -sh "$STAGE" | cut -f1)"

echo "[2] node の Windows 版($NODE_VERSION。公式のチェックサムと比べる)"
ZIP=$CACHE/node-$NODE_VERSION-win-x64.zip
[ -s "$ZIP" ] || curl -fL -o "$ZIP" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip"
WANT=$(curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep "  node-$NODE_VERSION-win-x64.zip$" | cut -c1-64)
GOT=$(sha256sum "$ZIP" | cut -c1-64)
[ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "  node の zip のチェックサムが合わない(want=$WANT got=$GOT)"; exit 1; }
mkdir -p "$B/BDS-Bot/node"
unzip -p "$ZIP" "node-$NODE_VERSION-win-x64/node.exe" > "$B/BDS-Bot/node/node.exe"

echo "[3] 起動用の BDS-Bot.exe(小さいネイティブの起動役。windows/launcher。Electron は使わない)"
command -v x86_64-w64-mingw32-gcc >/dev/null || { echo "  x86_64-w64-mingw32-gcc がありません(apt install gcc-mingw-w64-x86-64)"; exit 1; }
RC=$(mktemp -d)
x86_64-w64-mingw32-windres "$W/launcher/app.rc" -O coff -o "$RC/app.res.o" --include-dir "$W/launcher"
x86_64-w64-mingw32-gcc -O2 -o "$B/BDS-Bot/BDS-Bot.exe" "$W/launcher/main.c" "$RC/app.res.o" -mconsole
rm -rf "$RC"
echo "  $(du -sh "$B/BDS-Bot" | cut -f1)"

echo "[4] はじめに.txt"
cat > "$B/BDS-Bot/はじめに.txt" <<TXT
BDS Bot(Windows 版 $VERSION)

BDS-Bot.exe をダブルクリックすると、黒い窓(コンソール)が開いて bot が動き出し、
ふだん使っているブラウザで管理画面(http://127.0.0.1:8080)が自動で開きます。
ブラウザは同梱していません(お手持ちの物をそのまま使うので、容量も軽くなります)。

止めるときは、黒い窓を閉じてください(bot も一緒に止まります)。
前に動いていた bot は、次に開いたとき自動で入り直します。
ログや設定は %LOCALAPPDATA%\BDS-Bot\data に書かれます(新しい版にしても残ります)。
新しい版にするときは、このフォルダごと入れ替えてください。

node\node.exe は Node.js 公式($NODE_VERSION)のものを、そのまま入れています。
CubeCraft などの大きな公開サーバーに入るには、Microsoft の「Visual C++ 再頒布可能パッケージ(x64)」が要ります。
多くの PC には入っています。ログに「本物の RakNet を読めなかった」と出たら、https://aka.ms/vs/17/release/vc_redist.x64.exe を入れてください。
TXT

echo "[5] zip にする"
rm -f "$OUT"
(cd "$B" && zip -qr -9 "$OUT" BDS-Bot)
ls -la "$OUT"
