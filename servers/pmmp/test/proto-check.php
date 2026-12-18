<?php
require __DIR__ . '/../src/Bin.php';
require __DIR__ . '/../src/Nbt.php';
require __DIR__ . '/../src/Protocol.php';
$dir = $argv[1];
$p = new Protocol(json_decode(gzdecode(file_get_contents("$dir/protocol.json.gz")), true, 4096, JSON_BIGINT_AS_STRING));
$bad = 0;
foreach (file($argv[2], FILE_IGNORE_NEW_LINES) as $line) {
    [$name, $hex] = explode(' ', $line);
    $want = hex2bin($hex);
    $pk = $p->readPacket($want);
    $again = $p->writePacket($pk['name'], $pk['params']);
    $ok1 = $again === $want;
    $ok2 = true;
    if ($name !== 'sync_entity_property') {
        $from = $p->writePacket($name, revive(json_decode(gzdecode(file_get_contents("$dir/$name.json.gz")), true, 4096, JSON_BIGINT_AS_STRING)));
        $ok2 = $from === $want;
        if (!$ok2) { $i = 0; while ($i < min(strlen($want), strlen($from)) && $want[$i] === $from[$i]) $i++; echo "  JSON から: 長さ " . strlen($from) . " / " . strlen($want) . " 最初の違い $i\n"; }
    }
    if (!$ok1) { $i = 0; while ($i < min(strlen($want), strlen($again)) && $want[$i] === $again[$i]) $i++; echo "  往復: 長さ " . strlen($again) . " / " . strlen($want) . " 最初の違い $i\n"; }
    echo ($ok1 && $ok2 ? '✅ ' : '❌ ') . "$name " . strlen($want) . " バイト\n";
    if (!($ok1 && $ok2)) $bad++;
}
echo $bad === 0 ? "全部OK\n" : "$bad 件おかしい\n";
