#!/usr/bin/env bash
# 公開する配布物を全部作って、1つのフォルダにまとめる: bash tools/release.sh <出力フォルダ>
#   APK・Windows・Linux(x64・arm64)・Termux と、照らし合わせ用の SHA256SUMS.txt
#   APK の署名の鍵は ANDROID_KEYSTORE・ANDROID_KEYPASS_FILE で渡す(鍵はリポジトリに入れない。なくすと上書き更新できなくなる)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$(realpath -m "${1:?出力フォルダを指定してください}")
mkdir -p "$OUT"
[ -n "${ANDROID_KEYSTORE:-}" ] || [ -f android/release.jks ] || echo "⚠️ APK の署名の鍵がないので、新しい鍵を作ります(前の APK の上から更新はできません)"
NO_INSTALL=1 bash android/build.sh "$OUT/bds-bot.apk"
bash windows/build.sh "$OUT/bds-bot-windows.zip"
bash linux/build.sh "$OUT"
bash termux/build.sh "$OUT"
(cd "$OUT" && sha256sum bds-bot.apk bds-bot-windows.zip bds-bot-linux-x64.tar.gz bds-bot-linux-arm64.tar.gz bds-bot-termux.tar.gz > SHA256SUMS.txt)
echo
echo "できました: $OUT"
ls -lh "$OUT"
