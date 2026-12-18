<?php
// サーバー本体(自作 PMMP): 設定・ワールド・プレイヤー・時間・保存・プラグイン。1本の流れのループで動く
declare(strict_types=1);

final class Server {
    const NAME = 'BDS Bot PMMP';
    const VERSION = '1.26.60〜1.26.66(プロトコル 2225)';
    public array $props = [];
    public Protocol $proto;
    public Registry $registry;
    public World $world;
    public bdsbot\PluginManager $plugins;
    public bdsbot\Scheduler $scheduler;
    public array $players = [];
    public array $connecting = [];
    public array $items = [];
    public array $ops = [];
    public array $recipes = [];
    public array $cached = [];
    public array $cachedEntityProps = [];
    public array $startGameTemplate = [];
    public int $tick = 0;
    private int $nextId = 2;
    public bool $running = true;
    public string $motdName = 'BDS Bot PMMP';
    public RakServer $rak;

    public function __construct(public string $root) {}
    public function entityId(): int { return $this->nextId++; }
    public function prop(string $k, string $d): string { return (string)($this->props[$k] ?? $d); }
    public function propInt(string $k, int $d): int { return is_numeric($this->props[$k] ?? null) ? (int)$this->props[$k] : $d; }
    public function propBool(string $k, bool $d): bool { $v = $this->props[$k] ?? null; return $v === null ? $d : in_array(strtolower(trim((string)$v)), ['true', 'on', '1', 'yes'], true); }

    public function start(): void {
        $t0 = microtime(true);
        @mkdir($this->root, 0777, true);
        $pf = $this->root . '/server.properties';
        if (!is_file($pf)) file_put_contents($pf, "# 自作 PMMP の設定\nmotd=BDS Bot PMMP\nserver-port=19132\nlevel-name=world\nlevel-seed=\nlevel-type=normal\ngamemode=survival\ndifficulty=normal\nmax-players=20\nview-distance=8\nwhite-list=false\npvp=true\nkeep-inventory=false\ndo-daylight-cycle=true\n");
        foreach (file($pf, FILE_IGNORE_NEW_LINES) as $l) { if ($l === '' || $l[0] === '#' || !str_contains($l, '=')) continue; [$k, $v] = explode('=', $l, 2); $this->props[trim($k)] = trim($v); }
        if (is_file($this->root . '/ops.txt')) foreach (file($this->root . '/ops.txt', FILE_IGNORE_NEW_LINES) as $l) if (trim($l) !== '') $this->ops[strtolower(trim($l))] = true;
        $this->motdName = $this->prop('motd', 'BDS Bot PMMP');
        echo "🧱 表を読み込み中...\n";
        $this->proto = new Protocol(json_decode(gzdecode(file_get_contents(Registry::dataFile('protocol'))), true, 4096, JSON_BIGINT_AS_STRING));
        $this->registry = new Registry();
        if (isset($this->registry->itemIds['shield'])) $this->proto->globals['ShieldItemID'] = $this->registry->itemIds['shield'];
        foreach (['item_registry', 'biome_definition_list', 'available_entity_identifiers', 'creative_content', 'crafting_data', 'voxel_shapes', 'camera_presets', 'camera_aim_assist_presets', 'trim_data'] as $n) $this->cached[$n] = $this->proto->writePacket($n, load_data($n));
        foreach (load_data('sync_entity_property') as $o) $this->cachedEntityProps[] = $this->proto->writePacket('sync_entity_property', $o);
        $this->startGameTemplate = load_data('start_game');
        foreach (load_data('crafting_data') as $list) if (is_array($list) && array_is_list($list)) foreach ($list as $rec) if (isset($rec['network_id'])) $this->recipes[(int)$rec['network_id']] = $rec;
        $seed = trim($this->prop('level-seed', ''));
        $this->world = new World($this->registry, $this->root . '/worlds/' . preg_replace('/[^A-Za-z0-9_.-]/', '_', $this->prop('level-name', 'world')), $seed === '' ? null : (is_numeric($seed) ? (int)$seed : crc32($seed)), str_contains(strtolower($this->prop('level-type', 'normal')), 'flat') ? 'flat' : 'normal');
        $w = $this->world;
        echo "🌍 ワールド「{$this->prop('level-name', 'world')}」(シード {$w->seed})、出現地点 {$w->spawnX}, {$w->spawnY}, {$w->spawnZ}\n";
        for ($dx = -3; $dx <= 3; $dx++) for ($dz = -3; $dz <= 3; $dz++) $w->chunk(($w->spawnX >> 4) + $dx, ($w->spawnZ >> 4) + $dz);
        $this->scheduler = new bdsbot\Scheduler($this);
        $this->plugins = new bdsbot\PluginManager($this, $this->root . '/plugins');
        $this->plugins->loadAll();
        $port = $this->propInt('server-port', 19132);
        $this->rak = new RakServer($port, fn() => $this->motd(), function (RakSession $s) { $p = new Player($this); $c = new Connection($s, $this->proto, $p); $p->conn = $c; $this->connecting[spl_object_id($p)] = $p; });
        printf("✅ サーバーを起動しました(%.1f 秒)。統合版の「サーバー」タブから、この端末の IP アドレスとポート %d\n", microtime(true) - $t0, $port);
    }

    private function motd(): string { $port = $this->propInt('server-port', 19132); return 'MCPE;' . str_replace(';', '', $this->motdName) . ';' . Connection::PROTOCOL . ';1.26.60;' . count($this->players) . ';' . $this->propInt('max-players', 20) . ';' . $this->rak->guid . ';' . $this->prop('level-name', 'world') . ';' . ucfirst($this->prop('gamemode', 'survival')) . ";1;$port;$port;0;"; }
    public function difficulty(): int { $d = strtolower($this->prop('difficulty', 'normal')); return match (true) { str_starts_with($d, 'p') || $d === '0' => 0, str_starts_with($d, 'e') || $d === '1' => 1, str_starts_with($d, 'h') || $d === '3' => 3, default => 2 }; }

    /** ループ: 受け取り・ゲームの時間(1/20 秒ごと)・送る */
    public function run(): void {
        $next = microtime(true); $lastSave = microtime(true);
        $stdin = fopen('php://stdin', 'r');
        stream_set_blocking($stdin, false);
        while ($this->running) {
            $wait = max(0, (int)(($next - microtime(true)) * 1000));
            $this->rak->poll(min($wait, 10));
            if (microtime(true) < $next) continue;
            $next += 0.05;
            if (microtime(true) - $next > 2) $next = microtime(true);
            try {
                $this->tick++;
                if ($this->propBool('do-daylight-cycle', true)) $this->world->time++;
                if ($this->tick % 100 === 0) $this->broadcast('set_time', ['time' => $this->world->time & 0x7fffffff], null);
                foreach ($this->connecting as $p) $p->tick();
                foreach ($this->players as $p) $p->tick();
                if ($this->tick % 4 === 0) $this->tickItems();
                $this->scheduler->run($this->tick);
                foreach ($this->players as $p) $p->conn->flush();
                foreach ($this->connecting as $p) $p->conn?->flush();
                $this->rak->tick();
                if (microtime(true) - $lastSave > 60) { $this->save(); $lastSave = microtime(true); }
                $line = fgets($stdin);
                if ($line !== false && trim($line) !== '') { $l = ltrim(trim($line), '/'); if ($l === 'stop') { $this->stop(); break; } Commands::run($this, Commands::console($this), $l); }
            } catch (Throwable $e) { echo "⚠️ tick のエラー: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n"; }
        }
    }

    public function broadcast(string $name, array $params, ?Player $except): void {
        $b = null;
        foreach ($this->players as $p) { if ($p === $except) continue; $b ??= $this->proto->writePacket($name, $params); $p->conn->sendRaw($b); }
    }
    public function message(string $text): void { echo '💬 ' . preg_replace('/§./u', '', $text) . "\n"; foreach ($this->players as $p) $p->sendMessage($text); }
    public function isOpName(string $n): bool { return isset($this->ops[strtolower($n)]); }
    public function saveOps(): void { file_put_contents($this->root . '/ops.txt', implode("\n", array_keys($this->ops)) . "\n"); }
    public function setBlock(int $x, int $y, int $z, int $h): void {
        if (!preg_match('/^(chest|trapped_chest|barrel)$/', $this->registry->name($h))) $this->removeChest($x, $y, $z);
        $this->world->set($x, $y, $z, $h);
        $this->broadcast('update_block', ['position' => self::pos($x, $y, $z), 'block_runtime_id' => $h, 'flags' => ['neighbors' => true, 'network' => true], 'layer' => 0], null);
    }
    public static function pos(int $x, int $y, int $z): array { return ['x' => $x, 'y' => $y, 'z' => $z]; }
    public static function vec(float $x, float $y, float $z): array { return ['x' => $x, 'y' => $y, 'z' => $z]; }

    public function chest(int $x, int $y, int $z, bool $make): ?ChestBox {
        $c = $this->world->chunk($x >> 4, $z >> 4); $k = "$x,$y,$z";
        if (isset($c->chests[$k])) return $c->chests[$k];
        if (!$make) return null;
        $c->dirty = true;
        return $c->chests[$k] = new ChestBox();
    }
    public function removeChest(int $x, int $y, int $z): ?ChestBox {
        $c = $this->world->chunk($x >> 4, $z >> 4); $k = "$x,$y,$z";
        $box = $c->chests[$k] ?? null;
        if (!$box) return null;
        unset($c->chests[$k]); $c->dirty = true;
        foreach ($this->players as $p) if ($p->chest === $box) $p->closeChest(true);
        return $box;
    }

    public function dropItem(Item $item, float $x, float $y, float $z, float $delay): void {
        $id = $this->entityId();
        $bx = (int)floor($x); $bz = (int)floor($z); $by = max(-64, min(320, (int)floor($y)));
        while ($by > -64 && preg_match('/^(air|water|short_grass|tall_grass|snow_layer|dandelion|poppy|torch)$/', $this->registry->name($this->world->get($bx, $by - 1, $bz)))) $by--;
        $d = ['id' => $id, 'item' => $item, 'x' => $x, 'y' => $by + 0.1, 'z' => $z, 'pickupAt' => microtime(true) + $delay, 'born' => microtime(true)];
        $this->items[$id] = $d;
        $this->broadcast('add_item_entity', $this->itemPacket($d), null);
    }
    public function itemPacket(array $d): array { return ['entity_id_self' => $d['id'], 'runtime_entity_id' => $d['id'], 'item' => Item::wire($d['item']), 'position' => self::vec($d['x'], $d['y'], $d['z']), 'velocity' => self::vec(0, 0, 0), 'metadata' => [], 'is_from_fishing' => false]; }
    private function tickItems(): void {
        $now = microtime(true);
        foreach ($this->items as $id => $d) {
            if ($now - $d['born'] > 300) { $this->removeItem($id); continue; }
            if ($now < $d['pickupAt']) continue;
            foreach ($this->players as $p) {
                if (!$p->alive || $p->gamemode === 3) continue;
                $dx = $p->x - $d['x']; $dy = $p->y - $d['y']; $dz = $p->z - $d['z'];
                if ($dx * $dx + $dz * $dz > 2.25 || $dy < -1.5 || $dy > 2.5) continue;
                $changed = []; $before = $d['item']->count;
                $left = $p->inv->add($d['item'], $changed);
                if ($left === $before) continue;
                $this->broadcast('take_item_entity', ['runtime_entity_id' => $id, 'target' => $p->id], null);
                $p->sendSlots($changed);
                $this->removeItem($id);
                if ($left > 0) $this->dropItem($d['item']->copy($left), $d['x'], $d['y'], $d['z'], 1);
                break;
            }
        }
    }
    private function removeItem(int $id): void { if (!isset($this->items[$id])) return; unset($this->items[$id]); $this->broadcast('remove_entity', ['entity_id_self' => $id], null); }

    public function save(): bool {
        $ok = true; $keep = [];
        foreach ($this->players as $p) { $keep += $p->loaded; try { $p->save(); } catch (Throwable $e) { $ok = false; echo "⚠️ {$p->name} を保存できませんでした: {$e->getMessage()}\n"; } }
        try { $this->world->save($keep); } catch (Throwable $e) { $ok = false; echo "⚠️ ワールドを保存できませんでした: {$e->getMessage()}\n"; }
        return $ok;
    }
    public function stop(): void {
        if (!$this->running) return;
        $this->running = false;
        $this->plugins->disableAll();
        foreach ($this->players as $p) $p->leave('サーバーを止めました');
        $ok = $this->save();
        $this->rak->tick();
        echo $ok ? "⏹️ サーバーを止めました(保存済み)\n" : "⏹️ サーバーを止めました(⚠️ 保存できなかった所があります)\n";
    }

    // ---- プラグインから見える所(PMMP と同じ名前) ----
    public function getName(): string { return self::NAME; }
    public function getVersion(): string { return self::VERSION; }
    public function getOnlinePlayers(): array { return array_values($this->players); }
    public function getPlayerExact(string $n): ?Player { foreach ($this->players as $p) if (strcasecmp($p->name, $n) === 0) return $p; return null; }
    public function getPlayerByPrefix(string $n): ?Player { if ($n === '') return null; $e = $this->getPlayerExact($n); if ($e) return $e; $found = array_values(array_filter($this->players, fn($p) => stripos($p->name, $n) === 0)); return count($found) === 1 ? $found[0] : null; }
    public function broadcastMessage(string $m): void { $this->message($m); }
    public function getPluginManager(): bdsbot\PluginManager { return $this->plugins; }
    public function getScheduler(): bdsbot\Scheduler { return $this->scheduler; }
    public function getBlock(int $x, int $y, int $z): string { return $this->registry->name($this->world->get($x, $y, $z)); }
    public function setBlockByName(int $x, int $y, int $z, string $name): bool { $h = $this->registry->block($name); if ($h === null) return false; $this->setBlock($x, $y, $z, $h); return true; }
    public function dispatchCommand(string $line): void { Commands::run($this, Commands::console($this), $line); }
}
