#!/data/data/com.termux/files/usr/bin/bash
# Termux で最初に1回だけ実行する: bash setup-termux.sh
set -e
cd "$(dirname "$0")"
pkg update -y
pkg install -y nodejs-lts
# 自作サーバーの 自作 PMMP(PHP)と 自作 Nukkit・Nukkit-MOT(Java)用。要らなければ NO_SERVERS=1 bash setup-termux.sh
[ -n "${NO_SERVERS:-}" ] || pkg install -y php openjdk-21
# raknet-native(ARMではビルドできない)は使わないので、ビルド処理は飛ばす
npm ci --ignore-scripts --no-audit --no-fund
[ -f bot.conf ] || cp bot.conf.example bot.conf
termux-fix-shebang *.sh 2>/dev/null || true
chmod +x *.sh
echo
echo "準備できました。bot.conf で接続先を確認してから:"
echo "  ./start-bots.sh          (7人全員)"
echo "  ./start-bots.sh Mikan    (1人だけ)"
