#!/usr/bin/env bash
# 配布物に入れる Java・PHP を作る(自作 Nukkit・Nukkit-MOT・PMMP を、Java や PHP を入れていない PC でも動かすため)
#   bash tools/runtime.sh java <windows|linux> <x64|aarch64> <出力フォルダ>   … 小さい Java(jlink。java.base と EC の暗号だけ)
#   bash tools/runtime.sh php-windows <出力フォルダ>                          … PHP の Windows 版(公式。要る物だけ)
# 落とす物は公式のチェックサムと照らす(Java: Adoptium の API、PHP: windows.php.net の sha256sum.txt)。合わなければ止める
# 落とした物は ~/.cache/bds-bot/ にとっておく。jlink は、この PC の jlink と同じ版の jmods が要る
set -euo pipefail
CACHE=${RUNTIME_CACHE:-$HOME/.cache/bds-bot}
mkdir -p "$CACHE"
sha() { sha256sum "$1" | cut -c1-64; }

case "$1" in
java)
  OS=$2 ARCH=$3 OUT=$4
  HOSTV=$(jlink --version)
  JM=$CACHE/jdk/$OS-$ARCH-$HOSTV-jmods
  if [ ! -d "$JM" ]; then
    # この PC の jlink と同じ版の JDK を探す(版が違うと jlink が使えない)
    MAJOR=${HOSTV%%.*}
    INFO=$(curl -fsSL "https://api.adoptium.net/v3/assets/latest/$MAJOR/hotspot?architecture=$ARCH&image_type=jdk&os=$OS&vendor=eclipse" \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s)[0],a=r.binary.package;console.log(r.version.openjdk_version,a.name,a.checksum,a.link)})')
    read -r VER NAME SUM LINK <<< "$INFO"
    case "$VER" in "$HOSTV"+*|"$HOSTV") ;; *) echo "この PC の jlink($HOSTV)と、Adoptium の最新($VER)の版が違います。jlink を同じ版にしてください"; exit 1 ;; esac
    F=$CACHE/$NAME
    [ -s "$F" ] && [ "$(sha "$F")" = "$SUM" ] || curl -fsSL -o "$F" "$LINK"
    [ "$(sha "$F")" = "$SUM" ] || { echo "Java のチェックサムが合わない: $NAME"; exit 1; }
    X=$(mktemp -d)
    case "$NAME" in *.zip) (cd "$X" && unzip -q "$F" '*/jmods/*') ;; *) (cd "$X" && tar -xzf "$F" --wildcards '*/jmods/*') ;; esac
    mkdir -p "$JM" && mv "$X"/*/jmods/* "$JM"/ && rm -rf "$X" "$F"
  fi
  rm -rf "$OUT"
  jlink --module-path "$JM" --add-modules java.base,jdk.crypto.ec --strip-java-debug-attributes --no-man-pages --no-header-files --compress=zip-9 --output "$OUT"
  ;;
php-windows)
  OUT=$2
  SUMS=$(curl -fsSL https://windows.php.net/downloads/releases/sha256sum.txt)
  NAME=$(echo "$SUMS" | grep -oE 'php-8\.4\.[0-9]+-nts-Win32-vs17-x64\.zip' | sort -V | tail -1)
  SUM=$(echo "$SUMS" | grep " \*$NAME$" | cut -c1-64)
  F=$CACHE/$NAME
  [ -s "$F" ] && [ "$(sha "$F")" = "$SUM" ] || curl -fsSL -o "$F" "https://windows.php.net/downloads/releases/$NAME"
  [ -n "$SUM" ] && [ "$(sha "$F")" = "$SUM" ] || { echo "PHP のチェックサムが合わない: $NAME"; exit 1; }
  rm -rf "$OUT"; mkdir -p "$OUT"
  (cd "$OUT" && unzip -q "$F" php.exe php8.dll libcrypto-3-x64.dll libssl-3-x64.dll ext/php_sockets.dll ext/php_openssl.dll license.txt)
  ;;
*) echo "使い方: $0 java <windows|linux> <x64|aarch64> <出力> | php-windows <出力>"; exit 1 ;;
esac
echo "  $(du -sh "${OUT:-$4}" | cut -f1) $1 ${2:-} ${3:-}"
