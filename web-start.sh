#!/usr/bin/env bash
# 管理画面(web.js)が動いていなければ、裏で起動する。もう動いていれば何もしない
# (Termux を開いたときに自動で呼ばれる。手で実行してもよい)
cd "$(dirname "$0")"
PORT="${WEB_PORT:-8080}"
for pid in $(pgrep -x node); do
  if tr '\0' ' ' 2>/dev/null < /proc/$pid/cmdline | grep -q 'web\.js'; then
    echo "🌐 bot の管理画面は動いています: http://127.0.0.1:$PORT"
    exit 0
  fi
done
nohup node web.js >> web.log 2>&1 &
echo "🌐 bot の管理画面を起動しました: http://127.0.0.1:$PORT (ブラウザで開いてください)"
