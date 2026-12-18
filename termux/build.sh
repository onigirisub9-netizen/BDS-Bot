#!/usr/bin/env bash
# Termux 版(bds-bot-termux.tar.gz)を作る: bash termux/build.sh [出力先フォルダ]
#   中身: bot と自作サーバーのファイル(node_modules は入れない。Termux で bash setup-termux.sh が npm ci する)
#   自作 Nukkit・Nukkit-MOT の jar は先に作って入れる(Termux では openjdk-21 で動く)。PHP・Java は setup-termux.sh が pkg で入れる
set -euo pipefail
cd "$(dirname "$0")/.."
OUTDIR=${1:-/storage/emulated/0/Download}
VERSION=${VERSION_NAME:-$(date +%Y.%m.%d)}
B=termux/build
rm -rf "$B"; mkdir -p "$B/bds-bot"
git ls-files -z | grep -zv '^\(android\|windows\|linux\|ios\|termux\|state-backup\)/\|^state-[^/]*\.json$' | xargs -0 -I{} cp --parents {} "$B/bds-bot/"
if command -v javac >/dev/null; then bash servers/nukkit/build.sh >/dev/null; fi
if [ -f servers/nukkit/build/bds-nukkit.jar ]; then mkdir -p "$B/bds-bot/servers/nukkit/build" && cp servers/nukkit/build/bds-nukkit.jar servers/nukkit/build/bds-nukkit-mot.jar "$B/bds-bot/servers/nukkit/build/"; fi
echo "$VERSION" > "$B/bds-bot/version.txt"
# (ソース・試験・道具は入れない。JavaScript は読みにくくする)
node tools/strip-app.js "$B/bds-bot"
[ -n "${NO_OBFUSCATE:-}" ] || node tools/obfuscate.js "$B/bds-bot"
tar -czf "$OUTDIR/bds-bot-termux.tar.gz" -C "$B" bds-bot
rm -rf "$B"
echo "できました: $OUTDIR/bds-bot-termux.tar.gz(版 $VERSION)"
ls -lh "$OUTDIR/bds-bot-termux.tar.gz"
