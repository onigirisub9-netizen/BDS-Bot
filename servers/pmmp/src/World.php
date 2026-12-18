<?php
// ブロックの表・チャンク・地形・ワールド(自作 Nukkit と同じ作り。同じシードなら同じ地形)
declare(strict_types=1);

final class Registry {
    public int $air;
    public array $defaults = [];
    public array $names = [];
    public array $states = [];
    private array $byKey = [];
    public array $itemIds = [];
    public array $itemNames = [];
    public array $stack = [];
    public array $creative = [];

    public function __construct() {
        $b = json_decode(gzdecode(file_get_contents(self::dataFile('block_states'))), true);
        $this->air = (int)$b['air'];
        foreach ($b['defaults'] as $n => $h) $this->defaults[$n] = (int)$h;
        foreach ($b['states'] as [$h, $n, $st]) { $h = (int)$h; $this->names[$h] = $n; $this->states[$h] = $st; $this->byKey[self::key($n, $st)] = $h; }
        $it = json_decode(gzdecode(file_get_contents(self::dataFile('items'))), true);
        foreach ($it['items'] as [$n, $id]) { $this->itemIds[$n] = (int)$id; $this->itemNames[(int)$id] = $n; }
        $this->stack = $it['stack'];
        $cc = load_data('creative_content');
        foreach ($cc['items'] as $e) $this->creative[(int)$e['entry_id']] = $e['item'];
    }
    static function dataFile(string $n): string { $d = getenv('BDS_DATA') ?: (__DIR__ . '/../data'); if (!is_file("$d/$n.json.gz")) $d = __DIR__ . '/../../../mcserver/data/1.26.60'; return "$d/$n.json.gz"; }
    static function key(string $n, array $st): string { ksort($st); $s = $n; foreach ($st as $k => $v) $s .= "|$k=" . (is_bool($v) ? (int)$v : $v); return $s; }
    public function block(string $name, array $st = []): ?int {
        $name = preg_replace('/^minecraft:/', '', $name);
        $base = $this->defaults[$name] ?? null;
        if ($base === null || !$st) return $base;
        return $this->byKey[self::key($name, array_merge($this->states[$base], $st))] ?? $base;
    }
    public function withStates(int $h, array $st): int { $n = $this->names[$h] ?? null; if ($n === null) return $h; return $this->byKey[self::key($n, array_merge($this->states[$h], $st))] ?? $h; }
    public function name(int $h): string { return $this->names[$h] ?? 'unknown'; }
    public function st(int $h): array { return $this->states[$h] ?? []; }
    public function maxStack(string $item): int { return (int)($this->stack[$item] ?? 64); }
}

final class Chunk {
    const MIN_Y = -64, SECTIONS = 24;
    /** 段ごと: [palette(番号の一覧), data(4096 の添え字の文字列 2 バイトずつ) か null] */
    public array $pal = [];
    public array $data = [];
    public bool $dirty = false;
    public float $lastUsed;
    public ?array $cache = null;
    public int $biome = 1;
    public array $chests = []; // "x,y,z" -> ChestBox
    public function __construct(public int $x, public int $z, public int $air) { $this->lastUsed = microtime(true); }
    static function idx(int $x, int $y, int $z): int { return ($x << 8) | ($z << 4) | ($y & 15); }
    public function get(int $x, int $y, int $z): int {
        $si = ($y - self::MIN_Y) >> 4;
        if ($si < 0 || $si >= self::SECTIONS || !isset($this->pal[$si])) return $this->air;
        $d = $this->data[$si];
        if ($d === null) return $this->pal[$si][0];
        $i = self::idx($x, $y, $z) * 2;
        return $this->pal[$si][ord($d[$i]) | (ord($d[$i + 1]) << 8)];
    }
    public function set(int $x, int $y, int $z, int $h): void {
        $si = ($y - self::MIN_Y) >> 4;
        if ($si < 0 || $si >= self::SECTIONS) return;
        if (!isset($this->pal[$si])) { if ($h === $this->air) return; $this->pal[$si] = [$this->air]; $this->data[$si] = null; }
        $k = array_search($h, $this->pal[$si], true);
        if ($k === false) { $this->pal[$si][] = $h; $k = count($this->pal[$si]) - 1; }
        if ($this->data[$si] === null) { if ($k === 0) return; $this->data[$si] = str_repeat("\0", 8192); }
        $i = self::idx($x, $y, $z) * 2;
        $this->data[$si][$i] = chr($k & 0xff);
        $this->data[$si][$i + 1] = chr($k >> 8);
        $this->cache = null;
    }
    public function top(int $x, int $z): int {
        for ($si = self::SECTIONS - 1; $si >= 0; $si--) { if (!isset($this->pal[$si])) continue; for ($y = 15; $y >= 0; $y--) if ($this->get($x, self::MIN_Y + $si * 16 + $y, $z) !== $this->air) return self::MIN_Y + $si * 16 + $y; }
        return PHP_INT_MIN;
    }
    /** 使っている番号だけの一覧と添え字 */
    private function compact(int $si): array {
        $map = []; $p = []; $idx = [];
        $d = $this->data[$si];
        for ($i = 0; $i < 4096; $i++) {
            $h = $d === null ? $this->pal[$si][0] : $this->pal[$si][ord($d[$i * 2]) | (ord($d[$i * 2 + 1]) << 8)];
            if (!isset($map[$h])) { $map[$h] = count($p); $p[] = $h; }
            $idx[$i] = $map[$h];
        }
        return [$p, $idx];
    }
    /** 通信の形: [段の数, payload] */
    public function encode(): array {
        if ($this->cache !== null) return $this->cache;
        $w = new Writer();
        $count = 0; $cs = [];
        for ($si = 0; $si < self::SECTIONS; $si++) { if (!isset($this->pal[$si])) continue; $cs[$si] = $this->compact($si); if (count($cs[$si][0]) > 1 || $cs[$si][0][0] !== $this->air) $count = $si + 1; }
        for ($si = 0; $si < $count; $si++) {
            $w->u8(9)->u8(1)->u8(($si + (self::MIN_Y >> 4)) & 0xff);
            if (!isset($cs[$si])) { $w->u8(1)->zigzag32($this->air); continue; }
            [$p, $idx] = $cs[$si];
            if (count($p) === 1) { $w->u8(1)->zigzag32($p[0]); continue; }
            $bits = 1; while ((1 << $bits) < count($p)) $bits++;
            foreach ([1, 2, 3, 4, 5, 6, 8, 16] as $a) if ($a >= $bits) { $bits = $a; break; }
            $per = intdiv(32, $bits); $words = intdiv(4096 + $per - 1, $per);
            $w->u8(($bits << 1) | 1);
            $pos = 0;
            for ($i = 0; $i < $words; $i++) { $word = 0; for ($b = 0; $b < $per && $pos < 4096; $b++) $word |= $idx[$pos++] << ($b * $bits); $w->i32le($word); }
            $w->zigzag32(count($p));
            foreach ($p as $h) $w->zigzag32($h);
        }
        for ($si = 0; $si < self::SECTIONS; $si++) $w->u8(1)->zigzag32($this->biome);
        $w->u8(0);
        return $this->cache = [$count, $w->buf];
    }
    public function save(): string { return serialize(['pal' => $this->pal, 'data' => $this->data, 'biome' => $this->biome, 'chests' => array_map(fn($c) => array_map(fn($i) => $i?->toArray(), $c->items), $this->chests)]); }
    public static function load(int $x, int $z, int $air, string $s, Registry $r): Chunk {
        $c = new Chunk($x, $z, $air);
        $d = unserialize($s, ['allowed_classes' => false]);
        $c->pal = $d['pal']; $c->data = $d['data']; $c->biome = $d['biome'];
        foreach ($d['chests'] ?? [] as $k => $items) $c->chests[$k] = new ChestBox(array_map(fn($a) => $a ? Item::fromArray($r, $a) : null, $items));
        return $c;
    }
}

final class TerrainGenerator {
    const SEA = 62;
    private array $B = [];
    public function __construct(private Registry $r, public int $seed, public string $type) {
        foreach (['air' => 'air', 'bedrock' => 'bedrock', 'stone' => 'stone', 'deepslate' => 'deepslate', 'dirt' => 'dirt', 'grass' => 'grass_block', 'sand' => 'sand', 'sandstone' => 'sandstone', 'gravel' => 'gravel', 'water' => 'water', 'snow' => 'snow_layer',
            'oakLog' => 'oak_log', 'oakLeaves' => 'oak_leaves', 'birchLog' => 'birch_log', 'birchLeaves' => 'birch_leaves', 'shortGrass' => 'short_grass', 'dandelion' => 'dandelion', 'poppy' => 'poppy',
            'coal' => 'coal_ore', 'iron' => 'iron_ore', 'copper' => 'copper_ore', 'gold' => 'gold_ore', 'redstone' => 'redstone_ore', 'lapis' => 'lapis_ore', 'dCoal' => 'deepslate_coal_ore', 'dIron' => 'deepslate_iron_ore',
            'dGold' => 'deepslate_gold_ore', 'dRedstone' => 'deepslate_redstone_ore', 'dLapis' => 'deepslate_lapis_ore', 'dDiamond' => 'deepslate_diamond_ore', 'lava' => 'lava'] as $k => $n) {
            $h = $k === 'air' ? $r->air : $r->block($n);
            if ($h === null) throw new RuntimeException("ブロックがない: $n");
            $this->B[$k] = $h;
        }
    }
    static function hash3(int $seed, int $x, int $y, int $z): float {
        $h = i32($seed) ^ imul32($x, 374761393) ^ imul32($y, 668265263) ^ imul32($z, 2147483647);
        $h = i32($h);
        $h = imul32($h ^ (($h & 0xffffffff) >> 13), 1274126177);
        $h = $h ^ (($h & 0xffffffff) >> 16);
        return ($h & 0xffffffff) / 4294967296;
    }
    static function smooth(float $t): float { return $t * $t * (3 - 2 * $t); }
    static function noise2(int $seed, float $x, float $z): float {
        $x0 = (int)floor($x); $z0 = (int)floor($z);
        $fx = self::smooth($x - $x0); $fz = self::smooth($z - $z0);
        $a = self::hash3($seed, $x0, 0, $z0); $b = self::hash3($seed, $x0 + 1, 0, $z0); $c = self::hash3($seed, $x0, 0, $z0 + 1); $d = self::hash3($seed, $x0 + 1, 0, $z0 + 1);
        return ($a + ($b - $a) * $fx + ($c - $a) * $fz + ($a - $b - $c + $d) * $fx * $fz) * 2 - 1;
    }
    static function fbm(int $seed, float $x, float $z, int $oct): float { $sum = 0; $amp = 1; $norm = 0; $f = 1; for ($i = 0; $i < $oct; $i++) { $sum += self::noise2($seed + $i * 1013, $x * $f, $z * $f) * $amp; $norm += $amp; $amp *= 0.5; $f *= 2; } return $sum / $norm; }
    public function height(int $x, int $z): int {
        if ($this->type === 'flat') return Chunk::MIN_Y + 3;
        $s = $this->seed;
        $c = self::fbm($s, $x / 320, $z / 320, 4); $hl = self::fbm($s + 77, $x / 70, $z / 70, 4); $m = max(0, self::fbm($s + 555, $x / 220, $z / 220, 3) - 0.15);
        return (int)floor(self::SEA + 2 + $c * 26 + $hl * 7 + $m * $m * 260);
    }
    private function biomeAt(int $x, int $z, int $h): int { if ($this->type === 'flat') return 1; if ($h < self::SEA - 3) return 0; if ($h <= self::SEA + 1) return 16; if ($h > 110) return 34; return self::fbm($this->seed + 999, $x / 150, $z / 150, 2) > 0.1 ? 4 : 1; }
    public function generate(int $cx, int $cz): Chunk {
        $B = $this->B; $c = new Chunk($cx, $cz, $B['air']);
        if ($this->type === 'flat') { for ($x = 0; $x < 16; $x++) for ($z = 0; $z < 16; $z++) { $c->set($x, -64, $z, $B['bedrock']); $c->set($x, -63, $z, $B['dirt']); $c->set($x, -62, $z, $B['dirt']); $c->set($x, -61, $z, $B['grass']); } return $c; }
        $s = $this->seed; $heights = []; $biome = 1;
        for ($x = 0; $x < 16; $x++) for ($z = 0; $z < 16; $z++) {
            $wx = $cx * 16 + $x; $wz = $cz * 16 + $z;
            $h = $this->height($wx, $wz); $heights[$x * 16 + $z] = $h;
            $bi = $this->biomeAt($wx, $wz, $h); if ($x === 8 && $z === 8) $biome = $bi;
            $beach = $h <= self::SEA + 1;
            for ($y = Chunk::MIN_Y; $y <= $h; $y++) {
                if ($y === Chunk::MIN_Y || ($y < Chunk::MIN_Y + 4 && self::hash3($s, $wx, $y, $wz) < 0.5)) $bl = $B['bedrock'];
                elseif ($y < $h - 3) $bl = $y < 0 ? $B['deepslate'] : $B['stone'];
                elseif ($beach) $bl = $y >= $h - 1 ? $B['sand'] : $B['sandstone'];
                elseif ($h > 110) $bl = $B['stone'];
                else $bl = $y === $h ? $B['grass'] : $B['dirt'];
                if ($bl === $B['stone'] || $bl === $B['deepslate']) $bl = $this->ore($wx, $y, $wz, $bl);
                $c->set($x, $y, $z, $bl);
            }
            for ($y = $h + 1; $y <= self::SEA; $y++) $c->set($x, $y, $z, $B['water']);
            if ($h < self::SEA - 3) $c->set($x, $h, $z, self::hash3($s, $wx, 1, $wz) < 0.3 ? $B['gravel'] : $B['sand']);
            if ($h > 118) $c->set($x, $h + 1, $z, $B['snow']);
            if (!$beach && $h <= 110 && $h >= self::SEA) { $rr = self::hash3($s + 5, $wx, $h, $wz); if ($rr < 0.08) $c->set($x, $h + 1, $z, $B['shortGrass']); elseif ($rr < 0.088) $c->set($x, $h + 1, $z, $B['dandelion']); elseif ($rr < 0.094) $c->set($x, $h + 1, $z, $B['poppy']); }
        }
        $c->biome = $biome;
        for ($x = 2; $x < 14; $x++) for ($z = 2; $z < 14; $z++) {
            $wx = $cx * 16 + $x; $wz = $cz * 16 + $z; $h = $heights[$x * 16 + $z];
            if ($h <= self::SEA + 1 || $h > 105) continue;
            $forest = $this->biomeAt($wx, $wz, $h) === 4;
            if (self::hash3($s + 31, $wx, 0, $wz) > ($forest ? 0.035 : 0.004)) continue;
            $birch = self::hash3($s + 32, $wx, 0, $wz) < 0.3;
            $this->tree($c, $x, $h + 1, $z, $birch ? $B['birchLog'] : $B['oakLog'], $birch ? $B['birchLeaves'] : $B['oakLeaves'], 4 + (int)floor(self::hash3($s + 33, $wx, 0, $wz) * 3));
        }
        $c->cache = null;
        return $c;
    }
    private function ore(int $x, int $y, int $z, int $base): int {
        $B = $this->B; $r = self::hash3($this->seed + 7, $x, $y, $z); $deep = $base === $B['deepslate'];
        if ($r < 0.012 && $y < 128) return $deep ? $B['dCoal'] : $B['coal'];
        if ($r < 0.019 && $y < 64) return $deep ? $B['dIron'] : $B['iron'];
        if ($r < 0.023 && $y < 48 && $y > -16) return $B['copper'];
        if ($r < 0.0255 && $y < 32) return $deep ? $B['dGold'] : $B['gold'];
        if ($r < 0.029 && $y < 16) return $deep ? $B['dRedstone'] : $B['redstone'];
        if ($r < 0.0305 && $y < 32) return $deep ? $B['dLapis'] : $B['lapis'];
        if ($r < 0.0317 && $y < 0) return $B['dDiamond'];
        if ($r < 0.0322 && $y < -54) return $B['lava'];
        return $base;
    }
    private function tree(Chunk $c, int $x, int $y, int $z, int $log, int $leaves, int $height): void {
        for ($dy = $height - 3; $dy <= $height; $dy++) { $rad = $dy >= $height - 1 ? 1 : 2; for ($dx = -$rad; $dx <= $rad; $dx++) for ($dz = -$rad; $dz <= $rad; $dz++) { if (abs($dx) === $rad && abs($dz) === $rad && ($dy === $height || self::hash3($this->seed, $x + $dx, $y + $dy, $z + $dz) < 0.5)) continue; if ($c->get($x + $dx, $y + $dy, $z + $dz) === $this->B['air']) $c->set($x + $dx, $y + $dy, $z + $dz, $leaves); } }
        for ($dy = 0; $dy < $height; $dy++) $c->set($x, $y + $dy, $z, $log);
        $c->set($x, $y - 1, $z, $this->B['dirt']);
    }
}

final class World {
    public TerrainGenerator $gen;
    public int $seed; public string $type; public int $time = 1000;
    public int $spawnX = 0, $spawnY = 64, $spawnZ = 0;
    public array $chunks = [];
    public function __construct(public Registry $r, public string $dir, ?int $seed, string $type) {
        @mkdir("$dir/chunks", 0777, true); @mkdir("$dir/players", 0777, true);
        $f = "$dir/level.json";
        if (is_file($f)) { $l = json_decode(file_get_contents($f), true); $this->seed = (int)$l['seed']; $this->type = $l['type']; $this->time = (int)$l['time']; [$this->spawnX, $this->spawnY, $this->spawnZ] = [$l['spawn']['x'], $l['spawn']['y'], $l['spawn']['z']]; $this->gen = new TerrainGenerator($r, $this->seed, $this->type); }
        else { $this->seed = $seed ?? random_int(0, 0x7fffffff); $this->type = $type; $this->gen = new TerrainGenerator($r, $this->seed, $type); $this->findSpawn(); }
        $this->saveLevel();
    }
    private function findSpawn(): void {
        for ($rad = 0; $rad < 4000; $rad += 16) foreach ([[$rad, 0], [0, $rad], [-$rad, 0], [0, -$rad], [$rad, $rad], [-$rad, -$rad]] as [$x, $z]) { $h = $this->gen->height($x, $z); if ($h > 63 && $h < 100) { [$this->spawnX, $this->spawnY, $this->spawnZ] = [$x, $h + 1, $z]; return; } }
        $this->spawnY = $this->gen->height(0, 0) + 1;
    }
    public function chunk(int $cx, int $cz): Chunk {
        $k = "$cx,$cz";
        if (isset($this->chunks[$k])) { $this->chunks[$k]->lastUsed = microtime(true); return $this->chunks[$k]; }
        $f = "{$this->dir}/chunks/$cx.$cz.bin.gz";
        $c = null;
        if (is_file($f)) { try { $c = Chunk::load($cx, $cz, $this->r->air, gzdecode(file_get_contents($f)), $this->r); } catch (Throwable $e) { echo "⚠️ チャンク $k が読めないので作り直す\n"; } }
        return $this->chunks[$k] = $c ?? $this->gen->generate($cx, $cz);
    }
    public function get(int $x, int $y, int $z): int { if ($y < -64 || $y > 319) return $this->r->air; return $this->chunk($x >> 4, $z >> 4)->get($x & 15, $y, $z & 15); }
    public function set(int $x, int $y, int $z, int $h): void { if ($y < -64 || $y > 319) return; $c = $this->chunk($x >> 4, $z >> 4); $c->set($x & 15, $y, $z & 15, $h); $c->dirty = true; }
    public function saveLevel(): void { self::atomic("{$this->dir}/level.json", json_encode(['seed' => $this->seed, 'type' => $this->type, 'time' => $this->time, 'spawn' => ['x' => $this->spawnX, 'y' => $this->spawnY, 'z' => $this->spawnZ]])); }
    public function save(array $keep): int {
        $n = 0; $now = microtime(true);
        foreach ($this->chunks as $k => $c) {
            if ($c->dirty) { self::atomic("{$this->dir}/chunks/{$c->x}.{$c->z}.bin.gz", gzencode($c->save(), 6)); $c->dirty = false; $n++; }
            if (!isset($keep[$k]) && $now - $c->lastUsed > 60) unset($this->chunks[$k]);
        }
        $this->saveLevel();
        return $n;
    }
    public function playerFile(string $key): string { $h = bin2hex($key); if (strlen($h) > 200) $h = 'h' . hash('sha256', $h); return "{$this->dir}/players/$h.json"; }
    static function atomic(string $f, string $data): void { $t = $f . '.' . getmypid() . '.' . bin2hex(random_bytes(4)) . '.tmp'; file_put_contents($t, $data); rename($t, $f); }
}
