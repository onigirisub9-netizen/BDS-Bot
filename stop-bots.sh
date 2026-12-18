#!/usr/bin/env bash
# bot を止める。例: ./stop-bots.sh(全員) / ./stop-bots.sh Mikan Yuzu
# (pkill -f "node bot.js" だと、その文字を含む自分のシェルまで止まることがあるので、
#  node のプロセスを BOT_NAME で見分けて止める)
NAMES=" $* "
# 先に、起動し直す役(start-bots.sh)を止める。残っていると、止めた bot をすぐ起動し直してしまう
for pid in $(pgrep -x bash); do
  tr '\0' ' ' 2>/dev/null < /proc/$pid/cmdline | grep -q '^bash ./start-bots.sh' || continue
  if [ "$NAMES" = "  " ]; then kill "$pid" 2>/dev/null; continue; fi
  # 一部だけ止めるときは、その bot の node を子に持つ見張り役だけ止める
  for child in $(pgrep -P "$pid" -x node); do
    name=$(tr '\0' '\n' 2>/dev/null < /proc/$child/environ | grep -a '^BOT_NAME=' | cut -d= -f2)
    [[ "$NAMES" == *" $name "* ]] && kill "$pid" 2>/dev/null
  done
done
for pid in $(pgrep -x node); do
  name=$(tr '\0' '\n' 2>/dev/null < /proc/$pid/environ | grep -a '^BOT_NAME=' | cut -d= -f2)
  [ -z "$name" ] && continue
  if [ "$NAMES" = "  " ] || [[ "$NAMES" == *" $name "* ]]; then
    kill "$pid" && echo "$name を止めました (pid $pid)"
  fi
done
true
