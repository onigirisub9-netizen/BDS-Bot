#!/usr/bin/env bash
# APK に入れる PHP(自作 PMMP 用)を Termux の公式の置き場から落として広げる: bash android/fetch-php.sh <出力フォルダ>
#   どの .deb を落とすか・チェックサムは、Termux の apt の目録(署名つき)から読む。合わなければ止める
#   落とした物は ~/.cache/bds-bot/termux-php/ にとっておく(次からは落とさない)
set -euo pipefail
OUT=$1
T=${TERMUX_PREFIX:-/data/data/com.termux/files/usr}
CACHE=${PHP_CACHE:-$HOME/.cache/bds-bot/termux-php}
APT="env PREFIX=$T PATH=$T/bin:$PATH LD_LIBRARY_PATH=$T/lib $T/bin/apt-cache"
MIRROR=$(grep -h '^deb ' "$T"/etc/apt/sources.list "$T"/etc/apt/sources.list.d/*.list 2>/dev/null | awk '$3 == "stable" && $4 == "main" { print $2; exit }')
[ -n "$MIRROR" ] || { echo "Termux の置き場が分かりません"; exit 1; }
# PHP と、Termux にまだ入っていないかもしれない部品
PKGS="php capstone libgmp oniguruma tidy libxslt libzip libsqlite libxml2"
mkdir -p "$CACHE"
rm -rf "$OUT"; mkdir -p "$OUT"
$APT show $PKGS 2>/dev/null | awk '/^Package:/{p=$2} /^Filename:/{f=$2} /^SHA256:/{print p, f, $2}' | sort -u -k1,1 | while read -r P F H; do
  D=$CACHE/$(basename "$F")
  if [ ! -s "$D" ] || [ "$(sha256sum "$D" | cut -c1-64)" != "$H" ]; then
    echo "  落とす: $F"
    curl -fsSL -o "$D.part" "$MIRROR/$F"
    mv "$D.part" "$D"
  fi
  [ "$(sha256sum "$D" | cut -c1-64)" = "$H" ] || { echo "  チェックサムが合わない: $F"; exit 1; }
  X=$(mktemp -d)
  (cd "$X" && ar x "$D" && tar -xf data.tar.* -C "$OUT")
  rm -rf "$X"
done
test -x "$OUT$T/bin/php"
echo "  PHP: $(basename "$(ls "$CACHE"/php_*.deb | tail -1)")"
