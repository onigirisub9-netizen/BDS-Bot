# セキュリティ / Security

セキュリティの問題(管理画面に外から入れる、アカウントのトークンが漏れる、など)は、公開の Issue に書かずに、次のどちらかで知らせてください。
Please do not open a public issue for security problems. Report them privately:

- GitHub の「Report a vulnerability」(Security タブ)/ GitHub private vulnerability reporting (Security tab)
- Discord: https://discord.gg/jkxAbYFhUh で作者 bzmwy_233 に DM / DM the maintainer on Discord

直すまでの目安は 2 週間です。/ We aim to fix confirmed issues within two weeks.

## 対象 / Supported versions
いちばん新しいリリースだけを直します。/ Only the latest release is supported.

## 気をつけてほしいこと / Notes for users
- 管理画面(ポート 8080)は、ふつうはこの端末の中からしか開けません。同じ Wi-Fi から開くときは、パスワードを付けてください。
  The web panel listens on localhost only by default. Use a password when exposing it to your LAN.
- `auth/` フォルダには Microsoft アカウントのトークンが入ります。人に渡さないでください。
  The `auth/` folder holds Microsoft account tokens. Never share it.
