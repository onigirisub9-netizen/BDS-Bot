package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.net.Connection;
import jp.bdsbot.nukkit.plugin.Events;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 1人分(つながってから出ていくまで) */
public final class Player implements Connection.Listener, PlayerApi {
    static final double EYE = 1.62;
    static final int[][] FACE = { { 0, -1, 0 }, { 0, 1, 0 }, { 0, 0, -1 }, { 0, 0, 1 }, { -1, 0, 0 }, { 1, 0, 0 } };
    static final String[] GM = { "survival", "creative", "adventure", "spectator" };

    final Server server;
    final Registry r;
    public Connection conn;
    public final long id;
    public String name = "?", uuid, xuid = "";
    public double x, y, z;
    public float yaw, pitch, headYaw;
    public int gamemode = 0;
    public float health = 20;
    public boolean alive = true, spawned = false, started = false, joined = false, closed = false, rejected = false, op = false;
    final long createdAt = System.currentTimeMillis();
    public final Inventory inv;
    final Set<Long> loaded = new HashSet<>();
    final List<long[]> queue = new ArrayList<>();
    int radius = 0;
    long centerKey = Long.MIN_VALUE;
    boolean spawnSent = false;
    Double fallStart = null;
    String saveKey;
    int[] breaking;
    String windowType;
    Item[] chest;
    int[] chestPos;

    /** 開いているチェストの画面を閉じる(server: サーバーから閉じる = 相手の画面も閉じさせる) */
    void closeChest(boolean fromServer) {
        if (chest == null) return;
        Chunk c = server.world.chunk(chestPos[0] >> 4, chestPos[2] >> 4);
        c.dirty = true;
        chest = null; chestPos = null; inv.chest = null;
        if (fromServer) { send("container_close", m("window_id", "first", "window_type", "container", "server", true)); windowType = null; }
    }
    int[] windowPos;
    Map<String, Object> skin;

    Player(Server server) {
        this.server = server;
        this.r = server.registry;
        this.id = server.entityId();
        this.inv = new Inventory(r, server.recipes);
    }

    void attach(Connection c) { conn = c; }

    // ===== 通信から =====
    @Override public void onLogin(Connection c) { server.run(this::join); }
    @Override public void onPacket(Connection c, String name, Map<String, Object> p) { server.run(() -> { try { handle(name, p); } catch (Exception e) { server.log("⚠️ " + this.name + " の " + name + " でエラー: " + e); e.printStackTrace(); } }); }
    @Override public void onClose(Connection c) { server.run(() -> leave(null)); }

    void send(String name, Map<String, Object> p) { conn.send(name, p); }
    static Map<String, Object> m(Object... kv) { Map<String, Object> m = new LinkedHashMap<>(); for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]); return m; }

    // ===== 入る =====
    void join() {
        name = conn.name.length() > 32 ? conn.name.substring(0, 32) : conn.name;
        uuid = conn.uuid;
        xuid = conn.xuid;
        if (name.trim().isEmpty() || name.matches(".*[\"\\x00-\\x1f].*")) { reject("その名前は使えません"); return; }
        if (server.propBool("white-list", false)) {
            try { if (!Files.readAllLines(server.root.resolve("white-list.txt")).stream().anyMatch(l -> l.trim().equalsIgnoreCase(name))) { reject("このサーバーの許可リストに入っていません"); return; } }
            catch (Exception e) { reject("このサーバーの許可リストに入っていません"); return; }
        }
        for (Player o : server.players.values()) if (o.name.equalsIgnoreCase(name)) { reject("その名前の人はもう入っています"); return; }
        for (Player o : server.connecting) if (o != this && o.joined && !o.closed && o.name.equalsIgnoreCase(name)) { reject("その名前の人はもう入っています"); return; }
        long count = server.players.size() + server.connecting.stream().filter(o -> o != this && o.joined && !o.closed).count();
        if (count >= server.propInt("max-players", 20)) { reject("満員です"); return; }
        joined = true;
        send("play_status", m("status", "login_success"));
        send("resource_packs_info", m("must_accept", false, "has_addons", false, "has_scripts", false, "disable_vibrant_visuals", false,
            "world_template", m("uuid", "00000000-0000-0000-0000-000000000000", "version", "0.0.0"), "texture_packs", new ArrayList<>()));
    }

    void reject(String why) { rejected = true; conn.disconnect(why); }

    void handle(String name, Map<String, Object> p) {
        if (rejected || closed || !joined) return;
        if (!started && !name.equals("resource_pack_client_response")) return;
        if (!spawned && !jp.bdsbot.nukkit.util.Compat.listOf("request_chunk_radius", "set_local_player_as_initialized", "player_auth_input", "resource_pack_client_response").contains(name)) return;
        switch (name) {
            case "resource_pack_client_response": {
                String st = String.valueOf(p.get("response_status"));
                if (st.equals("have_all_packs") || st.equals("send_packs")) send("resource_pack_stack", m("must_accept", false, "resource_packs", new ArrayList<>(), "game_version", "*", "experiments", new ArrayList<>(), "experiments_previously_used", false, "has_editor_packs", false));
                else if (st.equals("completed") && !started) startGame();
                return;
            }
            case "request_chunk_radius": setRadius((int) Bin.toLong(p.get("chunk_radius"))); return;
            case "set_local_player_as_initialized": if (spawnSent) onSpawned(); return;
            case "player_auth_input": onInput(p); return;
            case "inventory_transaction": onTransaction(Json.obj(p.get("transaction"))); return;
            case "item_stack_request": onStackRequests(Json.arr(p.get("requests"))); return;
            case "mob_equipment": {
                long s = Bin.toLong(p.get("selected_slot"));
                if ("inventory".equals(p.get("window_id")) && s >= 0 && s <= 8) { inv.selected = (int) s; broadcastHeld(); }
                return;
            }
            case "text": if ("chat".equals(p.get("type"))) onChat(String.valueOf(p.get("message"))); return;
            case "command_request": Commands.run(server, this, String.valueOf(p.get("command")).replaceFirst("^/", "")); return;
            case "animate": if ("swing_arm".equals(p.get("action_id"))) { Map<String, Object> a = new LinkedHashMap<>(p); a.put("runtime_entity_id", id); server.broadcast("animate", a, this); } return;
            case "interact":
                if ("open_inventory".equals(p.get("action_id")) && alive) { windowType = "inventory"; send("container_open", m("window_id", "inventory", "window_type", "inventory", "coordinates", Server.pos((int) x, (int) y, (int) z), "runtime_entity_id", id)); }
                return;
            case "container_close": {
                List<Integer> changed = new ArrayList<>();
                for (Item it : inv.returnUi(changed)) server.dropItem(it, x, y, z, 500);
                if (!changed.isEmpty()) sendSlots(changed);
                windowType = null;
                closeChest(false);
                send("container_close", m("window_id", p.get("window_id"), "window_type", p.get("window_type"), "server", false));
                return;
            }
            case "respawn": if (!alive && Bin.toLong(p.get("state")) == 2) respawn(); return;
            default:
        }
    }

    void startGame() {
        started = true;
        World w = server.world;
        saveKey = "offline-" + name.toLowerCase();
        Map<String, Object> saved = null;
        try { if (Files.exists(w.playerFile(saveKey))) saved = Json.obj(Json.parse(new String(Files.readAllBytes(w.playerFile(saveKey)), java.nio.charset.StandardCharsets.UTF_8))); } catch (Exception ignored) {}
        x = w.spawnX + 0.5; y = w.spawnY; z = w.spawnZ + 0.5;
        String gm = server.prop("gamemode", "survival").toLowerCase();
        gamemode = gm.startsWith("c") || gm.equals("1") ? 1 : gm.startsWith("a") || gm.equals("2") ? 2 : 0;
        if (saved != null) {
            Map<String, Object> pos = Json.obj(saved.get("pos"));
            x = Bin.toDouble(pos.get("x")); y = Bin.toDouble(pos.get("y")); z = Bin.toDouble(pos.get("z"));
            yaw = (float) Bin.toDouble(saved.get("yaw"));
            gamemode = (int) Bin.toLong(saved.get("gamemode"));
            health = (float) Bin.toDouble(saved.get("health"));
            if (health <= 0) { health = 20; x = w.spawnX + 0.5; y = w.spawnY; z = w.spawnZ + 0.5; }
            inv.load(saved.get("inventory") instanceof Map ? Json.obj(saved.get("inventory")) : null);
        }
        op = server.isOpName(name);
        Map<String, Object> sg = new LinkedHashMap<>(server.startGameTemplate);
        sg.put("entity_id", id);
        sg.put("runtime_entity_id", id);
        sg.put("player_gamemode", GM[gamemode]);
        sg.put("player_position", Server.vec(x, y + EYE, z));
        sg.put("rotation", m("x", (double) pitch, "z", (double) yaw));
        sg.put("seed", jp.bdsbot.nukkit.util.Compat.listOf(0L, (long) w.seed & 0xffffffffL));
        sg.put("generator", "flat".equals(w.type) ? 2L : 1L);
        sg.put("world_gamemode", GM[Math.min(2, gamemodeOf(server.prop("gamemode", "survival")))]);
        sg.put("difficulty", (long) difficulty());
        sg.put("spawn_position", Server.pos(w.spawnX, w.spawnY, w.spawnZ));
        sg.put("day_cycle_stop_time", w.time & 0x7fffffffL);
        sg.put("permission_level", op ? "operator" : "member");
        sg.put("level_id", server.prop("level-name", "world"));
        sg.put("world_name", server.motdName);
        sg.put("current_tick", jp.bdsbot.nukkit.util.Compat.listOf(0L, server.tick));
        sg.put("multiplayer_correlation_id", "bds-nukkit-" + Long.toHexString(id));
        sg.put("engine", "1.26.66");
        List<Object> rules = new ArrayList<>();
        for (Object o : Json.arr(sg.get("gamerules"))) {
            Map<String, Object> rule = new LinkedHashMap<>(Json.obj(o));
            String rn = String.valueOf(rule.get("name"));
            if (rn.equals("keepInventory")) rule.put("value", server.propBool("keep-inventory", false));
            if (rn.equals("pvp")) rule.put("value", server.propBool("pvp", true));
            if (rn.equals("doMobSpawning")) rule.put("value", false);
            if (rn.equals("showCoordinates")) rule.put("value", true);
            rules.add(rule);
        }
        sg.put("gamerules", rules);
        send("player_list", m("records", jp.bdsbot.nukkit.util.Compat.listOf(listRecord())));
        conn.sendRaw(server.cachedFor(conn).get("voxel_shapes"));
        send("start_game", sg);
        if (conn.protocol() == Connection.PROTOCOL) for (byte[] b : server.cachedEntityProps) conn.sendRaw(b);
        else for (Map.Entry<String, byte[]> e : server.cachedFor(conn).entrySet()) if (e.getKey().startsWith("sync_entity_property#")) conn.sendRaw(e.getValue());
        conn.sendRaw(server.cachedFor(conn).get("item_registry"));
        send("set_spawn_position", m("spawn_type", "world", "player_position", Server.pos(w.spawnX, w.spawnY, w.spawnZ), "dimension", 0L, "world_position", Server.pos(w.spawnX, w.spawnY, w.spawnZ)));
        send("set_time", m("time", w.time & 0x7fffffffL));
        send("set_difficulty", m("difficulty", (long) difficulty()));
        send("set_commands_enabled", m("enabled", true));
        send("update_adventure_settings", m("no_pvm", false, "no_mvp", false, "immutable_world", false, "show_name_tags", true, "auto_jump", true));
        sendAbilities();
        conn.sendRaw(server.cachedFor(conn).get("biome_definition_list"));
        conn.sendRaw(server.cachedFor(conn).get("available_entity_identifiers"));
        conn.sendRaw(server.cachedFor(conn).get("camera_presets"));
        conn.sendRaw(server.cachedFor(conn).get("camera_aim_assist_presets"));
        sendAttributes();
        conn.sendRaw(server.cachedFor(conn).get("creative_content"));
        conn.sendRaw(server.cachedFor(conn).get("trim_data"));
        sendInventory();
        conn.sendRaw(server.cachedFor(conn).get("crafting_data"));
        send("available_commands", Commands.list(server, this));
        List<Object> recs = new ArrayList<>();
        for (Player o : server.players.values()) recs.add(o.listRecord());
        if (!recs.isEmpty()) send("player_list", m("records", recs));
        server.log("➡️ " + name + " が入ってきています(" + conn.rak.ip() + (conn.protocol() != Connection.PROTOCOL ? "・版 " + server.versions.names.get(conn.protocol()) : "") + ")");
    }

    int difficulty() { String d = server.prop("difficulty", "normal").toLowerCase(); return d.startsWith("p") || d.equals("0") ? 0 : d.startsWith("e") || d.equals("1") ? 1 : d.startsWith("h") || d.equals("3") ? 3 : 2; }
    static int gamemodeOf(String s) { s = s.toLowerCase(); return s.startsWith("c") || s.equals("1") ? 1 : s.startsWith("a") || s.equals("2") ? 2 : s.startsWith("sp") || s.equals("3") ? 3 : 0; }

    Map<String, Object> listRecord() {
        return m("type", "add", "legacy_type", 0L, "uuid", uuid, "entity_unique_id", id, "username", name, "xbox_user_id", xuid, "play_fab_id", "", "platform_chat_id", "",
            "build_platform", Bin.toLong(conn.clientData.getOrDefault("DeviceOS", 0L)), "skin_data", skin(), "is_teacher", false, "is_host", false, "is_subclient", false, "player_color", -1L);
    }

    /** ログインの見た目 -> 通信の形(読めなければ、ふつうの見た目) */
    Map<String, Object> skin() {
        if (skin != null) return skin;
        Map<String, Object> c = conn.clientData;
        java.util.Base64.Decoder b64 = java.util.Base64.getDecoder();
        Map<String, Object> s;
        try {
            int w = (int) Bin.toLong(c.get("SkinImageWidth")), h = (int) Bin.toLong(c.get("SkinImageHeight"));
            byte[] data = b64.decode(String.valueOf(c.get("SkinData")));
            if (data.length != w * h * 4 || data.length == 0) throw new IllegalStateException();
            s = baseSkin(String.valueOf(c.getOrDefault("SkinId", "Standard_Custom")), m("width", (long) w, "height", (long) h, "data", data));
            s.put("skin_resource_pack", new String(b64.decode(String.valueOf(c.getOrDefault("SkinResourcePatch", ""))), java.nio.charset.StandardCharsets.UTF_8));
            String geo = c.get("SkinGeometryData") == null ? "" : new String(b64.decode(String.valueOf(c.get("SkinGeometryData"))), java.nio.charset.StandardCharsets.UTF_8);
            if (!geo.isEmpty()) s.put("geometry_data", geo);
            s.put("arm_size", "slim".equals(c.get("ArmSize")) ? "slim" : "wide");
            server.proto.writePacket("player_skin", m("uuid", uuid, "skin", s, "skin_name", "", "old_skin_name", "", "is_verified", true)); // (送れる形か試す)
        } catch (Exception e) {
            byte[] gray = new byte[64 * 64 * 4];
            java.util.Arrays.fill(gray, (byte) 0xaa);
            s = baseSkin("Standard_Custom", m("width", 64L, "height", 64L, "data", gray));
        }
        return skin = s;
    }

    Map<String, Object> baseSkin(String id, Map<String, Object> image) {
        return m("skin_id", id, "skin_resource_pack", "{\"geometry\":{\"default\":\"geometry.humanoid.custom\"}}", "skin_data", image, "animations", new ArrayList<>(),
            "cape_data", m("width", 0L, "height", 0L, "data", new byte[0]), "geometry_data", "null\n", "geometry_data_version", "0.0.0", "animation_data", "", "cape_id", "",
            "full_skin_id", id + "-" + this.id, "arm_size", "wide", "skin_color", 0L, "personal_pieces", new ArrayList<>(), "piece_tint_colors", new ArrayList<>(), "premium", false,
            "persona", false, "cape_on_classic", false, "primary_user", true, "overriding_player_appearance", false, "trusted", "false", "profile_hash", "");
    }

    Map<String, Object> abilityLayer() {
        boolean creative = gamemode == 1, spectator = gamemode == 3;
        Map<String, Object> en = m("build", !spectator && gamemode != 2, "mine", !spectator && gamemode != 2, "doors_and_switches", !spectator, "open_containers", !spectator,
            "attack_players", !spectator, "attack_mobs", !spectator, "operator_commands", op, "teleport", op, "invulnerable", creative || spectator, "flying", spectator,
            "may_fly", creative || spectator, "instant_build", creative, "lightning", false, "fly_speed", false, "walk_speed", false, "muted", false, "world_builder", false,
            "no_clip", spectator, "privileged_builder", false, "vertical_fly_speed", false);
        Map<String, Object> all = new LinkedHashMap<>();
        for (String k : en.keySet()) all.put(k, true);
        return m("type", "base", "allowed", all, "enabled", en, "fly_speed", 0.05, "vertical_fly_speed", 1.0, "walk_speed", 0.1);
    }

    void sendAbilities() { send("update_abilities", m("entity_unique_id", id, "permission_level", op ? "operator" : "member", "command_permission", op ? "operator" : "normal", "abilities", jp.bdsbot.nukkit.util.Compat.listOf(abilityLayer()))); }

    static Map<String, Object> attr(String name, double cur, double min, double max, double def) { return m("min", min, "max", max, "current", cur, "default_min", min, "default_max", max, "default", def, "name", name, "modifiers", new ArrayList<>()); }

    void sendAttributes() {
        List<Object> a = jp.bdsbot.nukkit.util.Compat.listOf(attr("minecraft:health", health, 0, 20, 20), attr("minecraft:player.hunger", 20, 0, 20, 20), attr("minecraft:player.saturation", 5, 0, 20, 5),
            attr("minecraft:player.exhaustion", 0, 0, 20, 0), attr("minecraft:player.level", 0, 0, 24791, 0), attr("minecraft:player.experience", 0, 0, 1, 0),
            attr("minecraft:movement", 0.1, 0, 3.4028234663852886e38, 0.1), attr("minecraft:underwater_movement", 0.02, 0, 3.4028234663852886e38, 0.02),
            attr("minecraft:lava_movement", 0.02, 0, 3.4028234663852886e38, 0.02), attr("minecraft:absorption", 0, 0, 16, 0));
        send("update_attributes", m("runtime_entity_id", id, "attributes", a, "tick", server.tick));
    }

    void sendHealth() { send("update_attributes", m("runtime_entity_id", id, "attributes", jp.bdsbot.nukkit.util.Compat.listOf(attr("minecraft:health", Math.max(0, health), 0, 20, 20)), "tick", server.tick)); }

    void sendInventory() {
        sendContent("inventory", inv.inv); sendContent("armor", inv.armor); sendContent("offhand", inv.offhand);
        send("player_hotbar", m("selected_slot", (long) inv.selected, "window_id", "inventory", "select_slot", true));
    }
    void sendContent(String window, Item[] items) {
        List<Object> l = new ArrayList<>();
        for (Item it : items) l.add(Item.wire(it));
        send("inventory_content", m("window_id", window, "input", l, "container", m("container_id", "anvil_input"), "storage_item", Item.wire(null)));
    }
    public void sendSlots(List<Integer> slots) {
        for (int s : new HashSet<>(slots)) send("inventory_slot", m("window_id", "inventory", "slot", (long) s, "container", m("container_id", "anvil_input"), "storage_item", Item.wire(null), "item", Item.wire(inv.inv[s])));
    }

    void setRadius(int want) {
        int max = server.propInt("view-distance", 8);
        radius = Math.max(2, Math.min(want <= 0 ? max : want, max));
        send("chunk_radius_update", m("chunk_radius", (long) radius));
        centerKey = Long.MIN_VALUE;
    }

    // ===== 毎 tick =====
    void tick() {
        if (!spawned && !closed && System.currentTimeMillis() - createdAt > 90000) { rejected = true; leave("入るのに時間がかかりすぎました"); return; }
        if (radius == 0 || !started || closed) return;
        int cx = (int) Math.floor(x) >> 4, cz = (int) Math.floor(z) >> 4;
        long key = World.key(cx, cz);
        if (key != centerKey) {
            centerKey = key;
            send("network_chunk_publisher_update", m("coordinates", Server.pos((int) Math.floor(x), (int) Math.floor(y), (int) Math.floor(z)), "radius", (long) radius * 16, "saved_chunks", new ArrayList<>()));
            Set<Long> keep = new HashSet<>();
            queue.clear();
            for (int dx = -radius; dx <= radius; dx++) for (int dz = -radius; dz <= radius; dz++) {
                if (dx * dx + dz * dz > radius * radius) continue;
                long k = World.key(cx + dx, cz + dz);
                keep.add(k);
                if (!loaded.contains(k)) queue.add(new long[] { cx + dx, cz + dz, dx * dx + dz * dz });
            }
            loaded.retainAll(keep);
            queue.sort((a, b) -> Long.compare(a[2], b[2]));
        }
        int budget = spawned ? 4 : 12;
        while (budget-- > 0 && !queue.isEmpty()) {
            long[] q = queue.remove(0);
            Chunk c = server.world.chunk((int) q[0], (int) q[1]);
            int[] count = new int[1];
            byte[] payload = c.encode(count);
            send("level_chunk", m("x", q[0], "z", q[1], "dimension", 0L, "sub_chunk_count", (long) count[0], "cache_enabled", false, "blobs", new ArrayList<>(), "payload", payload, "client_biome_update", false));
            loaded.add(World.key((int) q[0], (int) q[1]));
        }
        if (!spawnSent && queue.isEmpty()) {
            spawnSent = true;
            send("respawn", m("position", Server.vec(x, y + EYE, z), "state", 1L, "runtime_entity_id", 0L));
            send("play_status", m("status", "player_spawn"));
        }
        if (spawned && windowType != null && windowType.equals("workbench") && windowPos != null) {
            if (!canReach(windowPos[0], windowPos[1], windowPos[2]) || !r.blockName(server.world.getBlock(windowPos[0], windowPos[1], windowPos[2])).equals("crafting_table")) {
                send("container_close", m("window_id", "first", "window_type", "workbench", "server", true));
                windowType = null;
                List<Integer> changed = new ArrayList<>();
                for (Item it : inv.returnUi(changed)) server.dropItem(it, x, y, z, 500);
                sendSlots(changed);
            }
        }
    }

    void onSpawned() {
        if (spawned) return;
        spawned = true;
        server.connecting.remove(this);
        server.players.put(id, this);
        server.broadcast("player_list", m("records", jp.bdsbot.nukkit.util.Compat.listOf(listRecord())), this);
        for (Player o : server.players.values()) {
            if (o == this) continue;
            o.send("add_player", addPacket());
            send("add_player", o.addPacket());
        }
        for (Server.DroppedItem d : server.items.values()) send("add_item_entity", server.itemPacket(d));
        teleport(x, y, z);
        Events.PlayerJoinEvent ev = server.plugins.callEvent(new Events.PlayerJoinEvent(this, "§e" + name + " がゲームに参加しました"));
        if (ev.getJoinMessage() != null && !ev.getJoinMessage().isEmpty()) server.message(ev.getJoinMessage());
        sendMessage("§aようこそ " + server.motdName + " へ! §7/help でコマンドの一覧");
    }

    Map<String, Object> addPacket() {
        Map<String, Object> layer = abilityLayer();
        return m("uuid", uuid, "username", name, "runtime_id", id, "platform_chat_id", "", "position", Server.vec(x, y + EYE, z), "velocity", Server.vec(0, 0, 0),
            "pitch", (double) pitch, "yaw", (double) yaw, "head_yaw", (double) headYaw, "held_item", Item.wire(inv.held()), "gamemode", GM[gamemode],
            "metadata", new ArrayList<>(), "properties", m("ints", new ArrayList<>(), "floats", new ArrayList<>()), "unique_id", id, "permission_level", "member",
            "command_permission", "normal", "abilities", jp.bdsbot.nukkit.util.Compat.listOf(layer), "links", new ArrayList<>(), "device_id", "");
    }

    // ===== 動き =====
    @SuppressWarnings("unchecked")
    void onInput(Map<String, Object> p) {
        if (!spawned) return;
        Map<String, Object> pos = Json.obj(p.get("position"));
        double nx = Bin.toDouble(pos.get("x")), ny = Bin.toDouble(pos.get("y")) - EYE, nz = Bin.toDouble(pos.get("z"));
        float nyaw = (float) Bin.toDouble(p.get("yaw")), npitch = (float) Bin.toDouble(p.get("pitch")), nhead = (float) Bin.toDouble(p.get("head_yaw"));
        if (!Double.isFinite(nx + ny + nz + nyaw + npitch + nhead) || Math.abs(nx) > 3e7 || Math.abs(nz) > 3e7 || ny < -1000 || ny > 2000) return;
        Map<String, Object> flags = p.get("input_data") instanceof Map ? (Map<String, Object>) p.get("input_data") : jp.bdsbot.nukkit.util.Compat.mapOf();
        if (alive) {
            // 1回で大きく動きすぎたら、元の位置に戻す(瞬間移動のずるを止める)
            if (Math.hypot(nx - x, Math.hypot(ny - y, nz - z)) > 10 && gamemode != 3) { teleport(x, y, z); return; }
            double dy = ny - y;
            boolean moved = nx != x || ny != y || nz != z || nyaw != yaw || npitch != pitch || nhead != headYaw;
            x = nx; y = ny; z = nz; yaw = nyaw; pitch = npitch; headYaw = nhead;
            trackFall(dy, flags);
            if (moved) server.broadcast("move_player", m("runtime_id", id, "position", Server.vec(x, y + EYE, z), "pitch", (double) pitch, "yaw", (double) yaw, "head_yaw", (double) headYaw, "mode", "normal", "on_ground", Bin.toBool(flags.get("vertical_collision")), "ridden_runtime_id", 0L, "tick", server.tick), this);
        }
        if (p.get("block_action") instanceof List) for (Object a : Json.arr(p.get("block_action"))) onBlockAction(Json.obj(a));
        if (p.get("transaction") instanceof Map && Json.obj(p.get("transaction")).get("data") instanceof Map) onUseItem(Json.obj(Json.obj(p.get("transaction")).get("data")));
        if (p.get("item_stack_request") instanceof Map) onStackRequests(jp.bdsbot.nukkit.util.Compat.listOf(p.get("item_stack_request")));
        if (y < -128 && alive) damage(1000, "は奈落に落ちた");
    }

    void trackFall(double dy, Map<String, Object> flags) {
        boolean ground = Bin.toBool(flags.get("vertical_collision")) && dy <= 0;
        String block = r.blockName(server.world.getBlock((int) Math.floor(x), (int) Math.floor(y), (int) Math.floor(z)));
        if (block.matches(".*(water|ladder|vine|scaffolding|cobweb).*") || Bin.toBool(flags.get("start_flying")) || gamemode == 1 || gamemode == 3) { fallStart = null; return; }
        if (!ground) { if (dy < 0 && fallStart == null) fallStart = y - dy; if (dy > 0) fallStart = null; return; }
        if (fallStart != null) { double dist = fallStart - y; fallStart = null; if (dist > 3.5) damage((float) Math.floor(dist - 3), "は高い所から落ちた"); }
    }

    // ===== ブロック =====
    boolean canReach(int bx, int by, int bz) { double dx = bx + 0.5 - x, dy = by + 0.5 - (y + EYE), dz = bz + 0.5 - z; return dx * dx + dy * dy + dz * dz <= 144; }

    void onBlockAction(Map<String, Object> a) {
        if (!alive) return;
        Map<String, Object> p = Json.obj(a.get("position"));
        int bx = (int) Bin.toLong(p.get("x")), by = (int) Bin.toLong(p.get("y")), bz = (int) Bin.toLong(p.get("z"));
        String act = String.valueOf(a.get("action"));
        boolean same = breaking != null && breaking[0] == bx && breaking[1] == by && breaking[2] == bz;
        if (gamemode == 1 && (act.equals("start_break") || act.equals("predict_break") || act.equals("creative_player_destroy_block"))) breakBlock(bx, by, bz);
        else if (gamemode != 1 && act.equals("predict_break")) { if (same) breakBlock(bx, by, bz); else resyncBlock(bx, by, bz); breaking = null; }
        else if (act.equals("start_break") || act.equals("continue_break") || act.equals("crack_break")) { if (act.equals("start_break") || breaking == null) breaking = new int[] { bx, by, bz }; }
        else if (act.equals("abort_break") || act.equals("stop_break")) breaking = null;
    }

    void resyncBlock(int bx, int by, int bz) {
        send("update_block", m("position", Server.pos(bx, by, bz), "block_runtime_id", (long) server.world.getBlock(bx, by, bz), "flags", jp.bdsbot.nukkit.util.Compat.mapOf("neighbors", true, "network", true), "layer", 0L));
    }

    void breakBlock(int bx, int by, int bz) {
        World w = server.world;
        int old = w.getBlock(bx, by, bz);
        String bname = r.blockName(old);
        if (old == r.air) return;
        if (!canReach(bx, by, bz) || gamemode >= 2 || (bname.equals("bedrock") && gamemode != 1)) { resyncBlock(bx, by, bz); return; }
        if (server.plugins.callEvent(new Events.BlockBreakEvent(this, new Events.Block(bname, bx, by, bz))).isCancelled()) { resyncBlock(bx, by, bz); return; }
        Map<String, Object> st = r.states(old);
        if (bname.endsWith("door") && !bname.contains("trap")) {
            int oy = by + (Bin.toLong(st.get("upper_block_bit")) == 1 ? -1 : 1);
            if (r.blockName(w.getBlock(bx, oy, bz)).equals(bname)) server.setBlockAndSend(bx, oy, bz, r.air);
        }
        // チェスト: 中身を落として、開いている人の画面を閉じる
        Item[] stored = server.removeChest(bx, by, bz);
        if (stored != null) for (Item it : stored) if (it != null) server.dropItem(it, bx + 0.5, by + 0.5, bz + 0.5, 500);
        server.setBlockAndSend(bx, by, bz, r.air);
        server.broadcast("level_event", m("event", "particle_destroy", "position", Server.vec(bx + 0.5, by + 0.5, bz + 0.5), "data", (long) old), null);
        if (gamemode == 0) for (String[] d : Drops.of(bname, inv.held() == null ? "" : inv.held().name, r)) {
            Item it = Item.of(r, d[0], Integer.parseInt(d[1]));
            if (it != null) server.dropItem(it, bx + 0.5, by + 0.5, bz + 0.5, 500);
        }
    }

    void onTransaction(Map<String, Object> t) {
        String type = String.valueOf(t.get("transaction_type"));
        if (type.equals("item_use")) onUseItem(Json.obj(t.get("transaction_data")));
        else if (type.equals("item_use_on_entity")) onUseEntity(Json.obj(t.get("transaction_data")));
    }

    void onUseItem(Map<String, Object> d) {
        if (!alive) return;
        String at = String.valueOf(d.get("action_type"));
        Map<String, Object> bp = Json.obj(d.get("block_position"));
        int bx = (int) Bin.toLong(bp.get("x")), by = (int) Bin.toLong(bp.get("y")), bz = (int) Bin.toLong(bp.get("z"));
        if (at.equals("break_block")) { if (gamemode == 1) breakBlock(bx, by, bz); return; }
        if (!at.equals("click_block") || !canReach(bx, by, bz)) return;
        World w = server.world;
        int clicked = w.getBlock(bx, by, bz);
        String cname = r.blockName(clicked);
        Map<String, Object> flags = d;
        if (gamemode != 3 && useBlock(bx, by, bz, clicked, cname)) return;
        long hs = Bin.toLong(d.get("hotbar_slot"));
        if (hs < 0 || hs > 8) return;
        Item held = inv.inv[(int) hs];
        if (held == null || gamemode >= 2) return;
        int hash = held.block != 0 ? held.block : (r.block(held.name) == null ? 0 : r.block(held.name));
        if (hash == 0 || hash == r.air) return;
        int face = (int) Bin.toLong(d.get("face"));
        int[] f = face >= 0 && face < 6 ? FACE[face] : FACE[1];
        boolean replace = cname.matches("short_grass|tall_grass|snow_layer|fern|large_fern|dead_bush|seagrass|water|lava|vine|air");
        int px = replace ? bx : bx + f[0], py = replace ? by : by + f[1], pz = replace ? bz : bz + f[2];
        String here = r.blockName(w.getBlock(px, py, pz));
        if (!here.matches("air|water|lava|short_grass|tall_grass|snow_layer|fern|seagrass|vine")) { resyncBlock(px, py, pz); return; }
        Map<String, Object> click = d.get("click_pos") instanceof Map ? Json.obj(d.get("click_pos")) : jp.bdsbot.nukkit.util.Compat.mapOf();
        int placed = orient(hash, face, Bin.toDouble(click.getOrDefault("y", 0.5)));
        String pname = r.blockName(placed);
        boolean door = pname.endsWith("door") && !pname.contains("trap");
        if (!pname.matches(".*(torch|flower|grass|sapling|carpet|button|rail|pressure_plate|sign|banner|tulip|poppy|dandelion|fern|mushroom|bush|vine|ladder|wire|lever|seeds).*")) {
            for (Player o : server.players.values()) {
                if (o.gamemode == 3 || !o.alive) continue;
                int top = door ? py + 2 : py + 1;
                if (Math.abs(o.x - (px + 0.5)) < 0.8 && Math.abs(o.z - (pz + 0.5)) < 0.8 && top > o.y && py < o.y + 1.8) { resyncBlock(px, py, pz); return; }
            }
        }
        if (server.plugins.callEvent(new Events.BlockPlaceEvent(this, new Events.Block(pname, px, py, pz))).isCancelled()) { resyncBlock(px, py, pz); sendSlots(jp.bdsbot.nukkit.util.Compat.listOf((int) hs)); return; }
        if (door) {
            if (!r.blockName(w.getBlock(px, py + 1, pz)).equals("air")) { resyncBlock(px, py, pz); return; }
            server.setBlockAndSend(px, py + 1, pz, r.withStates(placed, jp.bdsbot.nukkit.util.Compat.mapOf("upper_block_bit", 1L)));
        }
        server.setBlockAndSend(px, py, pz, placed);
        if (pname.matches("chest|trapped_chest|barrel")) server.chest(px, py, pz, true);
        if (gamemode != 1) {
            held.count--;
            if (held.count <= 0) inv.inv[(int) hs] = null;
            sendSlots(jp.bdsbot.nukkit.util.Compat.listOf((int) hs));
        }
    }

    /** 置くブロックの向き(丸太の軸・階段・ハーフ・かまどなど・たいまつ) */
    int orient(int hash, int face, double clickY) {
        Map<String, Object> st = r.states(hash);
        Map<String, Object> set = new LinkedHashMap<>();
        double yw = ((yaw % 360) + 360) % 360;
        String facing = yw >= 315 || yw < 45 ? "south" : yw < 135 ? "west" : yw < 225 ? "north" : "east";
        Map<String, String> opp = jp.bdsbot.nukkit.util.Compat.mapOf("south", "north", "north", "south", "east", "west", "west", "east");
        boolean upper = face == 0 || (face > 1 && clickY > 0.5);
        if (st.containsKey("pillar_axis")) set.put("pillar_axis", face <= 1 ? "y" : face <= 3 ? "z" : "x");
        if (st.containsKey("minecraft:cardinal_direction")) set.put("minecraft:cardinal_direction", opp.get(facing));
        if (st.containsKey("weirdo_direction")) set.put("weirdo_direction", (long) jp.bdsbot.nukkit.util.Compat.mapOf("east", 0, "west", 1, "south", 2, "north", 3).get(facing));
        if (st.containsKey("upside_down_bit")) set.put("upside_down_bit", upper ? 1L : 0L);
        if (st.containsKey("minecraft:vertical_half")) set.put("minecraft:vertical_half", upper ? "top" : "bottom");
        if (st.containsKey("torch_facing_direction")) set.put("torch_facing_direction", new String[] { "unknown", "top", "south", "north", "east", "west" }[Math.max(0, Math.min(5, face))]);
        return set.isEmpty() ? hash : r.withStates(hash, set);
    }

    /** 触れるブロック(ドア・作業台)。使ったら true */
    boolean useBlock(int bx, int by, int bz, int hash, String name) {
        Map<String, Object> st = r.states(hash);
        if (name.matches(".*(door|trapdoor|fence_gate)$") && !name.contains("iron") && st.containsKey("open_bit")) {
            long open = Bin.toLong(st.get("open_bit")) == 1 ? 0 : 1;
            server.setBlockAndSend(bx, by, bz, r.withStates(hash, jp.bdsbot.nukkit.util.Compat.mapOf("open_bit", open)));
            if (name.endsWith("door") && !name.contains("trap")) {
                int oy = by + (Bin.toLong(st.get("upper_block_bit")) == 1 ? -1 : 1);
                int other = server.world.getBlock(bx, oy, bz);
                if (r.blockName(other).equals(name)) server.setBlockAndSend(bx, oy, bz, r.withStates(other, jp.bdsbot.nukkit.util.Compat.mapOf("open_bit", open)));
            }
            return true;
        }
        if (name.matches("chest|trapped_chest|barrel")) {
            Item[] items = server.chest(bx, by, bz, true);
            closeChest(false);
            chest = items;
            chestPos = new int[] { bx, by, bz };
            inv.chest = items;
            windowType = "container";
            send("container_open", m("window_id", "first", "window_type", "container", "coordinates", Server.pos(bx, by, bz), "runtime_entity_id", -1L));
            sendContent("first", items);
            return true;
        }
        if (name.equals("crafting_table")) {
            closeChest(false);
            windowType = "workbench";
            windowPos = new int[] { bx, by, bz };
            send("container_open", m("window_id", "first", "window_type", "workbench", "coordinates", Server.pos(bx, by, bz), "runtime_entity_id", -1L));
            return true;
        }
        return false;
    }

    void onStackRequests(List<Object> reqs) {
        if (reqs.size() > 64) return;
        if (chestPos != null && (!canReach(chestPos[0], chestPos[1], chestPos[2]) || server.chestItems(chestPos[0], chestPos[1], chestPos[2]) != chest)) closeChest(true);
        List<Object> responses = new ArrayList<>();
        List<Item> drops = new ArrayList<>();
        boolean bad = false;
        for (Object o : reqs) {
            Map<String, Object> req = Json.obj(o);
            Map<String, Object> resp;
            if (!alive || gamemode == 3) resp = m("status", "error", "request_id", req.get("request_id")); // (死んでいる・スペクテイターは持ち物を触れない)
            else resp = inv.handle(req, gamemode == 1, "workbench".equals(windowType), drops);
            if (!"ok".equals(resp.get("status"))) bad = true;
            responses.add(resp);
        }
        send("item_stack_response", m("responses", responses));
        if (chest != null) {
            server.world.chunk(chestPos[0] >> 4, chestPos[2] >> 4).dirty = true;
            for (Player o : server.players.values()) if (o != this && o.chest == chest) o.sendContent("first", chest);
        }
        double yr = Math.toRadians(yaw);
        for (Item it : drops) server.dropItem(it, x - Math.sin(yr) * 1.5, y + 1.3, z + Math.cos(yr) * 1.5, 2000);
        if (bad) sendInventory();
        broadcastHeld();
    }

    String lastHeld = "";
    void broadcastHeld() {
        Item h = inv.held();
        String k = h == null ? "0" : h.id + ":" + h.count;
        if (k.equals(lastHeld)) return;
        lastHeld = k;
        server.broadcast("mob_equipment", m("runtime_entity_id", id, "item", Item.wire(h), "slot", (long) inv.selected, "selected_slot", (long) inv.selected, "window_id", "inventory"), this);
    }

    // ===== 戦い・傷・死ぬ =====
    void onUseEntity(Map<String, Object> d) {
        if (!"attack".equals(String.valueOf(d.get("action_type"))) || !alive || gamemode == 3 || !server.propBool("pvp", true)) return;
        Player t = server.players.get(Bin.toLong(d.get("entity_runtime_id")));
        if (t == null || t == this || !t.alive) return;
        double dx = t.x - x, dy = t.y - y, dz = t.z - z;
        if (dx * dx + dy * dy + dz * dz > 49) return;
        long now = System.currentTimeMillis();
        if (now - t.hurtAt < 450) return;
        t.hurtAt = now;
        Item h = inv.held();
        t.damage(Drops.damage(h == null ? "" : h.name), "は " + name + " に倒された");
        double len = Math.max(0.01, Math.hypot(dx, dz));
        t.send("set_entity_motion", m("runtime_entity_id", t.id, "velocity", Server.vec(dx / len * 0.4, 0.35, dz / len * 0.4), "tick", 0L));
    }
    long hurtAt = 0;

    public void damage(float amount, String why) {
        if (!alive || gamemode == 1 || gamemode == 3) return;
        health = Math.max(0, health - amount);
        sendHealth();
        server.broadcast("entity_event", m("runtime_entity_id", id, "event_id", "hurt_animation", "data", 0L), null);
        if (health <= 0) die(why);
    }

    void die(String why) {
        alive = false;
        Events.PlayerDeathEvent ev = server.plugins.callEvent(new Events.PlayerDeathEvent(this, "§c" + name + " " + why));
        if (ev.getDeathMessage() != null && !ev.getDeathMessage().isEmpty()) server.message(ev.getDeathMessage());
        server.broadcast("entity_event", m("runtime_entity_id", id, "event_id", "death_animation", "data", 0L), null);
        for (Item it : inv.returnUi(null)) server.dropItem(it, x, y, z, 1500);
        if (!server.propBool("keep-inventory", false)) {
            for (Item[] box : new Item[][] { inv.inv, inv.armor, inv.offhand }) for (int i = 0; i < box.length; i++) { if (box[i] != null) server.dropItem(box[i], x, y, z, 1500); box[i] = null; }
            sendInventory();
        }
        World w = server.world;
        send("respawn", m("position", Server.vec(w.spawnX + 0.5, w.spawnY + EYE, w.spawnZ + 0.5), "state", 1L, "runtime_entity_id", id));
    }

    void respawn() {
        World w = server.world;
        x = w.spawnX + 0.5; y = w.spawnY; z = w.spawnZ + 0.5;
        health = 20; alive = true; fallStart = null;
        send("respawn", m("position", Server.vec(x, y + EYE, z), "state", 1L, "runtime_entity_id", id));
        sendAttributes();
        teleport(x, y, z);
    }

    // ===== チャット =====
    void onChat(String msg) {
        if (msg.length() > 256) msg = msg.substring(0, 256);
        if (msg.trim().isEmpty() || !spawned) return;
        if (msg.startsWith("/")) { Commands.run(server, this, msg.substring(1)); return; }
        Events.PlayerChatEvent ev = server.plugins.callEvent(new Events.PlayerChatEvent(this, msg));
        if (ev.isCancelled()) return;
        server.log("💬 <" + name + "> " + ev.getMessage());
        server.broadcast("text", m("needs_translation", false, "category", "authored", "type", "chat", "source_name", name, "message", ev.getMessage(), "xuid", xuid, "platform_chat_id", "", "has_filtered_message", false), null);
    }

    // ===== 出ていく =====
    Map<String, Object> snapshot() {
        return m("name", name, "pos", m("x", x, "y", y, "z", z), "yaw", (double) yaw, "gamemode", (long) gamemode, "health", (double) health, "inventory", inv.toJson());
    }

    void save() throws Exception {
        if (!started || saveKey == null || rejected) return;
        World.writeAtomic(server.world.playerFile(saveKey), Json.stringify(snapshot()).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    void leave(String reason) {
        server.connecting.remove(this);
        if (closed) return;
        closed = true;
        if (reason != null) conn.disconnect(reason);
        if (!started || rejected) return;
        for (Item it : inv.returnUi(null)) server.dropItem(it, x, y, z, 500);
        try { save(); } catch (Exception e) { server.log("⚠️ " + name + " を保存できませんでした: " + e); }
        if (!spawned) return;
        server.players.remove(id);
        Events.PlayerQuitEvent ev = server.plugins.callEvent(new Events.PlayerQuitEvent(this, "§e" + name + " がゲームを抜けました"));
        server.broadcast("remove_entity", m("entity_id_self", id), null);
        server.broadcast("player_list", m("records", jp.bdsbot.nukkit.util.Compat.listOf(m("type", "remove", "legacy_type", 1L, "uuid", uuid))), null);
        if (ev.getQuitMessage() != null && !ev.getQuitMessage().isEmpty()) server.message(ev.getQuitMessage());
    }

    // ===== プラグインから見える所(PlayerApi) =====
    @Override public String getName() { return name; }
    @Override public void sendMessage(String text) { send("text", m("needs_translation", false, "category", "message_only", "type", "raw", "message", text, "xuid", "", "platform_chat_id", "", "has_filtered_message", false)); }
    @Override public boolean isOp() { return op; }
    @Override public boolean isPlayer() { return true; }
    @Override public String getUniqueId() { return uuid; }
    @Override public String getXuid() { return xuid; }
    @Override public double getX() { return x; }
    @Override public double getY() { return y; }
    @Override public double getZ() { return z; }
    @Override public float getYaw() { return yaw; }
    @Override public float getPitch() { return pitch; }
    @Override public int getGamemode() { return gamemode; }
    @Override public void setGamemode(int mode) {
        if (mode < 0 || mode > 3) return;
        gamemode = mode;
        send("set_player_game_type", m("gamemode", GM[mode]));
        sendAbilities();
        server.broadcast("update_player_game_type", m("gamemode", GM[mode], "player_unique_id", id, "tick", server.tick), this);
    }
    @Override public float getHealth() { return health; }
    @Override public void setHealth(float h) { health = Math.max(0, Math.min(20, h)); sendHealth(); if (health <= 0) die("は倒された"); }
    @Override public void teleport(double nx, double ny, double nz) {
        x = nx; y = ny; z = nz; fallStart = null; centerKey = Long.MIN_VALUE;
        Map<String, Object> mp = m("runtime_id", id, "position", Server.vec(x, y + EYE, z), "pitch", (double) pitch, "yaw", (double) yaw, "head_yaw", (double) headYaw, "mode", "teleport", "on_ground", false, "ridden_runtime_id", 0L, "teleport", m("cause", "command", "source_entity_type", 0L), "tick", server.tick);
        send("move_player", mp);
        server.broadcast("move_player", mp, this);
    }
    @Override public void kick(String reason) { leave(reason == null ? "追い出されました" : reason); }
    @Override public int giveItem(String n, int count) {
        Item it = Item.of(r, n, Math.max(1, Math.min(64 * 36, count)));
        if (it == null) return 0;
        List<Integer> changed = new ArrayList<>();
        int left = inv.add(it, changed);
        sendSlots(changed);
        return it.count - left;
    }
    @Override public String getAddress() { return conn.rak.ip(); }
    @Override public boolean isOnline() { return spawned && !closed; }
}
