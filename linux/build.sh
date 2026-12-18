#!/usr/bin/env bash
# bot を Linux 用(node を同梱した tar.gz)にする: bash linux/build.sh [出力先フォルダ]
# x64 と arm64 の2つを作る。中の ./start.sh で管理画面が動き、画面のある PC ならブラウザで開く
# 本物の RakNet(raknet-native)の部品は x64 だけ(arm64 は JavaScript 版の RakNet で動く)
# 必要: node、curl、tar、xz、sha256sum
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
B=$ROOT/linux/build
OUTDIR=${1:-/storage/emulated/0/Download}
NODE_VERSION=$(node -v)
CACHE=${NODE_CACHE:-$HOME/.cache/bds-bot}
VERSION=${VERSION_NAME:-$(date +%Y.%m.%d)}

rm -rf "$B"; mkdir -p "$B" "$CACHE"
# 自作 Nukkit・Nukkit-MOT(Java)の jar を先に作る(javac があれば。なければ、使う人の所で作る)
if command -v javac >/dev/null; then bash servers/nukkit/build.sh >/dev/null && echo "自作 Nukkit の jar を作りました"; fi
SUMS=$(curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt")

for ARCH in x64 arm64; do
  echo "[$ARCH] bot のファイルを集める"
  A=$B/$ARCH/BDS-Bot
  mkdir -p "$A/app"
  git ls-files -z | grep -zv '^\(android\|windows\|linux\|ios\|state-backup\)/\|^state-[^/]*\.json$' | xargs -0 -I{} cp --parents {} "$A/app/"
  mkdir -p "$A/app/node_modules" && cp -a node_modules/. "$A/app/node_modules/" # (リンクでも中身を写す)
  KEEP=linux; [ "$ARCH" = x64 ] || KEEP=none
  PRUNE_KEEP_RAKNET=$KEEP node android/prune.js "$A/app/node_modules" >/dev/null
  find "$A/app" -type l -exec sh -c 'cp -rL --remove-destination "$(readlink -f "$1")" "$1"' _ {} \; 2>/dev/null || true

  echo "[$ARCH] node の Linux 版($NODE_VERSION。公式のチェックサムと比べる)"
  NAME=node-$NODE_VERSION-linux-$ARCH
  TXZ=$CACHE/$NAME.tar.xz
  [ -s "$TXZ" ] || curl -fL -o "$TXZ" "https://nodejs.org/dist/$NODE_VERSION/$NAME.tar.xz"
  WANT=$(echo "$SUMS" | grep "  $NAME.tar.xz$" | cut -c1-64)
  GOT=$(sha256sum "$TXZ" | cut -c1-64)
  [ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "  node のチェックサムが合わない(want=$WANT got=$GOT)"; exit 1; }
  mkdir -p "$A/node"
  tar -xJf "$TXZ" -C "$A/node" --strip-components=2 "$NAME/bin/node"
  echo "$VERSION" > "$A/app/version.txt"
  if [ -f servers/nukkit/build/bds-nukkit.jar ]; then mkdir -p "$A/app/servers/nukkit/build" && cp servers/nukkit/build/bds-nukkit.jar servers/nukkit/build/bds-nukkit-mot.jar "$A/app/servers/nukkit/build/"; fi
  echo "[$ARCH] 自作 Nukkit 用の小さい Java(runtime/java。PHP は入れない: 自作 PMMP には apt install php-cli)"
  JARCH=x64; [ "$ARCH" = arm64 ] && JARCH=aarch64
  bash tools/runtime.sh java linux $JARCH "$A/runtime/java"
  node tools/strip-app.js "$A/app" # (ソース・試験・道具は入れない)
  [ -n "${NO_OBFUSCATE:-}" ] || node tools/obfuscate.js "$A/app"
  node tools/licenses.js "$A/THIRD_PARTY_LICENSES.txt" >/dev/null; cp LICENSE THIRD_PARTY_NOTICES.md "$A/"

  cat > "$A/start.sh" <<'RUN'
#!/bin/sh
# BDS Bot を動かす。止めるときは Ctrl+C(bot も止まる)
# 環境変数: WEB_PORT(管理画面のポート。既定 8080)・WEB_HOST(ほかの機械から開くなら 0.0.0.0)・OPEN_BROWSER=0(ブラウザを開かない)
DIR=$(cd "$(dirname "$0")" && pwd)
DATA=${BOT_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/BDS-Bot}
mkdir -p "$DATA"
cd "$DIR/app"
export BOT_DATA_DIR="$DATA" OPEN_BROWSER="${OPEN_BROWSER:-1}"
echo "ログ・設定: $DATA"
exec "$DIR/node/node" web.js
RUN
  chmod +x "$A/start.sh" "$A/node/node"
  cat > "$A/はじめに.txt" <<TXT
BDS Bot(Linux $ARCH 版 $VERSION)

  ./start.sh

で管理画面が動きます。画面のある PC ならブラウザで http://127.0.0.1:8080 が開きます。
止めるときは Ctrl+C(bot も止まります)。前に動いていた bot は、次に動かしたとき自動で入り直します。
ログや設定は ~/.local/share/BDS-Bot に書かれます(新しい版にしても残ります)。
サーバーなど画面のない機械で、ほかの機械から開くときは:  WEB_HOST=0.0.0.0 ./start.sh
ポートを変えるときは:  WEB_PORT=8081 ./start.sh

node/node は Node.js 公式($NODE_VERSION)のものを、そのまま入れています(ほかに入れる物はありません)。
$( [ "$ARCH" = x64 ] && echo "通信は本物の RakNet(raknet-native)を使います。" || echo "arm64 版は通信に JavaScript 版の RakNet を使います(大きな公開サーバーには入りにくいことがあります)。" )
TXT
  OUT=$OUTDIR/bds-bot-linux-$ARCH.tar.gz
  rm -f "$OUT"
  tar -czf "$OUT" -C "$B/$ARCH" BDS-Bot
  ls -la "$OUT"
done
