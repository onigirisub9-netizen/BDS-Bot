<?php
// 1人分(つながってから出ていくまで)。自作 Nukkit の Player と同じ動き
declare(strict_types=1);

use bdsbot\Block;
use bdsbot\BlockBreakEvent;
use bdsbot\BlockPlaceEvent;
use bdsbot\CommandSender;
use bdsbot\PlayerChatEvent;
use bdsbot\PlayerDeathEvent;
use bdsbot\PlayerJoinEvent;
use bdsbot\PlayerQuitEvent;
use bdsbot\Vector3;

final class Player implements ConnectionListener, CommandSender {
    const EYE = 1.62;
    const FACE = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
    const GM = ['survival', 'creative', 'adventure', 'spectator'];
    public ?Connection $conn = null;
    public int $id;
    public string $name = '?', $uuid = '', $xuid = '';
    public float $x = 0, $y = 0, $z = 0, $yaw = 0, $pitch = 0, $headYaw = 0, $health = 20;
    public int $gamemode = 0;
    public bool $alive = true, $spawned = false, $started = false, $joined = false, $closed = false, $rejected = false, $op = false;
    public float $createdAt;
    public Inventory $inv;
    public array $loaded = [];
    private array $queue = [];
    private int $radius = 0;
    private ?string $center = null;
    private bool $spawnSent = false;
    private ?float $fallStart = null;
    private ?string $saveKey = null;
    private ?array $breaking = null;
    public ?string $windowType = null;
    private ?array $windowPos = null;
    public ?ChestBox $chest = null;
    private ?array $chestPos = null;
    private ?array $skin = null;
    private string $lastHeld = '';
    public float $hurtAt = 0;

    public function __construct(public Server $server) { $this->id = $server->entityId(); $this->inv = new Inventory($server->registry, $server->recipes); $this->createdAt = microtime(true); }
    private function r(): Registry { return $this->server->registry; }
    public function send(string $n, array $p): void { $this->conn->send($n, $p); }

    public function onLogin(Connection $c): void { $this->join(); }
    public function onPacket(Connection $c, string $name, array $p): void { try { $this->handle($name, $p); } catch (Throwable $e) { echo "⚠️ {$this->name} の $name でエラー: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n"; } }
    public function onClose(Connection $c): void { $this->leave(null); }

    private function join(): void {
        $s = $this->server;
        $this->name = u_cut($this->conn->name, 32);
        $this->uuid = (string)$this->conn->uuid; $this->xuid = $this->conn->xuid;
        if (trim($this->name) === '' || preg_match('/["\x00-\x1f]/', $this->name)) { $this->reject('その名前は使えません'); return; }
        if ($s->propBool('white-list', false)) { $list = is_file($s->root . '/white-list.txt') ? array_map('strtolower', array_map('trim', file($s->root . '/white-list.txt'))) : []; if (!in_array(strtolower($this->name), $list, true)) { $this->reject('このサーバーの許可リストに入っていません'); return; } }
        foreach ([...$s->players, ...$s->connecting] as $o) if ($o !== $this && $o->joined && !$o->closed && strcasecmp($o->name, $this->name) === 0) { $this->reject('その名前の人はもう入っています'); return; }
        $count = count($s->players) + count(array_filter($s->connecting, fn($o) => $o !== $this && $o->joined && !$o->closed));
        if ($count >= $s->propInt('max-players', 20)) { $this->reject('満員です'); return; }
        $this->joined = true;
        $this->send('play_status', ['status' => 'login_success']);
        $this->send('resource_packs_info', ['must_accept' => false, 'has_addons' => false, 'has_scripts' => false, 'disable_vibrant_visuals' => false, 'world_template' => ['uuid' => '00000000-0000-0000-0000-000000000000', 'version' => '0.0.0'], 'texture_packs' => []]);
    }
    private function reject(string $why): void { $this->rejected = true; $this->conn->disconnect($why); }

    private function handle(string $name, array $p): void {
        if ($this->rejected || $this->closed || !$this->joined) return;
        if (!$this->started && $name !== 'resource_pack_client_response') return;
        if (!$this->spawned && !in_array($name, ['request_chunk_radius', 'set_local_player_as_initialized', 'player_auth_input', 'resource_pack_client_response'], true)) return;
        switch ($name) {
            case 'resource_pack_client_response':
                $st = (string)$p['response_status'];
                if ($st === 'have_all_packs' || $st === 'send_packs') $this->send('resource_pack_stack', ['must_accept' => false, 'resource_packs' => [], 'game_version' => '*', 'experiments' => [], 'experiments_previously_used' => false, 'has_editor_packs' => false]);
                elseif ($st === 'completed' && !$this->started) $this->startGame();
                return;
            case 'request_chunk_radius': $this->setRadius(to_int($p['chunk_radius'])); return;
            case 'set_local_player_as_initialized': if ($this->spawnSent) $this->onSpawned(); return;
            case 'player_auth_input': $this->onInput($p); return;
            case 'inventory_transaction': $this->onTransaction($p['transaction']); return;
            case 'item_stack_request': $this->onStackRequests($p['requests'] ?? []); return;
            case 'mob_equipment': $sl = to_int($p['selected_slot']); if (($p['window_id'] ?? '') === 'inventory' && $sl >= 0 && $sl <= 8) { $this->inv->selected = $sl; $this->broadcastHeld(); } return;
            case 'text': if (($p['type'] ?? '') === 'chat') $this->onChat((string)$p['message']); return;
            case 'command_request': Commands::run($this->server, $this, ltrim((string)$p['command'], '/')); return;
            case 'animate': if (($p['action_id'] ?? '') === 'swing_arm') { $p['runtime_entity_id'] = $this->id; $this->server->broadcast('animate', $p, $this); } return;
            case 'interact': if (($p['action_id'] ?? '') === 'open_inventory' && $this->alive) { $this->windowType = 'inventory'; $this->send('container_open', ['window_id' => 'inventory', 'window_type' => 'inventory', 'coordinates' => Server::pos((int)$this->x, (int)$this->y, (int)$this->z), 'runtime_entity_id' => $this->id]); } return;
            case 'container_close':
                $changed = [];
                foreach ($this->inv->returnUi($changed) as $it) $this->server->dropItem($it, $this->x, $this->y, $this->z, 0.5);
                if ($changed) $this->sendSlots($changed);
                $this->windowType = null;
                $this->closeChest(false);
                $this->send('container_close', ['window_id' => $p['window_id'], 'window_type' => $p['window_type'], 'server' => false]);
                return;
            case 'respawn': if (!$this->alive && to_int($p['state']) === 2) $this->respawn(); return;
        }
    }

    private function startGame(): void {
        $s = $this->server; $w = $s->world;
        $this->started = true;
        $this->saveKey = 'offline-' . strtolower($this->name);
        $saved = is_file($w->playerFile($this->saveKey)) ? json_decode(file_get_contents($w->playerFile($this->saveKey)), true) : null;
        [$this->x, $this->y, $this->z] = [$w->spawnX + 0.5, (float)$w->spawnY, $w->spawnZ + 0.5];
        $this->gamemode = Commands::gamemodeOf($s->prop('gamemode', 'survival'));
        if ($saved) {
            [$this->x, $this->y, $this->z] = [(float)$saved['pos']['x'], (float)$saved['pos']['y'], (float)$saved['pos']['z']];
            $this->yaw = (float)$saved['yaw']; $this->gamemode = (int)$saved['gamemode']; $this->health = (float)$saved['health'];
            if ($this->health <= 0) { $this->health = 20; [$this->x, $this->y, $this->z] = [$w->spawnX + 0.5, (float)$w->spawnY, $w->spawnZ + 0.5]; }
            $this->inv->load($saved['inventory'] ?? null);
        }
        $this->op = $s->isOpName($this->name);
        $sg = $s->startGameTemplate;
        $sg['entity_id'] = $this->id; $sg['runtime_entity_id'] = $this->id;
        $sg['player_gamemode'] = self::GM[$this->gamemode];
        $sg['player_position'] = Server::vec($this->x, $this->y + self::EYE, $this->z);
        $sg['rotation'] = ['x' => $this->pitch, 'z' => $this->yaw];
        $sg['seed'] = [0, $w->seed & 0xffffffff];
        $sg['generator'] = $w->type === 'flat' ? 2 : 1;
        $sg['world_gamemode'] = self::GM[min(2, Commands::gamemodeOf($s->prop('gamemode', 'survival')))];
        $sg['difficulty'] = $s->difficulty();
        $sg['spawn_position'] = Server::pos($w->spawnX, $w->spawnY, $w->spawnZ);
        $sg['day_cycle_stop_time'] = $w->time & 0x7fffffff;
        $sg['permission_level'] = $this->op ? 'operator' : 'member';
        $sg['level_id'] = $s->prop('level-name', 'world');
        $sg['world_name'] = $s->motdName;
        $sg['current_tick'] = [0, $s->tick];
        $sg['multiplayer_correlation_id'] = 'bds-pmmp-' . dechex($this->id);
        $sg['engine'] = '1.26.66';
        foreach ($sg['gamerules'] as &$rule) {
            if ($rule['name'] === 'keepInventory') $rule['value'] = $s->propBool('keep-inventory', false);
            if ($rule['name'] === 'pvp') $rule['value'] = $s->propBool('pvp', true);
            if ($rule['name'] === 'doMobSpawning') $rule['value'] = false;
            if ($rule['name'] === 'showCoordinates') $rule['value'] = true;
        }
        unset($rule);
        $this->send('player_list', ['records' => [$this->listRecord()]]);
        $this->conn->sendRaw($s->cached['voxel_shapes']);
        $this->send('start_game', $sg);
        foreach ($s->cachedEntityProps as $b) $this->conn->sendRaw($b);
        $this->conn->sendRaw($s->cached['item_registry']);
        $this->send('set_spawn_position', ['spawn_type' => 'world', 'player_position' => Server::pos($w->spawnX, $w->spawnY, $w->spawnZ), 'dimension' => 0, 'world_position' => Server::pos($w->spawnX, $w->spawnY, $w->spawnZ)]);
        $this->send('set_time', ['time' => $w->time & 0x7fffffff]);
        $this->send('set_difficulty', ['difficulty' => $s->difficulty()]);
        $this->send('set_commands_enabled', ['enabled' => true]);
        $this->send('update_adventure_settings', ['no_pvm' => false, 'no_mvp' => false, 'immutable_world' => false, 'show_name_tags' => true, 'auto_jump' => true]);
        $this->sendAbilities();
        foreach (['biome_definition_list', 'available_entity_identifiers', 'camera_presets', 'camera_aim_assist_presets'] as $n) $this->conn->sendRaw($s->cached[$n]);
        $this->sendAttributes();
        $this->conn->sendRaw($s->cached['creative_content']);
        $this->conn->sendRaw($s->cached['trim_data']);
        $this->sendInventory();
        $this->conn->sendRaw($s->cached['crafting_data']);
        $this->send('available_commands', Commands::list($s, $this));
        $recs = array_map(fn($o) => $o->listRecord(), array_values($s->players));
        if ($recs) $this->send('player_list', ['records' => $recs]);
        echo "➡️ {$this->name} が入ってきています({$this->conn->rak->ip})\n";
    }

    public function listRecord(): array {
        return ['type' => 'add', 'legacy_type' => 0, 'uuid' => $this->uuid, 'entity_unique_id' => $this->id, 'username' => $this->name, 'xbox_user_id' => $this->xuid, 'play_fab_id' => '', 'platform_chat_id' => '',
            'build_platform' => to_int($this->conn->clientData['DeviceOS'] ?? 0), 'skin_data' => $this->skin(), 'is_teacher' => false, 'is_host' => false, 'is_subclient' => false, 'player_color' => -1];
    }
    private function skin(): array {
        if ($this->skin) return $this->skin;
        $c = $this->conn->clientData;
        try {
            $w = to_int($c['SkinImageWidth'] ?? 0); $h = to_int($c['SkinImageHeight'] ?? 0);
            $data = base64_decode((string)($c['SkinData'] ?? ''));
            if ($w * $h * 4 !== strlen($data) || $data === '') throw new RuntimeException();
            $s = $this->baseSkin((string)($c['SkinId'] ?? 'Standard_Custom'), ['width' => $w, 'height' => $h, 'data' => new Bytes($data)]);
            $s['skin_resource_pack'] = base64_decode((string)($c['SkinResourcePatch'] ?? '')) ?: $s['skin_resource_pack'];
            $geo = base64_decode((string)($c['SkinGeometryData'] ?? '')); if ($geo) $s['geometry_data'] = $geo;
            $s['arm_size'] = ($c['ArmSize'] ?? '') === 'slim' ? 'slim' : 'wide';
            $this->server->proto->writePacket('player_skin', ['uuid' => $this->uuid, 'skin' => $s, 'skin_name' => '', 'old_skin_name' => '', 'is_verified' => true]);
        } catch (Throwable $e) { $s = $this->baseSkin('Standard_Custom', ['width' => 64, 'height' => 64, 'data' => new Bytes(str_repeat("\xaa", 64 * 64 * 4))]); }
        return $this->skin = $s;
    }
    private function baseSkin(string $id, array $img): array {
        return ['skin_id' => $id, 'skin_resource_pack' => '{"geometry":{"default":"geometry.humanoid.custom"}}', 'skin_data' => $img, 'animations' => [], 'cape_data' => ['width' => 0, 'height' => 0, 'data' => new Bytes('')],
            'geometry_data' => "null\n", 'geometry_data_version' => '0.0.0', 'animation_data' => '', 'cape_id' => '', 'full_skin_id' => "$id-{$this->id}", 'arm_size' => 'wide', 'skin_color' => 0, 'personal_pieces' => [],
            'piece_tint_colors' => [], 'premium' => false, 'persona' => false, 'cape_on_classic' => false, 'primary_user' => true, 'overriding_player_appearance' => false, 'trusted' => 'false', 'profile_hash' => ''];
    }
    private function abilityLayer(): array {
        $cr = $this->gamemode === 1; $sp = $this->gamemode === 3;
        $en = ['build' => !$sp && $this->gamemode !== 2, 'mine' => !$sp && $this->gamemode !== 2, 'doors_and_switches' => !$sp, 'open_containers' => !$sp, 'attack_players' => !$sp, 'attack_mobs' => !$sp,
            'operator_commands' => $this->op, 'teleport' => $this->op, 'invulnerable' => $cr || $sp, 'flying' => $sp, 'may_fly' => $cr || $sp, 'instant_build' => $cr, 'lightning' => false, 'fly_speed' => false,
            'walk_speed' => false, 'muted' => false, 'world_builder' => false, 'no_clip' => $sp, 'privileged_builder' => false, 'vertical_fly_speed' => false];
        return ['type' => 'base', 'allowed' => array_map(fn() => true, $en), 'enabled' => $en, 'fly_speed' => 0.05, 'vertical_fly_speed' => 1.0, 'walk_speed' => 0.1];
    }
    public function sendAbilities(): void { $this->send('update_abilities', ['entity_unique_id' => $this->id, 'permission_level' => $this->op ? 'operator' : 'member', 'command_permission' => $this->op ? 'operator' : 'normal', 'abilities' => [$this->abilityLayer()]]); }
    private static function attr(string $n, float $cur, float $min, float $max, float $def): array { return ['min' => $min, 'max' => $max, 'current' => $cur, 'default_min' => $min, 'default_max' => $max, 'default' => $def, 'name' => $n, 'modifiers' => []]; }
    private function sendAttributes(): void {
        $big = 3.4028234663852886e38;
        $a = [self::attr('minecraft:health', $this->health, 0, 20, 20), self::attr('minecraft:player.hunger', 20, 0, 20, 20), self::attr('minecraft:player.saturation', 5, 0, 20, 5), self::attr('minecraft:player.exhaustion', 0, 0, 20, 0),
            self::attr('minecraft:player.level', 0, 0, 24791, 0), self::attr('minecraft:player.experience', 0, 0, 1, 0), self::attr('minecraft:movement', 0.1, 0, $big, 0.1), self::attr('minecraft:underwater_movement', 0.02, 0, $big, 0.02),
            self::attr('minecraft:lava_movement', 0.02, 0, $big, 0.02), self::attr('minecraft:absorption', 0, 0, 16, 0)];
        $this->send('update_attributes', ['runtime_entity_id' => $this->id, 'attributes' => $a, 'tick' => $this->server->tick]);
    }
    private function sendHealth(): void { $this->send('update_attributes', ['runtime_entity_id' => $this->id, 'attributes' => [self::attr('minecraft:health', max(0, $this->health), 0, 20, 20)], 'tick' => $this->server->tick]); }
    public function sendInventory(): void { $this->sendContent('inventory', $this->inv->inv); $this->sendContent('armor', $this->inv->armor); $this->sendContent('offhand', $this->inv->offhand); $this->send('player_hotbar', ['selected_slot' => $this->inv->selected, 'window_id' => 'inventory', 'select_slot' => true]); }
    public function sendContent(string $win, array $items): void { $this->send('inventory_content', ['window_id' => $win, 'input' => array_map([Item::class, 'wire'], array_values($items)), 'container' => ['container_id' => 'anvil_input'], 'storage_item' => Item::wire(null)]); }
    public function sendSlots(array $slots): void { foreach (array_unique($slots) as $s) $this->send('inventory_slot', ['window_id' => 'inventory', 'slot' => $s, 'container' => ['container_id' => 'anvil_input'], 'storage_item' => Item::wire(null), 'item' => Item::wire($this->inv->inv[$s])]); }
    private function setRadius(int $want): void { $max = $this->server->propInt('view-distance', 8); $this->radius = max(2, min($want <= 0 ? $max : $want, $max)); $this->send('chunk_radius_update', ['chunk_radius' => $this->radius]); $this->center = null; }

    public function tick(): void {
        if (!$this->spawned && !$this->closed && microtime(true) - $this->createdAt > 90) { $this->rejected = true; $this->leave('入るのに時間がかかりすぎました'); return; }
        if ($this->radius === 0 || !$this->started || $this->closed) return;
        $cx = ((int)floor($this->x)) >> 4; $cz = ((int)floor($this->z)) >> 4;
        if ($this->center !== "$cx,$cz") {
            $this->center = "$cx,$cz";
            $this->send('network_chunk_publisher_update', ['coordinates' => Server::pos((int)floor($this->x), (int)floor($this->y), (int)floor($this->z)), 'radius' => $this->radius * 16, 'saved_chunks' => []]);
            $keep = []; $this->queue = [];
            for ($dx = -$this->radius; $dx <= $this->radius; $dx++) for ($dz = -$this->radius; $dz <= $this->radius; $dz++) {
                if ($dx * $dx + $dz * $dz > $this->radius * $this->radius) continue;
                $k = ($cx + $dx) . ',' . ($cz + $dz); $keep[$k] = true;
                if (!isset($this->loaded[$k])) $this->queue[] = [$cx + $dx, $cz + $dz, $dx * $dx + $dz * $dz];
            }
            $this->loaded = array_intersect_key($this->loaded, $keep);
            usort($this->queue, fn($a, $b) => $a[2] <=> $b[2]);
        }
        $budget = $this->spawned ? 4 : 12;
        while ($budget-- > 0 && $this->queue) {
            [$x, $z] = array_shift($this->queue);
            [$count, $payload] = $this->server->world->chunk($x, $z)->encode();
            $this->send('level_chunk', ['x' => $x, 'z' => $z, 'dimension' => 0, 'sub_chunk_count' => $count, 'cache_enabled' => false, 'blobs' => [], 'payload' => new Bytes($payload), 'client_biome_update' => false]);
            $this->loaded["$x,$z"] = true;
        }
        if (!$this->spawnSent && !$this->queue) { $this->spawnSent = true; $this->send('respawn', ['position' => Server::vec($this->x, $this->y + self::EYE, $this->z), 'state' => 1, 'runtime_entity_id' => 0]); $this->send('play_status', ['status' => 'player_spawn']); }
        if ($this->spawned && $this->windowType === 'workbench' && $this->windowPos) {
            [$bx, $by, $bz] = $this->windowPos;
            if (!$this->canReach($bx, $by, $bz) || $this->r()->name($this->server->world->get($bx, $by, $bz)) !== 'crafting_table') {
                $this->send('container_close', ['window_id' => 'first', 'window_type' => 'workbench', 'server' => true]); $this->windowType = null;
                $changed = []; foreach ($this->inv->returnUi($changed) as $it) $this->server->dropItem($it, $this->x, $this->y, $this->z, 0.5); $this->sendSlots($changed);
            }
        }
    }

    private function onSpawned(): void {
        if ($this->spawned) return;
        $s = $this->server;
        $this->spawned = true;
        unset($s->connecting[spl_object_id($this)]);
        $s->players[$this->id] = $this;
        $s->broadcast('player_list', ['records' => [$this->listRecord()]], $this);
        foreach ($s->players as $o) { if ($o === $this) continue; $o->send('add_player', $this->addPacket()); $this->send('add_player', $o->addPacket()); }
        foreach ($s->items as $d) $this->send('add_item_entity', $s->itemPacket($d));
        $this->teleport($this->x, $this->y, $this->z);
        $ev = $s->plugins->callEvent(new PlayerJoinEvent($this, "§e{$this->name} がゲームに参加しました"));
        if ($ev->getJoinMessage() !== '') $s->message($ev->getJoinMessage());
        $this->sendMessage("§aようこそ {$s->motdName} へ! §7/help でコマンドの一覧");
    }
    public function addPacket(): array {
        return ['uuid' => $this->uuid, 'username' => $this->name, 'runtime_id' => $this->id, 'platform_chat_id' => '', 'position' => Server::vec($this->x, $this->y + self::EYE, $this->z), 'velocity' => Server::vec(0, 0, 0),
            'pitch' => $this->pitch, 'yaw' => $this->yaw, 'head_yaw' => $this->headYaw, 'held_item' => Item::wire($this->inv->held()), 'gamemode' => self::GM[$this->gamemode], 'metadata' => [], 'properties' => ['ints' => [], 'floats' => []],
            'unique_id' => $this->id, 'permission_level' => 'member', 'command_permission' => 'normal', 'abilities' => [$this->abilityLayer()], 'links' => [], 'device_id' => ''];
    }

    private function onInput(array $p): void {
        if (!$this->spawned) return;
        $nx = to_float($p['position']['x']); $ny = to_float($p['position']['y']) - self::EYE; $nz = to_float($p['position']['z']);
        $nyaw = to_float($p['yaw']); $np = to_float($p['pitch']); $nh = to_float($p['head_yaw']);
        if (!is_finite($nx + $ny + $nz + $nyaw + $np + $nh) || abs($nx) > 3e7 || abs($nz) > 3e7 || $ny < -1000 || $ny > 2000) return;
        $flags = is_array($p['input_data'] ?? null) ? $p['input_data'] : [];
        if ($this->alive) {
            // 1回で大きく動きすぎたら、元の位置に戻す(瞬間移動のずるを止める)
            if ($this->gamemode !== 3 && hypot($nx - $this->x, hypot($ny - $this->y, $nz - $this->z)) > 10) { $this->teleport($this->x, $this->y, $this->z); return; }
            $dy = $ny - $this->y;
            $moved = $nx != $this->x || $ny != $this->y || $nz != $this->z || $nyaw != $this->yaw || $np != $this->pitch || $nh != $this->headYaw;
            [$this->x, $this->y, $this->z, $this->yaw, $this->pitch, $this->headYaw] = [$nx, $ny, $nz, $nyaw, $np, $nh];
            $this->trackFall($dy, $flags);
            if ($moved) $this->server->broadcast('move_player', ['runtime_id' => $this->id, 'position' => Server::vec($this->x, $this->y + self::EYE, $this->z), 'pitch' => $this->pitch, 'yaw' => $this->yaw, 'head_yaw' => $this->headYaw, 'mode' => 'normal', 'on_ground' => to_bool($flags['vertical_collision'] ?? false), 'ridden_runtime_id' => 0, 'tick' => $this->server->tick], $this);
        }
        foreach (is_array($p['block_action'] ?? null) ? $p['block_action'] : [] as $a) $this->onBlockAction($a);
        if (is_array($p['transaction']['data'] ?? null)) $this->onUseItem($p['transaction']['data']);
        if (is_array($p['item_stack_request'] ?? null)) $this->onStackRequests([$p['item_stack_request']]);
        if ($this->y < -128 && $this->alive) $this->damage(1000, 'は奈落に落ちた');
    }
    private function trackFall(float $dy, array $flags): void {
        $ground = to_bool($flags['vertical_collision'] ?? false) && $dy <= 0;
        $b = $this->r()->name($this->server->world->get((int)floor($this->x), (int)floor($this->y), (int)floor($this->z)));
        if (preg_match('/water|ladder|vine|scaffolding|cobweb/', $b) || to_bool($flags['start_flying'] ?? false) || $this->gamemode === 1 || $this->gamemode === 3) { $this->fallStart = null; return; }
        if (!$ground) { if ($dy < 0 && $this->fallStart === null) $this->fallStart = $this->y - $dy; if ($dy > 0) $this->fallStart = null; return; }
        if ($this->fallStart !== null) { $d = $this->fallStart - $this->y; $this->fallStart = null; if ($d > 3.5) $this->damage(floor($d - 3), 'は高い所から落ちた'); }
    }

    private function canReach(int $bx, int $by, int $bz): bool { $dx = $bx + 0.5 - $this->x; $dy = $by + 0.5 - ($this->y + self::EYE); $dz = $bz + 0.5 - $this->z; return $dx * $dx + $dy * $dy + $dz * $dz <= 144; }
    private function onBlockAction(array $a): void {
        if (!$this->alive) return;
        [$bx, $by, $bz] = [to_int($a['position']['x']), to_int($a['position']['y']), to_int($a['position']['z'])];
        $act = (string)$a['action'];
        $same = $this->breaking === [$bx, $by, $bz];
        if ($this->gamemode === 1 && in_array($act, ['start_break', 'predict_break', 'creative_player_destroy_block'], true)) $this->breakBlock($bx, $by, $bz);
        elseif ($this->gamemode !== 1 && $act === 'predict_break') { if ($same) $this->breakBlock($bx, $by, $bz); else $this->resync($bx, $by, $bz); $this->breaking = null; }
        elseif (in_array($act, ['start_break', 'continue_break', 'crack_break'], true)) { if ($act === 'start_break' || !$this->breaking) $this->breaking = [$bx, $by, $bz]; }
        elseif ($act === 'abort_break' || $act === 'stop_break') $this->breaking = null;
    }
    private function resync(int $x, int $y, int $z): void { $this->send('update_block', ['position' => Server::pos($x, $y, $z), 'block_runtime_id' => $this->server->world->get($x, $y, $z), 'flags' => ['neighbors' => true, 'network' => true], 'layer' => 0]); }
    private function breakBlock(int $bx, int $by, int $bz): void {
        $s = $this->server; $w = $s->world; $r = $this->r();
        $old = $w->get($bx, $by, $bz); $n = $r->name($old);
        if ($old === $r->air) return;
        if (!$this->canReach($bx, $by, $bz) || $this->gamemode >= 2 || ($n === 'bedrock' && $this->gamemode !== 1)) { $this->resync($bx, $by, $bz); return; }
        if ($s->plugins->callEvent(new BlockBreakEvent($this, new Block($n, $bx, $by, $bz)))->isCancelled()) { $this->resync($bx, $by, $bz); return; }
        $st = $r->st($old);
        if (str_ends_with($n, 'door') && !str_contains($n, 'trap')) { $oy = $by + (to_int($st['upper_block_bit'] ?? 0) === 1 ? -1 : 1); if ($r->name($w->get($bx, $oy, $bz)) === $n) $s->setBlock($bx, $oy, $bz, $r->air); }
        $box = $s->removeChest($bx, $by, $bz);
        if ($box) foreach ($box->items as $it) if ($it) $s->dropItem($it, $bx + 0.5, $by + 0.5, $bz + 0.5, 0.5);
        $s->setBlock($bx, $by, $bz, $r->air);
        $s->broadcast('level_event', ['event' => 'particle_destroy', 'position' => Server::vec($bx + 0.5, $by + 0.5, $bz + 0.5), 'data' => $old], null);
        if ($this->gamemode === 0) foreach (Commands::drops($n, $this->inv->held()?->name ?? '', $r) as [$dn, $dc]) { $it = Item::of($r, $dn, $dc); if ($it) $s->dropItem($it, $bx + 0.5, $by + 0.5, $bz + 0.5, 0.5); }
    }
    private function onTransaction(array $t): void {
        $type = (string)($t['transaction_type'] ?? '');
        if ($type === 'item_use') $this->onUseItem($t['transaction_data']);
        elseif ($type === 'item_use_on_entity') $this->onUseEntity($t['transaction_data']);
    }
    private function onUseItem(array $d): void {
        if (!$this->alive) return;
        $s = $this->server; $w = $s->world; $r = $this->r();
        $at = (string)$d['action_type'];
        [$bx, $by, $bz] = [to_int($d['block_position']['x']), to_int($d['block_position']['y']), to_int($d['block_position']['z'])];
        if ($at === 'break_block') { if ($this->gamemode === 1) $this->breakBlock($bx, $by, $bz); return; }
        if ($at !== 'click_block' || !$this->canReach($bx, $by, $bz)) return;
        $clicked = $w->get($bx, $by, $bz); $cn = $r->name($clicked);
        if ($this->gamemode !== 3 && $this->useBlock($bx, $by, $bz, $clicked, $cn)) return;
        $hs = to_int($d['hotbar_slot']);
        if ($hs < 0 || $hs > 8) return;
        $held = $this->inv->inv[$hs];
        if (!$held || $this->gamemode >= 2) return;
        $hash = $held->block ?: ($r->block($held->name) ?? 0);
        if (!$hash || $hash === $r->air) return;
        $face = to_int($d['face']);
        $f = self::FACE[$face] ?? self::FACE[1];
        $replace = (bool)preg_match('/^(short_grass|tall_grass|snow_layer|fern|large_fern|dead_bush|seagrass|water|lava|vine|air)$/', $cn);
        [$px, $py, $pz] = $replace ? [$bx, $by, $bz] : [$bx + $f[0], $by + $f[1], $bz + $f[2]];
        if (!preg_match('/^(air|water|lava|short_grass|tall_grass|snow_layer|fern|seagrass|vine)$/', $r->name($w->get($px, $py, $pz)))) { $this->resync($px, $py, $pz); return; }
        $placed = $this->orient($hash, $face, to_float($d['click_pos']['y'] ?? 0.5));
        $pn = $r->name($placed);
        $door = str_ends_with($pn, 'door') && !str_contains($pn, 'trap');
        if (!preg_match('/torch|flower|grass|sapling|carpet|button|rail|pressure_plate|sign|banner|tulip|poppy|dandelion|fern|mushroom|bush|vine|ladder|wire|lever|seeds/', $pn)) {
            foreach ($s->players as $o) { if ($o->gamemode === 3 || !$o->alive) continue; $top = $door ? $py + 2 : $py + 1; if (abs($o->x - ($px + 0.5)) < 0.8 && abs($o->z - ($pz + 0.5)) < 0.8 && $top > $o->y && $py < $o->y + 1.8) { $this->resync($px, $py, $pz); return; } }
        }
        if ($s->plugins->callEvent(new BlockPlaceEvent($this, new Block($pn, $px, $py, $pz)))->isCancelled()) { $this->resync($px, $py, $pz); $this->sendSlots([$hs]); return; }
        if ($door) { if ($r->name($w->get($px, $py + 1, $pz)) !== 'air') { $this->resync($px, $py, $pz); return; } $s->setBlock($px, $py + 1, $pz, $r->withStates($placed, ['upper_block_bit' => 1])); }
        $s->setBlock($px, $py, $pz, $placed);
        if (preg_match('/^(chest|trapped_chest|barrel)$/', $pn)) $s->chest($px, $py, $pz, true);
        if ($this->gamemode !== 1) { $held->count--; if ($held->count <= 0) $this->inv->inv[$hs] = null; $this->sendSlots([$hs]); }
    }
    private function orient(int $hash, int $face, float $clickY): int {
        $st = $this->r()->st($hash); $set = [];
        $yw = fmod(fmod($this->yaw, 360) + 360, 360);
        $facing = $yw >= 315 || $yw < 45 ? 'south' : ($yw < 135 ? 'west' : ($yw < 225 ? 'north' : 'east'));
        $opp = ['south' => 'north', 'north' => 'south', 'east' => 'west', 'west' => 'east'];
        $upper = $face === 0 || ($face > 1 && $clickY > 0.5);
        if (array_key_exists('pillar_axis', $st)) $set['pillar_axis'] = $face <= 1 ? 'y' : ($face <= 3 ? 'z' : 'x');
        if (array_key_exists('minecraft:cardinal_direction', $st)) $set['minecraft:cardinal_direction'] = $opp[$facing];
        if (array_key_exists('weirdo_direction', $st)) $set['weirdo_direction'] = ['east' => 0, 'west' => 1, 'south' => 2, 'north' => 3][$facing];
        if (array_key_exists('upside_down_bit', $st)) $set['upside_down_bit'] = $upper ? 1 : 0;
        if (array_key_exists('minecraft:vertical_half', $st)) $set['minecraft:vertical_half'] = $upper ? 'top' : 'bottom';
        if (array_key_exists('torch_facing_direction', $st)) $set['torch_facing_direction'] = ['unknown', 'top', 'south', 'north', 'east', 'west'][max(0, min(5, $face))];
        return $set ? $this->r()->withStates($hash, $set) : $hash;
    }
    private function useBlock(int $bx, int $by, int $bz, int $hash, string $n): bool {
        $s = $this->server; $r = $this->r(); $st = $r->st($hash);
        if (preg_match('/(door|trapdoor|fence_gate)$/', $n) && !str_contains($n, 'iron') && array_key_exists('open_bit', $st)) {
            $open = to_int($st['open_bit']) === 1 ? 0 : 1;
            $s->setBlock($bx, $by, $bz, $r->withStates($hash, ['open_bit' => $open]));
            if (str_ends_with($n, 'door') && !str_contains($n, 'trap')) { $oy = $by + (to_int($st['upper_block_bit'] ?? 0) === 1 ? -1 : 1); $other = $s->world->get($bx, $oy, $bz); if ($r->name($other) === $n) $s->setBlock($bx, $oy, $bz, $r->withStates($other, ['open_bit' => $open])); }
            return true;
        }
        if (preg_match('/^(chest|trapped_chest|barrel)$/', $n)) {
            $box = $s->chest($bx, $by, $bz, true);
            $this->closeChest(false);
            $this->chest = $box; $this->chestPos = [$bx, $by, $bz]; $this->inv->chest = $box; $this->windowType = 'container';
            $this->send('container_open', ['window_id' => 'first', 'window_type' => 'container', 'coordinates' => Server::pos($bx, $by, $bz), 'runtime_entity_id' => -1]);
            $this->sendContent('first', $box->items);
            return true;
        }
        if ($n === 'crafting_table') { $this->closeChest(false); $this->windowType = 'workbench'; $this->windowPos = [$bx, $by, $bz]; $this->send('container_open', ['window_id' => 'first', 'window_type' => 'workbench', 'coordinates' => Server::pos($bx, $by, $bz), 'runtime_entity_id' => -1]); return true; }
        return false;
    }
    public function closeChest(bool $fromServer): void {
        if (!$this->chest) return;
        $this->server->world->chunk($this->chestPos[0] >> 4, $this->chestPos[2] >> 4)->dirty = true;
        $this->chest = null; $this->chestPos = null; $this->inv->chest = null;
        if ($fromServer) { $this->send('container_close', ['window_id' => 'first', 'window_type' => 'container', 'server' => true]); $this->windowType = null; }
    }
    private function onStackRequests(array $reqs): void {
        if (count($reqs) > 64) return;
        if ($this->chestPos && (!$this->canReach(...$this->chestPos) || $this->server->chest(...[...$this->chestPos, false]) !== $this->chest)) $this->closeChest(true);
        $res = []; $drops = []; $bad = false;
        foreach ($reqs as $req) { $r = $this->alive && $this->gamemode !== 3 ? $this->inv->handle($req, $this->gamemode === 1, $this->windowType === 'workbench', $drops) : ['status' => 'error', 'request_id' => $req['request_id']]; if ($r['status'] !== 'ok') $bad = true; $res[] = $r; }
        $this->send('item_stack_response', ['responses' => $res]);
        if ($this->chest) { $this->server->world->chunk($this->chestPos[0] >> 4, $this->chestPos[2] >> 4)->dirty = true; foreach ($this->server->players as $o) if ($o !== $this && $o->chest === $this->chest) $o->sendContent('first', $this->chest->items); }
        $yr = deg2rad($this->yaw);
        foreach ($drops as $it) $this->server->dropItem($it, $this->x - sin($yr) * 1.5, $this->y + 1.3, $this->z + cos($yr) * 1.5, 2);
        if ($bad) $this->sendInventory();
        $this->broadcastHeld();
    }
    private function broadcastHeld(): void {
        $h = $this->inv->held(); $k = $h ? "{$h->id}:{$h->count}" : '0';
        if ($k === $this->lastHeld) return;
        $this->lastHeld = $k;
        $this->server->broadcast('mob_equipment', ['runtime_entity_id' => $this->id, 'item' => Item::wire($h), 'slot' => $this->inv->selected, 'selected_slot' => $this->inv->selected, 'window_id' => 'inventory'], $this);
    }
    private function onUseEntity(array $d): void {
        if (($d['action_type'] ?? '') !== 'attack' || !$this->alive || $this->gamemode === 3 || !$this->server->propBool('pvp', true)) return;
        $t = $this->server->players[to_int($d['entity_runtime_id'])] ?? null;
        if (!$t || $t === $this || !$t->alive) return;
        $dx = $t->x - $this->x; $dy = $t->y - $this->y; $dz = $t->z - $this->z;
        if ($dx * $dx + $dy * $dy + $dz * $dz > 49) return;
        $now = microtime(true);
        if ($now - $t->hurtAt < 0.45) return;
        $t->hurtAt = $now;
        $t->damage(Commands::damage($this->inv->held()?->name ?? ''), "は {$this->name} に倒された");
        $len = max(0.01, hypot($dx, $dz));
        $t->send('set_entity_motion', ['runtime_entity_id' => $t->id, 'velocity' => Server::vec($dx / $len * 0.4, 0.35, $dz / $len * 0.4), 'tick' => 0]);
    }
    public function damage(float $amount, string $why): void {
        if (!$this->alive || $this->gamemode === 1 || $this->gamemode === 3) return;
        $this->health = max(0, $this->health - $amount);
        $this->sendHealth();
        $this->server->broadcast('entity_event', ['runtime_entity_id' => $this->id, 'event_id' => 'hurt_animation', 'data' => 0], null);
        if ($this->health <= 0) $this->die($why);
    }
    private function die(string $why): void {
        $s = $this->server;
        $this->alive = false;
        $ev = $s->plugins->callEvent(new PlayerDeathEvent($this, "§c{$this->name} $why"));
        if ($ev->getDeathMessage() !== '') $s->message($ev->getDeathMessage());
        $s->broadcast('entity_event', ['runtime_entity_id' => $this->id, 'event_id' => 'death_animation', 'data' => 0], null);
        foreach ($this->inv->returnUi() as $it) $s->dropItem($it, $this->x, $this->y, $this->z, 1.5);
        if (!$s->propBool('keep-inventory', false)) {
            foreach (['inv', 'armor', 'offhand'] as $k) foreach ($this->inv->{$k} as $i => $it) { if ($it) $s->dropItem($it, $this->x, $this->y, $this->z, 1.5); $this->inv->{$k}[$i] = null; }
            $this->sendInventory();
        }
        $w = $s->world;
        $this->send('respawn', ['position' => Server::vec($w->spawnX + 0.5, $w->spawnY + self::EYE, $w->spawnZ + 0.5), 'state' => 1, 'runtime_entity_id' => $this->id]);
    }
    private function respawn(): void {
        $w = $this->server->world;
        [$this->x, $this->y, $this->z] = [$w->spawnX + 0.5, (float)$w->spawnY, $w->spawnZ + 0.5];
        $this->health = 20; $this->alive = true; $this->fallStart = null;
        $this->send('respawn', ['position' => Server::vec($this->x, $this->y + self::EYE, $this->z), 'state' => 1, 'runtime_entity_id' => $this->id]);
        $this->sendAttributes();
        $this->teleport($this->x, $this->y, $this->z);
    }
    private function onChat(string $msg): void {
        $msg = u_cut($msg, 256);
        if (trim($msg) === '' || !$this->spawned) return;
        if ($msg[0] === '/') { Commands::run($this->server, $this, substr($msg, 1)); return; }
        $ev = $this->server->plugins->callEvent(new PlayerChatEvent($this, $msg));
        if ($ev->isCancelled()) return;
        echo "💬 <{$this->name}> {$ev->getMessage()}\n";
        $this->server->broadcast('text', ['needs_translation' => false, 'category' => 'authored', 'type' => 'chat', 'source_name' => $this->name, 'message' => $ev->getMessage(), 'xuid' => $this->xuid, 'platform_chat_id' => '', 'has_filtered_message' => false], null);
    }
    public function save(): void {
        if (!$this->started || !$this->saveKey || $this->rejected) return;
        World::atomic($this->server->world->playerFile($this->saveKey), json_encode(['name' => $this->name, 'pos' => ['x' => $this->x, 'y' => $this->y, 'z' => $this->z], 'yaw' => $this->yaw, 'gamemode' => $this->gamemode, 'health' => $this->health, 'inventory' => $this->inv->toArray()]));
    }
    public function leave(?string $reason): void {
        $s = $this->server;
        unset($s->connecting[spl_object_id($this)]);
        if ($this->closed) return;
        $this->closed = true;
        if ($reason !== null) $this->conn->disconnect($reason);
        if (!$this->started || $this->rejected) return;
        foreach ($this->inv->returnUi() as $it) $s->dropItem($it, $this->x, $this->y, $this->z, 0.5);
        try { $this->save(); } catch (Throwable $e) { echo "⚠️ {$this->name} を保存できませんでした: {$e->getMessage()}\n"; }
        if (!$this->spawned) return;
        unset($s->players[$this->id]);
        $ev = $s->plugins->callEvent(new PlayerQuitEvent($this, "§e{$this->name} がゲームを抜けました"));
        $s->broadcast('remove_entity', ['entity_id_self' => $this->id], null);
        $s->broadcast('player_list', ['records' => [['type' => 'remove', 'legacy_type' => 1, 'uuid' => $this->uuid]]], null);
        if ($ev->getQuitMessage() !== '') $s->message($ev->getQuitMessage());
    }

    // ---- プラグインから見える所(PMMP と同じ名前) ----
    public function getName(): string { return $this->name; }
    public function sendMessage(string $m): void { $this->send('text', ['needs_translation' => false, 'category' => 'message_only', 'type' => 'raw', 'message' => $m, 'xuid' => '', 'platform_chat_id' => '', 'has_filtered_message' => false]); }
    public function isOp(): bool { return $this->op; }
    public function getPosition(): Vector3 { return new Vector3($this->x, $this->y, $this->z); }
    public function getLocation(): Vector3 { return $this->getPosition(); }
    public function getGamemode(): int { return $this->gamemode; }
    public function setGamemode(int $m): void {
        if ($m < 0 || $m > 3) return;
        $this->gamemode = $m;
        $this->send('set_player_game_type', ['gamemode' => self::GM[$m]]);
        $this->sendAbilities();
        $this->server->broadcast('update_player_game_type', ['gamemode' => self::GM[$m], 'player_unique_id' => $this->id, 'tick' => $this->server->tick], $this);
    }
    public function getHealth(): float { return $this->health; }
    public function setHealth(float $h): void { $this->health = max(0, min(20, $h)); $this->sendHealth(); if ($this->health <= 0) $this->die('は倒された'); }
    public function teleport(mixed $x, ?float $y = null, ?float $z = null): void {
        if ($x instanceof Vector3) [$x, $y, $z] = [$x->x, $x->y, $x->z];
        [$this->x, $this->y, $this->z] = [(float)$x, (float)$y, (float)$z]; $this->fallStart = null; $this->center = null;
        $mp = ['runtime_id' => $this->id, 'position' => Server::vec($this->x, $this->y + self::EYE, $this->z), 'pitch' => $this->pitch, 'yaw' => $this->yaw, 'head_yaw' => $this->headYaw, 'mode' => 'teleport', 'on_ground' => false, 'ridden_runtime_id' => 0, 'teleport' => ['cause' => 'command', 'source_entity_type' => 0], 'tick' => $this->server->tick];
        $this->send('move_player', $mp);
        $this->server->broadcast('move_player', $mp, $this);
    }
    public function kick(string $reason = '追い出されました'): void { $this->leave($reason); }
    public function giveItem(string $name, int $count): int { $it = Item::of($this->r(), $name, max(1, min(64 * 36, $count))); if (!$it) return 0; $changed = []; $left = $this->inv->add($it, $changed); $this->sendSlots($changed); return $it->count - $left; }
    public function isOnline(): bool { return $this->spawned && !$this->closed; }
    public function getXuid(): string { return $this->xuid; }
    public function getUniqueId(): string { return $this->uuid; }
}
