# src/web/aegis — 由来とライセンス

このフォルダの `core.js`・`stream.js`・`archive.js` は、作者(bzmwy_233)自作のオフライン
ファイル保護ツール「玄盾(AegisGuard)」の処理エンジンです。bds-bot 本体と同じ MIT で出します。
暗号(AES-256-GCM / PBKDF2-SHA256)・可逆のコード包装・ZIP 保護・Android R8 設定・
漢字アーカイブの計算は、すべてこの端末の中だけで動きます。

- `jszip.min.js`: JSZip（MIT ライセンス。第三者）。全文は同じフォルダの `JSZIP_LICENSE.txt`。

bds-bot 側で足したのは、保存の受け口 `src/web/aegis-api.js`(端末の中に書き出すだけ。
鍵・合言葉はサーバーに渡さない)と、画面 `src/web/public/aegis.html` です。
玄盾の単体アプリでは Android 専用の保存ブリッジ(SAF)だった所を、この受け口に置きかえました。
