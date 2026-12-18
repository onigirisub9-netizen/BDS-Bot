#!/bin/bash
# 自作 Nukkit・自作 Nukkit-MOT(Java)を作る: bash servers/nukkit/build.sh
#   -> build/bds-nukkit.jar(26.60〜26.66)と build/bds-nukkit-mot.jar(1.21.90〜26.66 のいくつもの版)
set -e
cd "$(dirname "$0")"
rm -rf build/classes build/mot && mkdir -p build/classes
javac --release 17 -encoding UTF-8 -Xlint:-unchecked -d build/classes $(find src -name '*.java') 2>&1 | grep -v '^Note' || true
test -f build/classes/jp/bdsbot/nukkit/Main.class
# 共通のデータ(統合版の表)を jar に入れる
mkdir -p build/classes/data
cp ../../mcserver/data/1.26.60/*.json.gz build/classes/data/
echo "Main-Class: jp.bdsbot.nukkit.Main" > build/manifest.txt
jar cfm build/bds-nukkit.jar build/manifest.txt -C build/classes .
# MOT: 版ごとのデータを足す
cp -r build/classes build/mot
cp -r data-mot build/mot/data-mot
echo "Main-Class: jp.bdsbot.nukkit.MotMain" > build/manifest-mot.txt
jar cfm build/bds-nukkit-mot.jar build/manifest-mot.txt -C build/mot .
# Android 用(APK の中で app_process で動かす): d8 で dex にし、表のデータを足す。d8 と android.jar があるときだけ
AJ=${ANDROID_JAR:-}
for j in "$AJ" /data/data/com.termux/files/home/android-sdk/platforms/android-35/android.jar /root/android-sdk-dl/android-35/android.jar; do [ -n "$j" ] && [ -s "$j" ] && { AJ=$j; break; }; done
if command -v d8 >/dev/null && [ -s "$AJ" ]; then
  rm -rf build/dex && mkdir -p build/dex
  d8 --release --min-api 26 --lib "$AJ" --output build/dex/dex.zip build/bds-nukkit-mot.jar 2>&1 | grep -v '^Warning' || true
  cp build/dex/dex.zip build/bds-nukkit-android.jar
  (cd build/mot && zip -q -r ../bds-nukkit-android.jar data data-mot)
  echo "Android 用: $(pwd)/build/bds-nukkit-android.jar"
fi
echo "できました: $(pwd)/build/bds-nukkit.jar と bds-nukkit-mot.jar"
