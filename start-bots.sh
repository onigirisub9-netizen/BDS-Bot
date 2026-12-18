#!/usr/bin/env bash
# 仲間の bot を全員(7体)起動する。お互いと owners.txt の持ち主は狙わない。
# 役割: Mikan・Kaede=採掘 / Yuzu・Sakura=建築 / Momo=農家 / Hinata=警備 / Sora=探検
# ログは <名前>.log。止めるときは Ctrl+C。一部だけ起動: ./start-bots.sh Mikan Yuzu
cd "$(dirname "$0")"
# 接続先などの設定(HOST / PORT / IGNORE / OWNER)
[ -f bot.conf ] && . ./bot.conf
export HOST PORT MC_VERSION NO_DIG TRANSPORT AUTH NETHERNET_ID TEAM FRIEND FRIEND_ADD FRIEND_AUTO_ACCEPT RETALIATE REVENGE_HITS SKIN
export IGNORE="${IGNORE:-$(node -e "process.stdout.write(require('./src/core/owners').defaultOwners())")}"
# コマンドを聞く相手(bot.conf で OWNER="" と書けば、誰の言うことでも聞く)
export OWNER="${OWNER-$(node -e "process.stdout.write(require('./src/core/owners').defaultOwners())")}"
NAMES=("$@")
[ ${#NAMES[@]} -eq 0 ] && NAMES=(Mikan Yuzu Momo Sakura Kaede Hinata Sora)
PIDS=()
for name in "${NAMES[@]}"; do
  log="$(echo "$name" | tr 'A-Z' 'a-z').log"
  # 落ちたら(例外・メモリ不足など)5秒後に起動し直す。止めるときは ./stop-bots.sh
  (
    trap 'kill $child 2>/dev/null; exit' INT TERM
    while true; do
      BOT_NAME=$name node bot.js >> "$log" 2>&1 &
      child=$!
      wait $child
      echo "🔁 $(date '+%m/%d %H:%M:%S') プロセスが終わった(終了コード $?)。5秒後に起動し直す" >> "$log"
      sleep 5
    done
  ) &
  PIDS+=($!)
  echo "$name を起動しました"
  sleep 3
done
trap 'kill "${PIDS[@]}" 2>/dev/null' INT TERM
wait
