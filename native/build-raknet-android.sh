#!/usr/bin/env bash
# 本物の RakNet(raknet-native)を Android(arm64・Termux の node)用に作る: bash native/build-raknet-android.sh
# できた物は native/prebuilds/android-arm64/node-raknet.node(bot は raknet-compat.js から読む。アプリにも入る)
# 必要: Termux の clang++、node_modules/raknet-native(元のプログラム入り)、node-addon-api(なければ入れる)
set -euo pipefail
cd "$(dirname "$0")/.."
P=${TERMUX_PREFIX:-/data/data/com.termux/files/usr}
B=$(mktemp -d)
cp -r node_modules/raknet-native "$B/src"
(cd "$B/src" && npm install --no-save --ignore-scripts node-addon-api@7 >/dev/null 2>&1)
mkdir -p "$B/obj"
ls "$B"/src/raknet/Source/*.cpp "$B"/src/src/*.cpp | xargs -P 6 -I{} sh -c '
  o='"$B"'/obj/$(echo {} | tr / _).o
  '"$P"'/bin/clang++ --target=aarch64-linux-android26 -c -fPIC -O2 -std=c++14 -w -fexceptions \
    -DMAXIMUM_NUMBER_OF_INTERNAL_IDS=20 -DNAPI_VERSION=6 -DNAPI_CPP_EXCEPTIONS \
    -I'"$B"'/src/raknet/Source -I'"$P"'/include/node -I'"$B"'/src/node_modules/node-addon-api {} -o $o'
mkdir -p native/prebuilds/android-arm64
"$P/bin/clang++" --target=aarch64-linux-android26 -shared -fPIC "$B"/obj/*.o -o native/prebuilds/android-arm64/node-raknet.node
rm -rf "$B"
ls -la native/prebuilds/android-arm64/node-raknet.node
