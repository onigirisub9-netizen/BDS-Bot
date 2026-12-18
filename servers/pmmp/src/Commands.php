<?php
// コマンド(/help など)と、壊したときに落ちる物
declare(strict_types=1);

use bdsbot\CommandSender;
use bdsbot\PlayerCommandPreprocessEvent;

final class Commands {
    const LIST = [
        ['help', 'コマンドの一覧', '', false], ['list', '入っている人', '', false], ['me', '動作を言う', '<文>', false], ['tell', '1人だけに話す', '<名前> <文>', false],
        ['seed', 'ワールドのシード', '', false], ['spawn', '出現地点に戻る', '', false], ['pos', '今の場所', '', false], ['plugins', 'プラグインの一覧', '', false],
        ['gamemode', 'ゲームモードを変える', '<survival|creative|adventure|spectator> [名前]', true], ['tp', '移動する', '<x> <y> <z> | <名前> | <名前> <名前>', true],
        ['time', '時刻を変える', 'set <day|night|数> | add <数>', true], ['give', 'アイテムを渡す', '<名前> <アイテム> [数]', true], ['clear', '持ち物を空にする', '[名前]', true],
        ['kill', '倒す', '[名前]', true], ['setworldspawn', '出現地点を今の場所にする', '', true], ['say', '全員に知らせる', '<文>', true], ['kick', '追い出す', '<名前> [理由]', true],
        ['op', 'OP にする', '<名前>', true], ['deop', 'OP を外す', '<名前>', true], ['setblock', 'ブロックを置く', '<x> <y> <z> <ブロック>', true], ['save', 'すぐ保存する', '', true], ['stop', 'サーバーを止める', '', true],
    ];
    const DAMAGE = ['wooden_sword' => 4, 'golden_sword' => 4, 'stone_sword' => 5, 'iron_sword' => 6, 'diamond_sword' => 7, 'netherite_sword' => 8, 'wooden_axe' => 3, 'golden_axe' => 3, 'stone_axe' => 4, 'iron_axe' => 5, 'diamond_axe' => 6, 'netherite_axe' => 7, 'trident' => 8, 'mace' => 6];

    static function console(Server $s): CommandSender {
        return new class($s) implements CommandSender {
            public function __construct(private Server $s) {}
            public function getName(): string { return 'サーバー'; }
            public function sendMessage(string $m): void { echo '  ' . preg_replace('/§./u', '', $m) . "\n"; }
            public function isOp(): bool { return true; }
        };
    }
    static function gamemodeOf(string $s): int { $s = strtolower($s); return match (true) { str_starts_with($s, 'c') || $s === '1' => 1, str_starts_with($s, 'a') || $s === '2' => 2, str_starts_with($s, 'sp') || $s === '3' => 3, default => 0 }; }
    static function damage(string $held): float { return (float)(self::DAMAGE[$held] ?? 1); }
    static function tokens(string $line): array { preg_match_all('/"([^"]*)"|(\S+)/u', trim($line), $m, PREG_SET_ORDER); return array_map(fn($x) => ($x[1] ?? '') !== '' ? $x[1] : $x[2], $m); }

    static function run(Server $s, CommandSender $who, string $line): void {
        $t = self::tokens($line);
        if (!$t) return;
        $name = strtolower(array_shift($t));
        echo "⌨️ {$who->getName()}: /$line\n";
        if ($who instanceof Player && $s->plugins->callEvent(new PlayerCommandPreprocessEvent($who, "/$line"))->isCancelled()) return;
        if ($s->plugins->dispatch($who, $name, $t)) return;
        if ($name === 'teleport') $name = 'tp';
        $def = null; foreach (self::LIST as $d) if ($d[0] === $name) $def = $d;
        if (!$def) { $who->sendMessage("§c知らないコマンドです: /$name(/help で一覧)"); return; }
        if ($def[3] && !$who->isOp()) { $who->sendMessage('§cこのコマンドは OP だけが使えます'); return; }
        try { self::exec($s, $who, $name, $t); } catch (Throwable $e) { $who->sendMessage('§cコマンドのエラー: ' . $e->getMessage()); }
    }

    private static function exec(Server $s, CommandSender $who, string $name, array $a): void {
        $me = $who instanceof Player ? $who : null;
        $find = fn(?string $n) => $n === null ? null : $s->getPlayerByPrefix($n);
        switch ($name) {
            case 'help': foreach (self::LIST as $d) if (!$d[3] || $who->isOp()) $who->sendMessage("§e/{$d[0]}" . ($d[2] ? " {$d[2]}" : '') . "§7 - {$d[1]}"); foreach ($s->plugins->commands as $n => [$p, $c]) $who->sendMessage("§b/$n§7 - " . $c->getDescription()); return;
            case 'list': $n = array_map(fn($p) => $p->name, array_values($s->players)); $who->sendMessage('§a' . count($n) . '/' . $s->propInt('max-players', 20) . ' 人: §f' . implode(', ', $n)); return;
            case 'me': $s->message('* ' . $who->getName() . ' ' . implode(' ', $a)); return;
            case 'tell': $t = $find($a[0] ?? null); if (!$t) { $who->sendMessage('§cその人はいません'); return; } $msg = implode(' ', array_slice($a, 1)); $t->sendMessage("§7{$who->getName()} からのささやき: $msg"); $who->sendMessage("§7{$t->name} へ: $msg"); return;
            case 'seed': $who->sendMessage('シード: §a' . $s->world->seed); return;
            case 'pos': if ($me) $who->sendMessage('今の場所: §a' . floor($me->x) . ', ' . floor($me->y) . ', ' . floor($me->z)); return;
            case 'plugins': if (!$s->plugins->plugins) $who->sendMessage('プラグインはありません(plugins フォルダに置く)'); foreach ($s->plugins->plugins as $p) $who->sendMessage(($p->enabled ? '§a✓ ' : '§c✗ ') . $p->getName() . ' ' . ($p->description['version'] ?? '')); return;
            case 'spawn': $t = isset($a[0]) && $who->isOp() ? $find($a[0]) : $me; if (!$t) { $who->sendMessage('§cその人はいません'); return; } $w = $s->world; $t->teleport($w->spawnX + 0.5, (float)$w->spawnY, $w->spawnZ + 0.5); $t->sendMessage('§a出現地点に戻りました'); return;
            case 'gamemode': if (!isset($a[0])) { $who->sendMessage('§c使い方: /gamemode <survival|creative|adventure|spectator> [名前]'); return; } $m = self::gamemodeOf($a[0]); $t = isset($a[1]) ? $find($a[1]) : $me; if (!$t) { $who->sendMessage('§cその人はいません'); return; } $t->setGamemode($m); $t->sendMessage('§aゲームモードを ' . Player::GM[$m] . ' にしました'); if ($t !== $me) $who->sendMessage("§a{$t->name} を " . Player::GM[$m] . ' にしました'); return;
            case 'tp':
                if (count($a) >= 3 && count($a) <= 4) { $t = count($a) === 4 ? $find($a[0]) : $me; if (!$t) { $who->sendMessage('§cその人はいません'); return; } $o = count($a) - 3; $x = self::num($a[$o], $t->x); $y = self::num($a[$o + 1], $t->y); $z = self::num($a[$o + 2], $t->z); if (!is_finite($x + $y + $z) || abs($x) > 3e7 || abs($z) > 3e7 || $y < -64 || $y > 1000) { $who->sendMessage('§c座標が読めません'); return; } $t->teleport($x, $y, $z); $who->sendMessage(sprintf('§a%s を %.1f, %.1f, %.1f に移しました', $t->name, $x, $y, $z)); return; }
                if (count($a) === 1 || count($a) === 2) { $from = count($a) === 2 ? $find($a[0]) : $me; $to = $find($a[count($a) - 1]); if (!$from || !$to) { $who->sendMessage('§cその人はいません'); return; } $from->teleport($to->x, $to->y, $to->z); $who->sendMessage("§a{$from->name} を {$to->name} の所に移しました"); return; }
                $who->sendMessage('§c使い方: /tp <x> <y> <z> か /tp <名前>'); return;
            case 'time': $named = ['day' => 1000, 'noon' => 6000, 'sunset' => 12000, 'night' => 13000, 'midnight' => 18000, 'sunrise' => 23000]; if (count($a) < 2) { $who->sendMessage('§c使い方: /time set day'); return; } $v = $named[$a[1]] ?? (int)$a[1]; if ($a[0] === 'add') $s->world->time += $v; else $s->world->time = intdiv($s->world->time, 24000) * 24000 + $v; $s->broadcast('set_time', ['time' => $s->world->time & 0x7fffffff], null); $who->sendMessage('§a時刻を ' . ($s->world->time % 24000) . ' にしました'); return;
            case 'give': $t = $find($a[0] ?? null); if (!$t || !isset($a[1])) { $who->sendMessage('§c使い方: /give <名前> <アイテム> [数]'); return; } $n = isset($a[2]) ? max(1, min(64 * 36, (int)$a[2])) : 1; if (!Item::of($s->registry, $a[1], 1)) { $who->sendMessage("§cアイテム {$a[1]} はありません"); return; } $g = $t->giveItem($a[1], $n); $who->sendMessage("§a{$t->name} に {$a[1]} を $g 個渡しました"); return;
            case 'clear': $t = isset($a[0]) ? $find($a[0]) : $me; if (!$t) { $who->sendMessage('§cその人はいません'); return; } $t->inv->inv = array_fill(0, 36, null); $t->inv->armor = array_fill(0, 4, null); $t->inv->offhand = [null]; $t->sendInventory(); $who->sendMessage("§a{$t->name} の持ち物を空にしました"); return;
            case 'kill': $t = isset($a[0]) ? $find($a[0]) : $me; if (!$t) { $who->sendMessage('§cその人はいません'); return; } $g = $t->gamemode; $t->gamemode = 0; $t->damage(1000, 'は倒された'); $t->gamemode = $g; return;
            case 'setworldspawn': if ($me) { [$s->world->spawnX, $s->world->spawnY, $s->world->spawnZ] = [(int)floor($me->x), (int)floor($me->y), (int)floor($me->z)]; $who->sendMessage('§a出現地点を変えました'); } return;
            case 'say': $s->message("§d[{$who->getName()}] " . implode(' ', $a)); return;
            case 'kick': $t = $find($a[0] ?? null); if (!$t) { $who->sendMessage('§cその人はいません(使い方: /kick <名前> [理由])'); return; } $t->kick(count($a) > 1 ? implode(' ', array_slice($a, 1)) : '追い出されました'); $who->sendMessage("§a{$t->name} を追い出しました"); return;
            case 'op': case 'deop': if (!isset($a[0])) { $who->sendMessage("§c使い方: /$name <名前>"); return; } $t = $s->getPlayerExact($a[0]); $n = $t ? $t->name : $a[0]; if ($name === 'op') $s->ops[strtolower($n)] = true; else unset($s->ops[strtolower($n)]); $s->saveOps(); if ($t) { $t->op = $name === 'op'; $t->sendAbilities(); $t->send('available_commands', self::list($s, $t)); } $who->sendMessage("§a$n" . ($name === 'op' ? ' を OP にしました' : ' の OP を外しました')); return;
            case 'setblock': if (count($a) < 4) { $who->sendMessage('§c使い方: /setblock <x> <y> <z> <ブロック>'); return; } $x = (int)floor(self::num($a[0], $me?->x ?? 0)); $y = (int)floor(self::num($a[1], $me?->y ?? 0)); $z = (int)floor(self::num($a[2], $me?->z ?? 0)); $h = $s->registry->block($a[3]); if ($h === null || abs($x) > 3e7 || abs($z) > 3e7 || $y < -64 || $y > 319) { $who->sendMessage('§c使い方: /setblock ~ ~ ~ stone(座標はワールドの中)'); return; } $s->setBlock($x, $y, $z, $h); $who->sendMessage('§aブロックを置きました'); return;
            case 'save': $who->sendMessage($s->save() ? '§a保存しました' : '§c保存できなかった所があります'); return;
            case 'stop': $s->stop(); return;
        }
    }
    static function num(string $v, float $base): float { if (str_starts_with($v, '~')) { $r = substr($v, 1); return $r === '' ? $base : $base + (float)$r; } if (!is_numeric($v)) return NAN; return (float)$v; }

    static function list(Server $s, Player $p): array {
        $flags = ['unused' => 0, 'collapse_enum' => 0, 'has_semantic_constraint' => 0, 'as_chained_command' => 0, 'unknown2' => 0];
        $all = self::LIST;
        foreach ($s->plugins->commands as $n => [$pl, $c]) $all[] = [$n, $c->getDescription(), 'args', $c->isOpOnly()];
        $data = [];
        foreach ($all as [$n, $desc, $usage, $op]) $data[] = ['name' => $n, 'description' => $desc, 'flags' => 0, 'permission_level' => $op ? 'gamedirectors' : 'any', 'alias' => -1, 'chained_subcommand_offsets' => [],
            'overloads' => [['chaining' => false, 'parameters' => $usage === '' ? [] : [['parameter_name' => 'args', 'value_type' => 68, 'enum_type' => 'valid', 'optional' => true, 'options' => $flags]]]]];
        return ['values_len' => 0, 'enum_values' => [], 'chained_subcommand_values' => [], 'suffixes' => [], 'enums' => [], 'chained_subcommands' => [], 'command_data' => $data, 'dynamic_enums' => [], 'enum_constraints' => []];
    }

    /** 壊したときに落ちる物 [[名前, 数], ...] */
    static function drops(string $n, string $tool, Registry $r): array {
        $pick = str_ends_with($tool, '_pickaxe');
        $tier = !$pick ? 0 : (preg_match('/netherite|diamond/', $tool) ? 4 : (str_contains($tool, 'iron') ? 3 : (str_contains($tool, 'stone') ? 2 : 1)));
        $stoneLike = preg_match('/^(stone|deepslate|cobblestone|.*_ore|obsidian|sandstone|.*brick.*|andesite|diorite|granite|tuff|calcite|furnace)$/', $n) && !preg_match('/oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|crimson|warped/', $n);
        if ($stoneLike && $tier === 0) return [];
        return match (true) {
            $n === 'stone' => [['cobblestone', 1]], $n === 'deepslate' => [['cobbled_deepslate', 1]], in_array($n, ['grass_block', 'mycelium', 'podzol'], true) => [['dirt', 1]],
            str_ends_with($n, 'coal_ore') => [['coal', 1]], str_ends_with($n, 'diamond_ore') => $tier >= 3 ? [['diamond', 1]] : [], str_ends_with($n, 'emerald_ore') => $tier >= 3 ? [['emerald', 1]] : [],
            str_ends_with($n, 'gold_ore') => $tier >= 3 ? [['raw_gold', 1]] : [], str_ends_with($n, 'iron_ore') => $tier >= 2 ? [['raw_iron', 1]] : [],
            str_ends_with($n, 'copper_ore') => $tier >= 2 ? [['raw_copper', random_int(2, 4)]] : [], str_ends_with($n, 'redstone_ore') => $tier >= 3 ? [['redstone', random_int(4, 5)]] : [],
            str_ends_with($n, 'lapis_ore') => $tier >= 2 ? [['lapis_lazuli', random_int(4, 8)]] : [],
            str_ends_with($n, 'leaves') => mt_rand() / mt_getrandmax() < 0.05 ? [[str_replace('leaves', 'sapling', $n), 1]] : [],
            in_array($n, ['short_grass', 'tall_grass', 'fern', 'large_fern'], true) => mt_rand() / mt_getrandmax() < 0.125 ? [['wheat_seeds', 1]] : [],
            (bool)preg_match('/glass|ice|water|lava|fire|snow_layer|bedrock/', $n) || $n === 'air' => [],
            $n === 'gravel' => mt_rand() / mt_getrandmax() < 0.1 ? [['flint', 1]] : [['gravel', 1]],
            isset($r->itemIds[$n]) => [[$n, 1]],
            default => [],
        };
    }
}
