<?php
// 自作 PMMP(PHP で一から書いた統合版のサーバー。26.60〜26.66 / プロトコル 2225)
//   php start.php [データのフォルダ]
//   設定: server.properties、OP: ops.txt、プラグイン: plugins/(PMMP と同じ書き方)
declare(strict_types=1);
ini_set('memory_limit', '1G');
foreach (['Bin', 'Nbt', 'Protocol', 'RakNet', 'Connection', 'World', 'Inventory', 'Plugin', 'Player', 'Server', 'Commands'] as $f) require __DIR__ . "/src/$f.php";
foreach (['sockets', 'openssl', 'zlib'] as $ext) if (!extension_loaded($ext)) { fwrite(STDERR, "❌ PHP の部品 $ext がありません\n"); exit(1); }
$root = realpath($argv[1] ?? '.') ?: ($argv[1] ?? '.');
echo '🐘 ' . Server::NAME . '(' . Server::VERSION . ") データ: $root\n";
$s = new Server($root);
$s->start();
if (function_exists('pcntl_signal')) {
    pcntl_async_signals(true);
    foreach ([SIGINT, SIGTERM] as $sig) pcntl_signal($sig, function () use ($s) { $s->stop(); exit(0); });
}
$s->run();
