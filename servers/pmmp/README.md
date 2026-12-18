# 自作 PMMP(PHP)

```sh
php servers/pmmp/start.php データのフォルダ     # PHP 8.1 以上(sockets・openssl・zlib)
```

データのフォルダに `server.properties`(初めて起動すると作る)・`ops.txt`・`white-list.txt`・`plugins/`・`worlds/` を置きます。
画面に `stop`・`list`・`say …` などのコマンドを打てます。

## プラグイン(PMMP と同じ書き方)

`plugins/名前/plugin.yml` と `plugins/名前/src/名前空間/Main.php`(または `.phar`)。`resources/config.yml` は `saveDefaultConfig()` で書き出せます。
`use pocketmine\\plugin\\PluginBase;` のように PMMP の名前でも書けます(よく使う部分だけ)。
見本: `example-plugin/HelloPlugin`

```php
class Main extends PluginBase implements Listener {
    protected function onEnable(): void { $this->getServer()->getPluginManager()->registerEvents($this, $this); }
    public function onJoin(PlayerJoinEvent $e): void { $e->getPlayer()->sendMessage('ようこそ'); }
    public function onCommand(CommandSender $s, Command $c, string $label, array $args): bool { ... }
}
```

できごと: PlayerJoinEvent・PlayerQuitEvent・PlayerChatEvent・PlayerCommandPreprocessEvent・BlockBreakEvent・BlockPlaceEvent・PlayerDeathEvent。
サーバー: getOnlinePlayers・getPlayerExact・getPlayerByPrefix・broadcastMessage・getScheduler・getPluginManager。
