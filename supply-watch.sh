#!/usr/bin/env bash
# 管理者側の自動補給: bot が死んで復活したら、サーバーのコマンドで物資一式を渡す。
# 使い方: ./supply-watch.sh &   (BDS の console.fifo を使う)
cd "$(dirname "$0")"
F="${BDS_DIR:-$HOME/bds}/console.fifo"
[ -p "$F" ] || { echo "$F がありません(サーバーを同じ端末で動かしているときだけ使えます)"; exit 1; }
KIT="iron_sword:1 iron_pickaxe:1 iron_axe:1 iron_shovel:1 iron_helmet:1 iron_chestplate:1 iron_leggings:1 iron_boots:1 cooked_beef:32 oak_log:32 cobblestone:64 torch:32 bed:1 bow:1 arrow:32"
tail -n 0 -F mikan.log yuzu.log momo.log sakura.log kaede.log hinata.log sora.log 2>/dev/null | while read -r line; do
  case "$line" in
    "==> "*) file=${line#==> }; file=${file% <==}; name=$(basename "$file" .log); name="$(echo ${name:0:1} | tr a-z A-Z)${name:1}" ;;
    *"Respawn完了"*)
      sleep 2
      echo "$(date +%H:%M:%S) $name に物資を補給"
      for item in $KIT; do echo "give $name ${item%%:*} ${item##*:}" > $F; sleep 0.15; done
      ;;
  esac
done
