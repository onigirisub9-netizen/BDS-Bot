#!/usr/bin/env bash
# bot を Android アプリ(APK)にする: bash android/build.sh [出力先.apk]
# Termux(または Termux の道具が PATH にある proot)で動かす。必要: javac d8 aapt zipalign apksigner keytool patchelf zip
# node は Termux の node をライブラリごと APK に入れる(アプリの中では libnode.so という名前)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
A=$ROOT/android
B=$A/build
T=${TERMUX_PREFIX:-/data/data/com.termux/files/usr}
OUT=${1:-/storage/emulated/0/Download/bds-bot.apk}

for tool in javac d8 aapt zipalign apksigner keytool patchelf zip; do
  command -v $tool >/dev/null || { echo "道具がありません: $tool"; exit 1; }
done
JAR=${ANDROID_JAR:-}
for j in "$JAR" "$T/../home/android-sdk/platforms/android-35/android.jar" /root/android-sdk-dl/android-35/android.jar; do
  [ -n "$j" ] && [ -s "$j" ] && { JAR=$j; break; }
done
[ -s "$JAR" ] || { echo "android.jar がありません(ANDROID_JAR で指定)"; exit 1; }

rm -rf "$B"
mkdir -p "$B/apk/assets/bot" "$B/classes" "$B/dex" "$B/apk/lib/arm64-v8a"

echo "[1] bot のファイルを集める(1つにまとめず、assets/bot/ の下にそのまま置く。一覧は assets/bot/files.txt)"
STAGE=$B/apk/assets/bot
git ls-files -z | grep -zv '^\(android\|windows\|linux\|ios\|state-backup\)/\|^state-[^/]*\.json$' | xargs -0 -I{} cp --parents {} "$STAGE/"
mkdir -p "$STAGE/node_modules" && cp -a node_modules/. "$STAGE/node_modules/" # (node_modules がリンクでも、中身を写す。リンクのまま写すと、あとで元の部品を消してしまう)
node "$A/prune.js" "$STAGE/node_modules"
# 自作 Nukkit・Nukkit-MOT を Android 用(dex)にして入れる(アプリの中では app_process で動かす)
bash servers/nukkit/build.sh >/dev/null
mkdir -p "$STAGE/servers/nukkit/build" && cp servers/nukkit/build/bds-nukkit-android.jar "$STAGE/servers/nukkit/build/"
# 自分の JavaScript を読みにくくする(NO_OBFUSCATE=1 でしない)
node tools/strip-app.js "$STAGE" # (ソース・試験・道具は入れない)
[ -n "${NO_OBFUSCATE:-}" ] || node tools/obfuscate.js "$STAGE"
node tools/licenses.js "$STAGE/THIRD_PARTY_LICENSES.txt" >/dev/null
# (シンボリックリンクは assets に入れられないので、中身にする)
find "$STAGE" -type l -exec sh -c 'cp -rL --remove-destination "$(readlink -f "$1")" "$1"' _ {} \; 2>/dev/null || true
(cd "$STAGE" && find . -type f ! -name files.txt | sed 's#^\./##' | sort > files.txt)
echo "  $(wc -l < "$STAGE/files.txt") ファイル・$(du -sh "$STAGE" | cut -f1)"

echo "[2] node とライブラリ(名前を Android が入れられる lib*.so に揃える)"
L=$B/apk/lib/arm64-v8a
declare -A NAMES=(
  [libz.so.1]=libnode_z.so [libcares.so]=libnode_cares.so [libsqlite3.so]=libnode_sqlite3.so
  [libffi.so]=libnode_ffi.so
  [libc++_shared.so]=libc++_shared.so
)
# ICU は Termux の更新で版(.78 → .79 …)が変わるので、node が実際に読む版を調べて合わせる
ICU=$(readelf -d "$T/bin/node" | sed -n 's/.*\[libicuuc\.so\.\([0-9]*\)\].*/\1/p')
NAMES[libicui18n.so.$ICU]=libnode_icui18n.so; NAMES[libicuuc.so.$ICU]=libnode_icuuc.so; NAMES[libicudata.so.$ICU]=libnode_icudata.so
# OpenSSL も Termux の更新で版(.3 → .4)が変わるので、同じように node が読む版に合わせる
SSL=$(readelf -d "$T/bin/node" | sed -n 's/.*\[libcrypto\.so\.\([0-9]*\)\].*/\1/p')
NAMES[libcrypto.so.$SSL]=libnode_crypto.so; NAMES[libssl.so.$SSL]=libnode_ssl.so
cp "$T/bin/node" "$L/libnode.so"
for lib in "${!NAMES[@]}"; do
  cp "$(readlink -f "$T/lib/$lib")" "$L/${NAMES[$lib]}"
  patchelf --set-soname "${NAMES[$lib]}" "$L/${NAMES[$lib]}"
done
for f in "$L"/*.so; do
  chmod 755 "$f"
  patchelf --remove-rpath "$f"
  for lib in "${!NAMES[@]}"; do
    [ "$lib" = "${NAMES[$lib]}" ] || patchelf --replace-needed "$lib" "${NAMES[$lib]}" "$f"
  done
done
# Termux の外でも動くか確かめる
LD_LIBRARY_PATH=$L "$L/libnode.so" -e "require('crypto').randomBytes(4); new Intl.DateTimeFormat('ja-JP').format(new Date()); console.log('  node', process.version, 'OK')"

# 本物の RakNet(raknet-native を Android 用に作った物。native/build-raknet-android.sh)。lib の下なら Android が読み込める
cp native/prebuilds/android-arm64/node-raknet.node "$L/libnoderaknet.so"

echo "[2a] 自作 PMMP 用の PHP(Termux の php を lib*.so にして入れる。node と同じライブラリは共通で使う)"
if [ -z "${NO_PHP:-}" ]; then
  bash "$A/fetch-php.sh" "$B/php-root"
  NODE_ICU=$ICU NODE_SSL=$SSL node "$A/php-libs.js" "$B/php-root" "$L" >/dev/null
  for f in "$L"/libphp*.so; do "$T/bin/llvm-strip" --strip-unneeded "$f"; done
  rm -rf "$B/php-root"
  echo "  $(du -ch "$L"/libphp*.so | tail -1 | cut -f1)"
fi

echo "[2b] C++(視点の 3D の形を作る: android/native → libbotview.so)"
# $T/bin/clang++ を直接呼ぶ(proot 上の開発環境では PATH の先に別の clang++ があり、bare な「clang++」だと
# そっちに化けて Termux の bionic 向けリンクができなくなることがあるため)
"$T/bin/clang++" --target=aarch64-linux-android26 -shared -fPIC -O2 -fno-exceptions -fno-rtti -nostdlib++ -Wall \
  -I"$T/include" -o "$L/libbotview.so" "$A/native/mesher.cpp"

echo "[3] Java をコンパイル"
javac --release 8 -nowarn -cp "$JAR" -d "$B/classes" $(find "$A/src" -name '*.java')
(cd "$B/classes" && jar cf ../classes.jar .)
d8 --min-api 26 --lib "$JAR" --output "$B/dex" "$B/classes.jar"

echo "[4] APK にまとめる"
# 版: 日付から決める(コミットの数だと、公開版と手元の版で数がちがい、上から入れられなくなる)
CODE=${VERSION_CODE:-$(date +%y%m%d%H)}
NAME=${VERSION_NAME:-$(date +%Y.%m.%d)}
aapt package -f -M "$A/AndroidManifest.xml" -S "$A/res" -I "$JAR" --version-code "$CODE" --version-name "$NAME" --replace-version \
  -F "$B/base.apk"
(cd "$B/dex" && zip -q -u "$B/base.apk" classes.dex)
# assets は aapt を通さずに入れる(aapt は .gz の名前を変えたり、. や _ で始まるファイルを外したりする)
(cd "$B/apk" && zip -q -r -9 "$B/base.apk" assets)
(cd "$B/apk" && zip -q -u "$B/base.apk" lib/arm64-v8a/*)
zipalign -f -p 4 "$B/base.apk" "$B/aligned.apk"

echo "[5] 署名(鍵は android/release.jks。なくすと上書き更新できなくなる)"
KS=${ANDROID_KEYSTORE:-$A/release.jks}
PASS=${ANDROID_KEYPASS_FILE:-$A/release.pass}
if [ ! -f "$KS" ]; then
  head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$PASS"
  chmod 600 "$PASS"
  keytool -genkeypair -noprompt -keystore "$KS" -alias bdsbot -storepass "$(cat "$PASS")" -keypass "$(cat "$PASS")" \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=BDS Bot"
fi
apksigner sign --ks "$KS" --ks-key-alias bdsbot --ks-pass "pass:$(cat "$PASS")" --key-pass "pass:$(cat "$PASS")" \
  --out "$OUT" "$B/aligned.apk"
apksigner verify "$OUT"
rm -f "$OUT.idsig"
rm -rf "$B/apk/assets/bot"
echo "できました: $OUT (版 $NAME)"
ls -lh "$OUT"

# adb でつながっているスマホがあれば、そのまま入れる(上書き更新)。NO_INSTALL=1 で入れない。ADB_SERIAL で相手を選ぶ
if [ -z "${NO_INSTALL:-}" ] && command -v adb >/dev/null; then
  # つながっていなければ、ワイヤレスデバッグのポートを探して自動でつなぐ(tools/adb-auto.js)
  SERIAL=${ADB_SERIAL:-$(node tools/adb-auto.js 2>/dev/null || true)}
  if [ -n "$SERIAL" ]; then
    echo "[6] adb で入れる($SERIAL)"
    adb -s "$SERIAL" install -r "$OUT" | tail -1
  else
    echo "(adb でつながっているスマホがないので、入れていません。adb connect IP:ポート でつなぐと次から入れます)"
  fi
fi
