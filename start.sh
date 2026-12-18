#!/usr/bin/env bash
# BDS用botを起動する。例: IGNORE='名前1,名前2' ./start.sh(既定は owners.txt)
cd "$(dirname "$0")"
[ -f bot.conf ] && . ./bot.conf
# コマンドを聞く相手(start-bots.sh と同じ。bot.conf で OWNER="" と書けば、誰の言うことでも聞く)
OWNER="${OWNER-$(node -e "process.stdout.write(require('./src/core/owners').defaultOwners())")}"
export HOST PORT IGNORE OWNER MC_VERSION NO_DIG TRANSPORT AUTH NETHERNET_ID TEAM FRIEND FRIEND_ADD FRIEND_AUTO_ACCEPT RETALIATE REVENGE_HITS SKIN
exec node bot.js
