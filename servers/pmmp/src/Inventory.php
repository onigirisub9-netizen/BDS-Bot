<?php
// アイテムと持ち物(自作 Nukkit と同じ決まり: サーバーが正しい持ち物を持ち、操作を確かめてから当てはめる)
declare(strict_types=1);

final class Item {
    static int $next = 1;
    public int $stackId;
    public function __construct(public string $name, public int $id, public int $count, public int $meta = 0, public int $block = 0) { $this->stackId = self::$next++; }
    static function of(Registry $r, string $name, int $count): ?Item {
        $name = preg_replace('/^minecraft:/', '', $name);
        if (!isset($r->itemIds[$name])) return null;
        return new Item($name, $r->itemIds[$name], $count, 0, $r->block($name) ?? 0);
    }
    function copy(int $count): Item { return new Item($this->name, $this->id, $count, $this->meta, $this->block); }
    function same(?Item $o): bool { return $o !== null && $o->id === $this->id && $o->meta === $this->meta && $o->block === $this->block; }
    static function wire(?Item $it): array {
        if ($it === null || $it->count <= 0) return ['network_id' => 0, 'count' => 0, 'metadata' => 0, 'has_stack_id' => false, 'block_runtime_id' => 0];
        return ['network_id' => $it->id, 'count' => $it->count, 'metadata' => $it->meta, 'has_stack_id' => true, 'stack_id' => $it->stackId, 'block_runtime_id' => $it->block,
            'extra' => ['has_nbt' => 'false', 'can_place_on' => [], 'can_destroy' => [], 'blocking_tick' => 0]];
    }
    static function from(Registry $r, array $w, int $count): ?Item {
        $id = to_int($w['network_id'] ?? 0);
        if ($id === 0) return null;
        return new Item($r->itemNames[$id] ?? "#$id", $id, $count, to_int($w['metadata'] ?? 0), to_int($w['block_runtime_id'] ?? 0));
    }
    function toArray(): array { return ['name' => $this->name, 'count' => $this->count, 'metadata' => $this->meta, 'block' => $this->block]; }
    static function fromArray(Registry $r, array $a): ?Item { $it = self::of($r, (string)$a['name'], (int)$a['count']); if ($it) { $it->meta = (int)($a['metadata'] ?? 0); if (!empty($a['block'])) $it->block = (int)$a['block']; } return $it; }
}

final class Fail extends RuntimeException {}

/** チェストの中身(2人で開いても同じ物を見るように、入れ物ごと渡す) */
final class ChestBox { public array $items; public function __construct(?array $items = null) { $this->items = $items ?? array_fill(0, 27, null); } }

final class Inventory {
    public array $inv, $armor, $offhand, $ui = [];
    public ?ChestBox $chest = null;
    public int $selected = 0;
    public function __construct(private Registry $r, private array &$recipes) { $this->inv = array_fill(0, 36, null); $this->armor = array_fill(0, 4, null); $this->offhand = [null]; }
    function held(): ?Item { return $this->inv[$this->selected]; }

    /** 枠の場所 [箱の名前, 番号]。使えない枠は null */
    private function where(array $slotType, int $slot): ?array {
        if ($slot < 0 || $slot > 255) return null;
        switch ((string)($slotType['container_id'] ?? '')) {
            case 'hotbar_and_inventory': case 'hotbar': case 'inventory': return $slot < 36 ? ['inv', $slot] : null;
            case 'armor': return $slot < 4 ? ['armor', $slot] : null;
            case 'offhand': return ['offhand', 0];
            case 'cursor': return $slot === 0 ? ['ui', 0] : null;
            case 'crafting_input': return $slot >= 28 && $slot <= 40 ? ['ui', $slot] : null;
            case 'creative_output': case 'crafting_output': return $slot === 50 ? ['ui', 50] : null;
            case 'container': case 'barrel': case 'shulker': return $this->chest !== null && $slot < count($this->chest->items) ? ['chest', $slot] : null;
        }
        return null;
    }
    private function get(array $w): ?Item { return $w[0] === 'chest' ? $this->chest->items[$w[1]] : ($this->{$w[0]}[$w[1]] ?? null); }
    private function put(array $w, ?Item $it): void {
        if ($it !== null && $it->count <= 0) $it = null;
        if ($w[0] === 'chest') { $this->chest->items[$w[1]] = $it; return; }
        if ($w[0] === 'ui' && $it === null) { unset($this->ui[$w[1]]); return; }
        $this->{$w[0]}[$w[1]] = $it;
    }

    function add(Item $item, ?array &$changed = null): int {
        $left = $item->count; $max = $this->r->maxStack($item->name);
        for ($i = 0; $i < 36 && $left > 0; $i++) { $c = $this->inv[$i]; if ($c && $c->same($item) && $c->count < $max) { $n = min($max - $c->count, $left); $c->count += $n; $left -= $n; if ($changed !== null) $changed[] = $i; } }
        for ($i = 0; $i < 36 && $left > 0; $i++) if ($this->inv[$i] === null) { $n = min($max, $left); $this->inv[$i] = $item->copy($n); $left -= $n; if ($changed !== null) $changed[] = $i; }
        return $left;
    }

    private static function snap(?array $a): ?array { if ($a === null) return null; return array_map(function ($x) { if (!$x) return null; $c = $x->copy($x->count); $c->stackId = $x->stackId; return $c; }, $a); }

    /** 1つ分の要求を当てはめて、返事を返す。$drops に捨てた物 */
    function handle(array $req, bool $creative, bool $workbench, array &$drops): array {
        $b = [self::snap($this->inv), self::snap($this->armor), self::snap($this->offhand), self::snap($this->ui), self::snap($this->chest?->items)];
        $touched = []; $myDrops = []; $crafts = []; $consumed = [];
        try {
            $actions = $req['actions'] ?? [];
            if (count($actions) > 100) throw new Fail('多すぎる');
            foreach ($actions as $a) {
                $type = (string)$a['type_id'];
                $count = array_key_exists('count', $a) ? to_int($a['count']) : 0;
                if (array_key_exists('count', $a) && $count <= 0) throw new Fail('数がおかしい');
                switch ($type) {
                    case 'take': case 'place': {
                        $s = $a['source']; $d = $a['destination'];
                        $ws = $this->where($s['slot_type'], to_int($s['slot'])); $wd = $this->where($d['slot_type'], to_int($d['slot']));
                        if (!$ws || !$wd) throw new Fail('使えない枠');
                        $src = $this->get($ws); $dst = $this->get($wd);
                        if (!$src || $count > $src->count) throw new Fail('移せない');
                        self::checkStack($s, $src); self::checkStack($d, $dst);
                        if (self::isOutput($d)) throw new Fail('できた物の枠');
                        if ($dst && !$src->same($dst)) throw new Fail('違う物');
                        if ($wd[0] === 'armor' && !self::armorFits($wd[1], $src)) throw new Fail('防具の枠');
                        if (($dst ? $dst->count : 0) + $count > $this->r->maxStack($src->name)) throw new Fail('入りきらない');
                        if ($dst) $dst->count += $count; else { $n = $src->copy($count); if ($count === $src->count) $n->stackId = $src->stackId; $this->put($wd, $n); }
                        $src->count -= $count;
                        if ($src->count <= 0) $this->put($ws, null);
                        $this->touch($touched, $s, $ws); $this->touch($touched, $d, $wd);
                        break;
                    }
                    case 'swap': {
                        $s = $a['source']; $d = $a['destination'];
                        $ws = $this->where($s['slot_type'], to_int($s['slot'])); $wd = $this->where($d['slot_type'], to_int($d['slot']));
                        if (!$ws || !$wd || self::isOutput($s) || self::isOutput($d)) throw new Fail('入れかえられない');
                        $src = $this->get($ws); $dst = $this->get($wd);
                        self::checkStack($s, $src); self::checkStack($d, $dst);
                        if (($wd[0] === 'armor' && !self::armorFits($wd[1], $src)) || ($ws[0] === 'armor' && !self::armorFits($ws[1], $dst))) throw new Fail('防具の枠');
                        $this->put($ws, $dst); $this->put($wd, $src);
                        $this->touch($touched, $s, $ws); $this->touch($touched, $d, $wd);
                        break;
                    }
                    case 'drop': case 'destroy': case 'consume': {
                        $s = $a['source'];
                        $ws = $this->where($s['slot_type'], to_int($s['slot']));
                        if (!$ws) throw new Fail('使えない枠');
                        $src = $this->get($ws);
                        if ($src) self::checkStack($s, $src);
                        if (!$src || $count > $src->count) throw new Fail('減らせない');
                        if ($type === 'destroy' && !$creative) throw new Fail('クリエイティブだけ');
                        if ($type === 'consume') { if (($s['slot_type']['container_id'] ?? '') !== 'crafting_input') throw new Fail('材料の枠でない'); $consumed[] = $src->copy($count); }
                        $src->count -= $count;
                        if ($type === 'drop') $myDrops[] = $src->copy($count);
                        if ($src->count <= 0) $this->put($ws, null);
                        $this->touch($touched, $s, $ws);
                        break;
                    }
                    case 'craft_creative': {
                        if (!$creative) throw new Fail('クリエイティブでない');
                        $w = $this->r->creative[to_int($a['item_id'])] ?? null;
                        if (!$w) throw new Fail('一覧にない');
                        $it = Item::from($this->r, $w, 1);
                        $it->count = $this->r->maxStack($it->name);
                        $this->ui[50] = $it;
                        break;
                    }
                    case 'craft_recipe': case 'craft_recipe_auto': {
                        $rec = $this->recipes[to_int($a['recipe_network_id'])] ?? null;
                        if (!$rec) throw new Fail('レシピがない');
                        $times = max(1, min(64, to_int($a['times_crafted'] ?? 1)));
                        if (!$workbench && !self::twoByTwo($rec)) throw new Fail('作業台が要る');
                        $have = [];
                        foreach ($this->ui as $slot => $it) if ($workbench ? ($slot >= 32 && $slot <= 40) : ($slot >= 28 && $slot <= 31)) $have[] = $it->copy($it->count);
                        if (!self::covers($rec, $times, $have)) throw new Fail('材料が足りない');
                        $out = $rec['output'][0];
                        $crafts[] = [$rec, $times];
                        $this->ui[50] = Item::from($this->r, $out, to_int($out['count']) * $times);
                        break;
                    }
                    case 'results_deprecated': case 'create': case 'mine_block': case 'non_implemented': case 'optional': break;
                    default: throw new Fail("まだ対応していない: $type");
                }
            }
            if ($crafts) { $pool = array_map(fn($i) => $i->copy($i->count), $consumed); foreach ($crafts as [$rec, $t]) if (!self::covers($rec, $t, $pool)) throw new Fail('材料が使われていない'); }
        } catch (Fail | TypeError $e) {
            [$this->inv, $this->armor, $this->offhand, $this->ui] = [$b[0], $b[1], $b[2], $b[3] ?? []];
            if ($this->chest !== null && $b[4] !== null) $this->chest->items = $b[4];
            return ['status' => 'error', 'request_id' => $req['request_id']];
        }
        unset($this->ui[50]);
        foreach ($myDrops as $d) $drops[] = $d;
        $containers = [];
        foreach ($touched as [$slotType, $list]) {
            $slots = [];
            foreach ($list as $w) { $it = $this->get($w); $slots[] = ['slot' => $w[1], 'hotbar_slot' => $w[1], 'count' => $it ? $it->count : 0, 'item_stack_id' => $it ? $it->stackId : 0, 'custom_name' => '', 'filtered_custom_name' => '', 'durability_correction' => 0]; }
            $containers[] = ['slot_type' => $slotType, 'slots' => $slots];
        }
        return ['status' => 'ok', 'request_id' => $req['request_id'], 'containers' => $containers];
    }

    private function touch(array &$touched, array $info, array $w): void {
        $k = (string)$info['slot_type']['container_id'];
        $touched[$k] ??= [$info['slot_type'], []];
        foreach ($touched[$k][1] as $x) if ($x === $w) return;
        $touched[$k][1][] = $w;
    }
    /** 要求に書かれた束の番号が、今その枠にある物と合っているか(正の番号のときだけ。負の番号は同じ要求の中の予想の番号) */
    static function checkStack(array $info, ?Item $it): void {
        $id = to_int($info['stack_id'] ?? 0);
        if ($id > 0 && $it !== null && $it->stackId !== $id) throw new Fail('枠の中身が変わっている');
    }

    static function isOutput(array $info): bool { $id = $info['slot_type']['container_id'] ?? ''; return $id === 'creative_output' || $id === 'crafting_output'; }
    static function armorFits(int $slot, ?Item $it): bool { if (!$it) return true; return (bool)preg_match(['/helmet|carved_pumpkin|_head$|skull/', '/chestplate|elytra/', '/leggings/', '/boots/'][$slot], $it->name); }
    static function valid(mixed $i): bool { return is_array($i) && ($i['type'] ?? '') !== 'invalid' && to_int($i['count'] ?? 0) > 0; }
    static function twoByTwo(array $rec): bool { if (isset($rec['width'])) return to_int($rec['width']) <= 2 && to_int($rec['height']) <= 2; return count(array_filter($rec['input'] ?? [], [self::class, 'valid'])) <= 4; }
    static function covers(array $rec, int $times, array &$pool): bool {
        foreach ($rec['input'] ?? [] as $want) {
            if (!self::valid($want)) continue;
            $need = to_int($want['count']) * $times;
            foreach ($pool as $h) { if ($need <= 0) break; if ($h->count <= 0 || !self::matches($want, $h)) continue; $n = min($h->count, $need); $h->count -= $n; $need -= $n; }
            if ($need > 0) return false;
        }
        return true;
    }
    static function matches(array $want, Item $it): bool {
        if (isset($want['name'])) return preg_replace(['/^minecraft:/', '/:\d+$/'], '', (string)$want['name']) === $it->name;
        if (isset($want['tag'])) { $t = preg_replace('/^minecraft:/', '', (string)$want['tag']); $n = $it->name;
            return match ($t) { 'planks' => str_ends_with($n, '_planks'), 'logs' => (bool)preg_match('/(_log|_wood|_stem|_hyphae)$/', $n), 'logs_that_burn' => (bool)preg_match('/(_log|_wood)$/', $n) && !preg_match('/crimson|warped/', $n),
                'wooden_slabs' => str_ends_with($n, '_slab') && (bool)preg_match('/oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|crimson|warped/', $n), 'wool' => str_ends_with($n, '_wool'), 'coals' => $n === 'coal' || $n === 'charcoal',
                'stone_tool_materials', 'stone_crafting_materials' => in_array($n, ['cobblestone', 'cobbled_deepslate', 'blackstone'], true), default => str_contains($n, rtrim($t, 's')) }; }
        return false;
    }
    function returnUi(?array &$changed = null): array { $over = []; foreach ($this->ui as $slot => $it) if ($slot !== 50) { $left = $this->add($it, $changed); if ($left > 0) $over[] = $it->copy($left); } $this->ui = []; return $over; }
    function toArray(): array { $f = fn($a) => array_map(fn($x) => $x?->toArray(), $a); return ['inv' => $f($this->inv), 'armor' => $f($this->armor), 'offhand' => $f($this->offhand), 'selected' => $this->selected]; }
    function load(?array $a): void {
        if (!$a) return;
        foreach (['inv', 'armor', 'offhand'] as $k) foreach ($a[$k] ?? [] as $i => $x) if ($x && $i < count($this->{$k})) $this->{$k}[$i] = Item::fromArray($this->r, $x);
        $s = (int)($a['selected'] ?? 0); $this->selected = $s >= 0 && $s <= 8 ? $s : 0;
    }
}
