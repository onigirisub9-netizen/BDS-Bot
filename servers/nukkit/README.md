# 自作 Nukkit・自作 Nukkit-MOT(Java)

```sh
bash servers/nukkit/build.sh                    # build/bds-nukkit.jar と build/bds-nukkit-mot.jar
java -jar build/bds-nukkit.jar  データのフォルダ  # 26.60〜26.66
java -jar build/bds-nukkit-mot.jar データのフォルダ  # 1.21.90〜26.66 のいろいろな版
```

データのフォルダに `server.properties`(初めて起動すると作る)・`ops.txt`・`white-list.txt`・`plugins/`・`worlds/` を置きます。
画面に `stop`・`list`・`say …`・`op 名前` などのコマンドを打てます。

## プラグイン(Nukkit と同じ書き方)

`plugins/*.jar` の中に `plugin.yml`(name・main・version・commands)と、`PluginBase` を継いだクラス。
見本: `example-plugin/`(`bash example-plugin/build.sh`)

```java
public class HelloPlugin extends PluginBase implements Listener {
    public void onEnable() { getServer().getPluginManager().registerEvents(this, this); }
    @EventHandler public void onJoin(PlayerJoinEvent e) { e.getPlayer().sendMessage("ようこそ"); }
    public boolean onCommand(CommandSender s, Command c, String label, String[] args) { ... }
}
```

できごと: PlayerJoinEvent・PlayerQuitEvent・PlayerChatEvent・PlayerCommandPreprocessEvent・BlockBreakEvent・BlockPlaceEvent・PlayerDeathEvent
(`jp.bdsbot.nukkit.plugin.Events` の中)。サーバー: getOnlinePlayers・getPlayer・broadcastMessage・getScheduler・getBlock・setBlock・getTime・setTime・dispatchCommand。

## しくみ

| 場所 | 中身 |
|---|---|
| `src/.../raknet/` | RakNet(一から) |
| `src/.../net/Connection.java` | まとめ・圧縮・暗号・ログイン |
| `src/.../net/Versions.java` | MOT: 版ごとの定義書で読み書きし、アイテムの番号を名前で直す |
| `src/.../proto/` | 定義書を読むパケットの読み書き・NBT |
| `src/.../game/` | ワールド・地形・プレイヤー・持ち物・コマンド |
| `src/.../plugin/` | プラグイン |
| `data-mot/` | MOT 用の版ごとの定義書とアイテムの表(minecraft-data から) |
