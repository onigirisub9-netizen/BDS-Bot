<?php
// プラグイン(PMMP と同じ書き方: plugin.yml・src/・PluginBase・Listener・イベント・onCommand)
// よく使う部分は pocketmine\... の名前でも使える(PMMP のプラグインを書き写しやすいように)
declare(strict_types=1);

namespace bdsbot {

interface Listener {}
interface Cancellable {}

abstract class Event {
    private bool $cancelled = false;
    public function isCancelled(): bool { return $this->cancelled; }
    public function cancel(): void { if (!($this instanceof Cancellable)) throw new \RuntimeException(static::class . ' は止められません'); $this->cancelled = true; }
    public function uncancel(): void { $this->cancelled = false; }
    public function setCancelled(bool $v = true): void { $v ? $this->cancel() : $this->uncancel(); }
    public function getEventName(): string { return (new \ReflectionClass($this))->getShortName(); }
}

abstract class PlayerEvent extends Event {
    public function __construct(protected $player) {}
    public function getPlayer() { return $this->player; }
}
class PlayerJoinEvent extends PlayerEvent { public function __construct($p, private string $joinMessage) { parent::__construct($p); } public function getJoinMessage(): string { return $this->joinMessage; } public function setJoinMessage(string $m): void { $this->joinMessage = $m; } }
class PlayerQuitEvent extends PlayerEvent { public function __construct($p, private string $quitMessage) { parent::__construct($p); } public function getQuitMessage(): string { return $this->quitMessage; } public function setQuitMessage(string $m): void { $this->quitMessage = $m; } }
class PlayerChatEvent extends PlayerEvent implements Cancellable { public function __construct($p, private string $message) { parent::__construct($p); } public function getMessage(): string { return $this->message; } public function setMessage(string $m): void { $this->message = $m; } }
class PlayerCommandPreprocessEvent extends PlayerEvent implements Cancellable { public function __construct($p, private string $message) { parent::__construct($p); } public function getMessage(): string { return $this->message; } public function setMessage(string $m): void { $this->message = $m; } }
class PlayerDeathEvent extends PlayerEvent { public function __construct($p, private string $deathMessage) { parent::__construct($p); } public function getDeathMessage(): string { return $this->deathMessage; } public function setDeathMessage(string $m): void { $this->deathMessage = $m; } }

/** ブロック(名前と場所) */
class Block {
    public function __construct(public string $name, public int $x, public int $y, public int $z) {}
    public function getName(): string { return $this->name; }
    public function getPosition(): Vector3 { return new Vector3($this->x, $this->y, $this->z); }
}
class Vector3 { public function __construct(public float $x, public float $y, public float $z) {} public function getX(): float { return $this->x; } public function getY(): float { return $this->y; } public function getZ(): float { return $this->z; } }
class BlockBreakEvent extends PlayerEvent implements Cancellable { public function __construct($p, private Block $block) { parent::__construct($p); } public function getBlock(): Block { return $this->block; } }
class BlockPlaceEvent extends PlayerEvent implements Cancellable { public function __construct($p, private Block $block) { parent::__construct($p); } public function getBlock(): Block { return $this->block; } public function getBlockAgainst(): Block { return $this->block; } }

interface CommandSender { public function getName(): string; public function sendMessage(string $m): void; public function isOp(): bool; }
class Command {
    public function __construct(private string $name, private string $description, private string $usage, private bool $opOnly) {}
    public function getName(): string { return $this->name; }
    public function getDescription(): string { return $this->description; }
    public function getUsage(): string { return $this->usage; }
    public function isOpOnly(): bool { return $this->opOnly; }
}

class PluginLogger {
    public function __construct(private string $name) {}
    public function info(string $m): void { echo "[{$this->name}] $m\n"; }
    public function notice(string $m): void { $this->info($m); }
    public function warning(string $m): void { echo "⚠️ [{$this->name}] $m\n"; }
    public function error(string $m): void { echo "❌ [{$this->name}] $m\n"; }
    public function debug(string $m): void {}
}

/** 設定ファイル(config.yml。「キー: 値」の形) */
class Config {
    private array $data;
    public function __construct(private string $file, array $default = []) { $this->data = is_file($file) ? Yaml::parse(file_get_contents($file)) : $default; }
    public function get(string $k, mixed $def = null): mixed { return $this->data[$k] ?? $def; }
    public function set(string $k, mixed $v): void { $this->data[$k] = $v; }
    public function getAll(): array { return $this->data; }
    public function save(): void { @mkdir(dirname($this->file), 0777, true); $s = ''; foreach ($this->data as $k => $v) $s .= "$k: " . (is_bool($v) ? ($v ? 'true' : 'false') : (is_array($v) ? '[' . implode(', ', $v) . ']' : $v)) . "\n"; file_put_contents($this->file, $s); }
}

abstract class PluginBase {
    private $server; private string $name; private string $dataFolder; private string $resources; private ?PluginLogger $logger = null; private ?Config $config = null;
    public array $description = [];
    public bool $enabled = false;
    final public function init($server, string $name, string $dataFolder, string $resources, array $description): void { $this->server = $server; $this->name = $name; $this->dataFolder = rtrim($dataFolder, '/') . '/'; $this->resources = $resources; $this->description = $description; $this->logger = new PluginLogger($name); }
    protected function onLoad(): void {}
    protected function onEnable(): void {}
    protected function onDisable(): void {}
    final public function callLoad(): void { $this->onLoad(); }
    final public function callEnable(): void { $this->onEnable(); }
    final public function callDisable(): void { $this->onDisable(); }
    public function onCommand(CommandSender $sender, Command $command, string $label, array $args): bool { return false; }
    public function getServer() { return $this->server; }
    public function getName(): string { return $this->name; }
    public function getLogger(): PluginLogger { return $this->logger; }
    public function getDataFolder(): string { return $this->dataFolder; }
    public function isEnabled(): bool { return $this->enabled; }
    public function getConfig(): Config { return $this->config ??= new Config($this->dataFolder . 'config.yml'); }
    public function saveConfig(): void { $this->getConfig()->save(); }
    public function saveDefaultConfig(): bool { return $this->saveResource('config.yml'); }
    public function saveResource(string $file, bool $replace = false): bool {
        $src = $this->resources . '/' . $file; $dst = $this->dataFolder . $file;
        if (!is_file($src) || (is_file($dst) && !$replace)) return false;
        @mkdir(dirname($dst), 0777, true); copy($src, $dst); $this->config = null; return true;
    }
}

/** plugin.yml を読む小さな YAML */
final class Yaml {
    public static function parse(string $text): array {
        $lines = [];
        foreach (preg_split('/\r?\n/', str_replace("\t", '  ', $text)) as $raw) {
            $l = preg_replace('/\s+#.*$/', '', $raw);
            if (trim($l) === '' || str_starts_with(trim($l), '#')) continue;
            $lines[] = [strlen($l) - strlen(ltrim($l, ' ')), trim($l)];
        }
        $pos = 0;
        return self::block($lines, $pos, 0);
    }
    private static function block(array $lines, int &$pos, int $indent): array {
        $m = [];
        while ($pos < count($lines)) {
            [$ind, $l] = $lines[$pos];
            if ($ind < $indent) break;
            $pos++;
            $c = strpos($l, ':');
            if ($c === false) continue;
            $key = self::unq(trim(substr($l, 0, $c)));
            $val = trim(substr($l, $c + 1));
            if ($val !== '') { $m[$key] = self::scalar($val); continue; }
            if ($pos < count($lines) && $lines[$pos][0] > $ind) {
                $ci = $lines[$pos][0];
                if (str_starts_with($lines[$pos][1], '- ')) { $list = []; while ($pos < count($lines) && $lines[$pos][0] === $ci && str_starts_with($lines[$pos][1], '- ')) { $list[] = self::scalar(trim(substr($lines[$pos][1], 2))); $pos++; } $m[$key] = $list; }
                else $m[$key] = self::block($lines, $pos, $ci);
            } else $m[$key] = [];
        }
        return $m;
    }
    private static function scalar(string $v): mixed {
        if (str_starts_with($v, '[') && str_ends_with($v, ']')) return array_values(array_filter(array_map(fn($x) => self::unq(trim($x)), explode(',', substr($v, 1, -1))), fn($x) => $x !== ''));
        if ($v === 'true') return true; if ($v === 'false') return false;
        if (is_numeric($v)) return $v + 0;
        return self::unq($v);
    }
    private static function unq(string $s): string { $n = strlen($s); if ($n >= 2 && (($s[0] === '"' && $s[$n - 1] === '"') || ($s[0] === "'" && $s[$n - 1] === "'"))) return substr($s, 1, -1); return $s; }
}

/** プラグインを読む・できごとを配る・コマンドを渡す・予定 */
final class PluginManager {
    /** @var PluginBase[] */
    public array $plugins = [];
    public array $commands = []; // 名前 -> [プラグイン, Command]
    private array $handlers = []; // [プラグイン, リスナー, メソッド名, 型]
    private array $autoload = []; // 名前空間の頭 -> src のフォルダ
    public function __construct(private $server, private string $dir) {
        spl_autoload_register(function (string $cls) {
            foreach ($this->autoload as $src) {
                foreach ([str_replace('\\', '/', $cls) . '.php'] as $rel) if (is_file("$src/$rel")) { require_once "$src/$rel"; return; }
            }
        });
    }
    public function loadAll(): void {
        @mkdir($this->dir, 0777, true);
        if (!is_file($this->dir . '/README.txt')) file_put_contents($this->dir . '/README.txt', README_PLUGINS);
        $entries = scandir($this->dir) ?: [];
        sort($entries);
        foreach ($entries as $e) {
            if ($e[0] === '.' || $e[0] === '_') continue;
            $full = $this->dir . '/' . $e;
            if (is_dir($full) && is_file("$full/plugin.yml")) $this->load($full);
            elseif (str_ends_with($e, '.phar')) $this->load('phar://' . $full);
        }
        foreach ($this->plugins as $p) $this->enable($p);
        if ($this->plugins) echo '🧩 プラグイン ' . count($this->plugins) . ' 個: ' . implode(', ', array_map(fn($p) => $p->getName(), $this->plugins)) . "\n";
    }
    private function load(string $path): void {
        try {
            $desc = Yaml::parse(file_get_contents("$path/plugin.yml"));
            $name = (string)($desc['name'] ?? basename($path));
            $main = (string)($desc['main'] ?? '');
            if ($main === '') throw new \RuntimeException('plugin.yml に main がありません');
            $this->autoload[] = "$path/src";
            if (!class_exists($main)) throw new \RuntimeException("$main が見つかりません(src/ の下に名前空間どおりに置いてください)");
            $p = new $main();
            if (!($p instanceof PluginBase)) throw new \RuntimeException("$main は PluginBase を継いでいません");
            $p->init($this->server, $name, $this->server->root . '/plugin_data/' . $name, "$path/resources", $desc);
            foreach ((array)($desc['commands'] ?? []) as $cn => $c) {
                $c = is_array($c) ? $c : [];
                $op = ($c['default'] ?? '') === 'op' || str_ends_with((string)($c['permission'] ?? ''), '.op');
                $this->commands[strtolower((string)$cn)] = [$p, new Command((string)$cn, (string)($c['description'] ?? ''), (string)($c['usage'] ?? "/$cn"), $op)];
            }
            $p->callLoad();
            $this->plugins[] = $p;
        } catch (\Throwable $e) { echo '⚠️ プラグイン ' . basename($path) . " を読めませんでした: {$e->getMessage()}\n"; }
    }
    private function enable(PluginBase $p): void { try { $p->callEnable(); $p->enabled = true; } catch (\Throwable $e) { echo "⚠️ プラグイン {$p->getName()} を始められませんでした: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n"; } }
    public function disableAll(): void { foreach ($this->plugins as $p) { try { if ($p->enabled) $p->callDisable(); } catch (\Throwable $e) { echo "⚠️ {$p->getName()} を止めるときのエラー: {$e->getMessage()}\n"; } $p->enabled = false; } $this->plugins = []; $this->handlers = []; $this->commands = []; }
    public function getPlugins(): array { return $this->plugins; }
    /** できごとを受け取るクラスを登録(引数がイベント1つの public メソッド) */
    public function registerEvents(Listener $l, PluginBase $plugin): void {
        foreach ((new \ReflectionClass($l))->getMethods(\ReflectionMethod::IS_PUBLIC) as $m) {
            if ($m->isStatic() || $m->getNumberOfParameters() !== 1) continue;
            $t = $m->getParameters()[0]->getType();
            if (!($t instanceof \ReflectionNamedType) || $t->isBuiltin()) continue;
            $cls = $t->getName();
            if (!is_subclass_of($cls, Event::class)) continue;
            $this->handlers[] = [$plugin, $l, $m->getName(), $cls];
        }
    }
    public function callEvent(Event $ev): Event {
        foreach ($this->handlers as [$p, $l, $m, $cls]) {
            if (!$p->enabled || !($ev instanceof $cls)) continue;
            try { $l->$m($ev); } catch (\Throwable $e) { echo "⚠️ プラグイン {$p->getName()} の {$ev->getEventName()} でエラー: {$e->getMessage()}\n"; }
        }
        return $ev;
    }
    public function dispatch(CommandSender $who, string $label, array $args): bool {
        $c = $this->commands[strtolower($label)] ?? null;
        if (!$c) return false;
        [$p, $cmd] = $c;
        if ($cmd->isOpOnly() && !$who->isOp()) { $who->sendMessage('§cこのコマンドは OP だけが使えます'); return true; }
        try { if (!$p->onCommand($who, $cmd, $label, $args)) $who->sendMessage('§c使い方: ' . $cmd->getUsage()); }
        catch (\Throwable $e) { $who->sendMessage('§cコマンドのエラー: ' . $e->getMessage()); echo "⚠️ プラグイン {$p->getName()} の /$label でエラー: {$e->getMessage()}\n"; }
        return true;
    }
}

/** あとで・くり返し動かす(tick = 1/20 秒) */
final class Scheduler {
    private array $tasks = []; private int $next = 1;
    public function __construct(private $server) {}
    public function scheduleDelayedTask(callable $f, int $delay): int { $id = $this->next++; $this->tasks[$id] = [$this->server->tick + max(1, $delay), 0, $f]; return $id; }
    public function scheduleRepeatingTask(callable $f, int $period): int { $id = $this->next++; $this->tasks[$id] = [$this->server->tick + max(1, $period), max(1, $period), $f]; return $id; }
    public function cancelTask(int $id): void { unset($this->tasks[$id]); }
    public function run(int $tick): void {
        foreach ($this->tasks as $id => [$at, $every, $f]) {
            if ($at > $tick) continue;
            try { $f(); } catch (\Throwable $e) { echo "⚠️ 予定した作業のエラー: {$e->getMessage()}\n"; }
            if ($every > 0) $this->tasks[$id][0] = $tick + $every; else unset($this->tasks[$id]);
        }
    }
}

const README_PLUGINS = "このフォルダにプラグインを置くと、起動のときに読み込みます(PMMP と同じ書き方)。\n" .
    "  プラグイン名/plugin.yml(name・main・version・commands)と プラグイン名/src/名前空間/Main.php、または .phar\n" .
    "  use pocketmine\\plugin\\PluginBase; や use bdsbot\\PluginBase; のどちらでも書けます。\n" .
    "見本は servers/pmmp/example-plugin にあります。\n";
}

// ---- PMMP の名前でも使えるように ----
namespace {
    foreach ([
        'pocketmine\\plugin\\PluginBase' => 'bdsbot\\PluginBase', 'pocketmine\\event\\Listener' => 'bdsbot\\Listener', 'pocketmine\\event\\Event' => 'bdsbot\\Event',
        'pocketmine\\event\\Cancellable' => 'bdsbot\\Cancellable', 'pocketmine\\event\\player\\PlayerJoinEvent' => 'bdsbot\\PlayerJoinEvent', 'pocketmine\\event\\player\\PlayerQuitEvent' => 'bdsbot\\PlayerQuitEvent',
        'pocketmine\\event\\player\\PlayerChatEvent' => 'bdsbot\\PlayerChatEvent', 'pocketmine\\event\\player\\PlayerCommandPreprocessEvent' => 'bdsbot\\PlayerCommandPreprocessEvent',
        'pocketmine\\event\\player\\PlayerDeathEvent' => 'bdsbot\\PlayerDeathEvent', 'pocketmine\\event\\block\\BlockBreakEvent' => 'bdsbot\\BlockBreakEvent', 'pocketmine\\event\\block\\BlockPlaceEvent' => 'bdsbot\\BlockPlaceEvent',
        'pocketmine\\command\\Command' => 'bdsbot\\Command', 'pocketmine\\command\\CommandSender' => 'bdsbot\\CommandSender', 'pocketmine\\utils\\Config' => 'bdsbot\\Config', 'pocketmine\\math\\Vector3' => 'bdsbot\\Vector3',
    ] as $alias => $real) class_alias($real, $alias);
}
