<?php
foreach (['Bin', 'Nbt', 'Protocol', 'World', 'Inventory'] as $f) require __DIR__ . "/../src/$f.php";
$r = new Registry();
foreach (['normal', 'flat'] as $type) { $c = (new TerrainGenerator($r, 12345, $type))->generate(3, -2); [$n, $p] = $c->encode(); echo "$type $n " . substr(hash('sha256', $p), 0, 16) . "\n"; }
