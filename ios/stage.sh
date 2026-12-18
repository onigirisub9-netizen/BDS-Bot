#!/bin/bash
# IPA に入れる node の中身(ios/nodejs-project)を作る: bash ios/stage.sh
set -e
A="$(cd "$(dirname "$0")" && pwd)"
R="$(dirname "$A")"
S="$A/nodejs-project"
rm -rf "$S" && mkdir -p "$S"
cp -a "$R/src" "$R/data" "$R/blueprints" "$R/bot.js" "$R/web.js" "$R/package.json" "$S/"
cp "$A/main.js" "$S/main.js"
cp -a "$R/node_modules" "$S/"
node "$R/android/prune.js" "$S/node_modules"
# iOS はアプリに入れた .node(C++ の部品)を読めない(署名・形が違う)。RakNet は JavaScript 版を使う
find "$S/node_modules" -name '*.node' -delete
rm -rf "$S/node_modules/raknet-node" "$S/node_modules/.bin"
du -sh "$S"
