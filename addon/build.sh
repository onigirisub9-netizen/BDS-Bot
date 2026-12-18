#!/usr/bin/env bash
# BDS Bot アドオンを .mcpack にする: bash addon/build.sh [出力先.mcpack]
# (スマホ・PC の Minecraft なら、.mcpack を開くと取り込める。BDS には tools/install-addon.js で入れる)
set -euo pipefail
OUT=$(realpath -m "${1:-/storage/emulated/0/Download/bds-bot-addon.mcpack}") # (cd する前に、呼んだ場所から見た絶対パスにする)
cd "$(dirname "$0")/.."
node test/addon.js >/dev/null
rm -f "$OUT"
(cd addon/BDS-Bot && zip -qr -9 "$OUT" .)
ls -la "$OUT"
