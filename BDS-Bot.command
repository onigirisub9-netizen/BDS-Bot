#!/bin/bash
# BDS-Bot を Mac でダブルクリック起動するためのファイル
# このファイルがあるフォルダ(クローンした BDS-Bot)で動きます

cd "$(dirname "$0")" || exit 1

# Node.js があるか確認
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js が見つかりません。"
  echo "   先にターミナルで『brew install node』を実行してください。"
  echo "   Homebrew が無ければ https://brew.sh を見てください。"
  echo ""
  read -r -p "Enter キーを押すと閉じます..."
  exit 1
fi

# 初回だけ依存ライブラリを入れる(node_modules が無ければ)
if [ ! -d node_modules ]; then
  echo "📦 初回セットアップ中です。少し待ってください(1〜2分)..."
  if [ -f package-lock.json ]; then
    npm ci || npm install || { echo "❌ セットアップに失敗しました"; read -r -p "Enter..."; exit 1; }
  else
    npm install || { echo "❌ セットアップに失敗しました"; read -r -p "Enter..."; exit 1; }
  fi
fi

echo "🚀 BDS-Bot を起動します。"
echo "   管理画面: http://127.0.0.1:${WEB_PORT:-8080}/"
echo "   止めるときは、このウィンドウで Control+C を押してください。"
echo ""

# 3秒後にブラウザで管理画面を開く(OPEN_BROWSER=1 でサーバー側が open する)
export OPEN_BROWSER=1
node web.js
