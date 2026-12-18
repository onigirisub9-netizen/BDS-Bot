package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.net.Connection;
import jp.bdsbot.nukkit.plugin.PluginManager;
import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.raknet.RakServer;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicLong;

/** サーバー本体: 設定・ワールド・プレイヤー・時間・保存・プラグイン */
public final class Server implements ServerApi {
    public static final String NAME = "BDS Bot Nukkit";
    public static final String VERSION = "1.26.60〜1.26.66(プロトコル 2225)";
    public final Path root;
    public final Properties props = new Properties();
    public Protocol proto;
    public Registry registry;
    public World world;
    public PluginManager plugins;
    public final Map<Long, Player> players = new ConcurrentHashMap<>();
    public final Set<Player> connecting = ConcurrentHashMap.newKeySet();
    public final Map<Long, DroppedItem> items = new ConcurrentHashMap<>();
    final AtomicLong nextId = new AtomicLong(2);
    public long tick = 0;
    public final Set<String> ops = new HashSet<>();
    public final Map<Long, Map<String, Object>> recipes = new HashMap<>();
    /** 大きな表のパケット(一度だけ作る) */
    public final Map<String, byte[]> cached = new HashMap<>();
    public final List<byte[]> cachedEntityProps = new ArrayList<>();
    public Map<String, Object> startGameTemplate;
    RakServer rak;
    final ConcurrentLinkedQueue<Runnable> tasks = new ConcurrentLinkedQueue<>();
    final Map<Integer, Object[]> scheduled = new ConcurrentHashMap<>(); // id -> { 次に動く tick, 間隔(0 なら1回), Runnable }
    int nextTask = 1;
    volatile boolean running = true;
    public String motdName;
    /** いくつもの版に対応する(自作 Nukkit-MOT)。null なら 26.60 だけ */
    public jp.bdsbot.nukkit.net.Versions versions;
    final Map<Integer, Map<String, byte[]>> cachedByVersion = new ConcurrentHashMap<>();
    public static boolean MOT = false;

    public static final class DroppedItem { public long id; public Item item; public double x, y, z; public long pickupAt, born; }

    public Server(Path root) { this.root = root; }

    public long entityId() { return nextId.getAndIncrement(); }
    public String prop(String k, String d) { return props.getProperty(k, d); }
    public int propInt(String k, int d) { try { return Integer.parseInt(props.getProperty(k, String.valueOf(d)).trim()); } catch (Exception e) { return d; } }
    public boolean propBool(String k, boolean d) { return Boolean.parseBoolean(props.getProperty(k, String.valueOf(d)).trim()); }

    public void start() throws Exception {
        long t0 = System.currentTimeMillis();
        Files.createDirectories(root);
        Path pf = root.resolve("server.properties");
        if (!Files.exists(pf)) Files.write(pf, (DEFAULT_PROPERTIES).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        try (var in = Files.newBufferedReader(pf, StandardCharsets.UTF_8)) { props.load(in); }
        Path opf = root.resolve("ops.txt");
        if (Files.exists(opf)) for (String l : Files.readAllLines(opf)) if (!l.trim().isEmpty()) ops.add(l.trim().toLowerCase());
        motdName = prop("motd", "BDS Bot Nukkit");
        log("🧱 表を読み込み中...");
        proto = new Protocol(Json.obj(Json.parse(Registry.load("protocol"))));
        registry = new Registry();
        Integer shield = registry.itemIds.get("shield");
        if (shield != null) proto.globals.put("ShieldItemID", (long) shield);
        // 大きな表は一度だけ作っておく
        for (String n : new String[] { "item_registry", "biome_definition_list", "available_entity_identifiers", "creative_content", "crafting_data", "voxel_shapes", "camera_presets", "camera_aim_assist_presets", "trim_data" })
            cached.put(n, proto.writePacket(n, Json.obj(Json.parse(Registry.load(n)))));
        for (Object o : Json.arr(Json.parse(Registry.load("sync_entity_property")))) cachedEntityProps.add(proto.writePacket("sync_entity_property", Json.obj(o)));
        startGameTemplate = Json.obj(Json.parse(Registry.load("start_game")));
        Map<String, Object> crafting = Json.obj(Json.parse(Registry.load("crafting_data")));
        for (Object list : crafting.values()) if (list instanceof List) for (Object rec : Json.arr(list)) { Map<String, Object> m = Json.obj(rec); if (m.get("network_id") != null) recipes.put(Bin.toLong(m.get("network_id")), m); }
        String seed = prop("level-seed", "").trim();
        world = new World(registry, root.resolve("worlds").resolve(prop("level-name", "world").replaceAll("[^A-Za-z0-9_.-]", "_")), seed.isEmpty() ? null : seedOf(seed), prop("level-type", "normal").toLowerCase().contains("flat") ? "flat" : "normal");
        log("🌍 ワールド「" + prop("level-name", "world") + "」(シード " + world.seed + ")、出現地点 " + world.spawnX + ", " + world.spawnY + ", " + world.spawnZ);
        for (int dx = -3; dx <= 3; dx++) for (int dz = -3; dz <= 3; dz++) world.chunk((world.spawnX >> 4) + dx, (world.spawnZ >> 4) + dz);
        plugins = new PluginManager(this, root.resolve("plugins").toFile());
        plugins.loadAll();
        if (MOT || propBool("multi-version", false)) {
            versions = new jp.bdsbot.nukkit.net.Versions(proto, registry.itemNames, registry.itemIds);
            if (versions.names.isEmpty()) { log("⚠️ いくつもの版のデータがないので、26.60 だけにします"); versions = null; }
            else log("🔀 いくつもの版に対応: " + String.join(", ", versions.names.values()));
        }
        int port = propInt("server-port", 19132);
        rak = new RakServer(port, this::motd, s -> {
            Player p = new Player(this);
            Connection c = new Connection(s, proto, p, versions);
            p.attach(c);
            connecting.add(p);
        });
        Thread t = new Thread(this::loop, "サーバーの時間");
        t.start();
        log("✅ サーバーを起動しました(" + String.format("%.1f", (System.currentTimeMillis() - t0) / 1000.0) + " 秒)。統合版の「サーバー」タブから、この端末の IP アドレスとポート " + port);
    }

    static int seedOf(String s) { try { return Integer.parseInt(s); } catch (NumberFormatException e) { return s.hashCode(); } }

    String motd() {
        int port = propInt("server-port", 19132);
        return "MCPE;" + motdName.replace(";", "") + ";" + Connection.PROTOCOL + ";1.26.60;" + players.size() + ";" + propInt("max-players", 20) + ";" + rak_guid() + ";" + prop("level-name", "world") + ";" + cap(prop("gamemode", "survival")) + ";1;" + port + ";" + port + ";0;";
    }
    long rak_guid() { return rak == null ? 0 : rak.guid; }
    static String cap(String s) { return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1); }

    public void log(String s) { System.out.println(s); }

    // ===== 時間 =====
    private void loop() {
        long next = System.currentTimeMillis();
        long lastSave = System.currentTimeMillis();
        while (running) {
            try {
                Runnable r;
                while ((r = tasks.poll()) != null) r.run();
                tick++;
                if (propBool("do-daylight-cycle", true)) world.time++;
                if (tick % 100 == 0) { Map<String, Object> st = new LinkedHashMap<>(); st.put("time", world.time & 0x7fffffffL); broadcast("set_time", st, null); }
                for (Player p : new ArrayList<>(connecting)) p.tick();
                for (Player p : players.values()) p.tick();
                if (tick % 4 == 0) tickItems();
                for (Map.Entry<Integer, Object[]> e : new ArrayList<>(scheduled.entrySet())) {
                    Object[] s = e.getValue();
                    if ((Long) s[0] > tick) continue;
                    try { ((Runnable) s[2]).run(); } catch (Throwable ex) { log("⚠️ 予定した作業のエラー: " + ex); }
                    if ((Integer) s[1] > 0) s[0] = tick + (Integer) s[1]; else scheduled.remove(e.getKey());
                }
                for (Player p : players.values()) p.conn.flush();
                for (Player p : connecting) if (p.conn != null) p.conn.flush();
                if (System.currentTimeMillis() - lastSave > 60000) { save(); lastSave = System.currentTimeMillis(); }
            } catch (Throwable e) { log("⚠️ tick のエラー: " + e); e.printStackTrace(); }
            next += 50;
            long sleep = next - System.currentTimeMillis();
            if (sleep > 0) { try { Thread.sleep(sleep); } catch (InterruptedException e) { return; } } else if (sleep < -2000) next = System.currentTimeMillis();
        }
    }

    /** ほかのスレッドから、サーバーの時間の中で動かす */
    public void run(Runnable r) { tasks.add(r); }

    public void broadcast(String name, Map<String, Object> params, Player except) {
        // (26.60 の人には一度だけ作ったものを。ほかの版の人には、その版の形で作って送る)
        byte[] b = null;
        for (Player p : players.values()) {
            if (p == except) continue;
            if (p.conn.protocol() == Connection.PROTOCOL) { if (b == null) b = proto.writePacket(name, params); p.conn.sendRaw(b); }
            else p.conn.send(name, params);
        }
    }

    public void message(String text) {
        log("💬 " + text.replaceAll("§.", ""));
        for (Player p : players.values()) p.sendMessage(text);
    }

    public boolean isOpName(String name) { return ops.contains(name.toLowerCase()); }

    public void setBlockAndSend(int x, int y, int z, int hash) {
        // チェストを別のブロックに変えたら、中身の記録も消す(壊したときは、呼ぶ側が先に中身を落としている)
        if (!registry.blockName(hash).matches("chest|trapped_chest|barrel")) removeChest(x, y, z);
        world.setBlock(x, y, z, hash);
        Map<String, Object> u = new LinkedHashMap<>();
        u.put("position", pos(x, y, z));
        u.put("block_runtime_id", (long) hash);
        u.put("flags", jp.bdsbot.nukkit.util.Compat.mapOf("neighbors", true, "network", true));
        u.put("layer", 0L);
        broadcast("update_block", u, null);
    }

    public static Map<String, Object> pos(int x, int y, int z) { Map<String, Object> m = new LinkedHashMap<>(); m.put("x", (long) x); m.put("y", (long) y); m.put("z", (long) z); return m; }
    public static Map<String, Object> vec(double x, double y, double z) { Map<String, Object> m = new LinkedHashMap<>(); m.put("x", x); m.put("y", y); m.put("z", z); return m; }

    // ===== 落ちているアイテム =====
    public void dropItem(Item item, double x, double y, double z, long delayMs) {
        DroppedItem d = new DroppedItem();
        d.id = entityId();
        d.item = item;
        int bx = (int) Math.floor(x), bz = (int) Math.floor(z);
        int by = Math.max(-64, Math.min(320, (int) Math.floor(y)));
        while (by > -64 && registry.blockName(world.getBlock(bx, by - 1, bz)).matches("air|water|short_grass|tall_grass|snow_layer|dandelion|poppy|torch")) by--;
        d.x = x; d.y = by + 0.1; d.z = z;
        d.pickupAt = System.currentTimeMillis() + delayMs;
        d.born = System.currentTimeMillis();
        items.put(d.id, d);
        broadcast("add_item_entity", itemPacket(d), null);
    }

    public Map<String, Object> itemPacket(DroppedItem d) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("entity_id_self", d.id); m.put("runtime_entity_id", d.id); m.put("item", Item.wire(d.item));
        m.put("position", vec(d.x, d.y, d.z)); m.put("velocity", vec(0, 0, 0)); m.put("metadata", new ArrayList<>()); m.put("is_from_fishing", false);
        return m;
    }

    void tickItems() {
        long now = System.currentTimeMillis();
        for (DroppedItem d : new ArrayList<>(items.values())) {
            if (now - d.born > 300000) { removeItem(d.id); continue; }
            if (now < d.pickupAt) continue;
            for (Player p : players.values()) {
                if (!p.alive || p.gamemode == 3) continue;
                double dx = p.x - d.x, dy = p.y - d.y, dz = p.z - d.z;
                if (dx * dx + dz * dz > 2.25 || dy < -1.5 || dy > 2.5) continue;
                List<Integer> changed = new ArrayList<>();
                int before = d.item.count;
                int left = p.inv.add(d.item, changed);
                if (left == before) continue;
                Map<String, Object> t = new LinkedHashMap<>();
                t.put("runtime_entity_id", d.id); t.put("target", p.id);
                broadcast("take_item_entity", t, null);
                p.sendSlots(changed);
                removeItem(d.id);
                if (left > 0) dropItem(d.item.copy(left), d.x, d.y, d.z, 1000);
                break;
            }
        }
    }

    void removeItem(long id) {
        if (items.remove(id) == null) return;
        Map<String, Object> m = new LinkedHashMap<>(); m.put("entity_id_self", id);
        broadcast("remove_entity", m, null);
    }

    public boolean save() {
        boolean ok = true;
        Set<Long> keep = new HashSet<>();
        for (Player p : players.values()) { keep.addAll(p.loaded); try { p.save(); } catch (Exception e) { ok = false; log("⚠️ " + p.name + " を保存できませんでした: " + e); } }
        try { world.save(keep); } catch (Exception e) { ok = false; log("⚠️ ワールドを保存できませんでした: " + e); }
        return ok;
    }

    public void stop() {
        if (!running) return;
        running = false;
        plugins.disableAll();
        for (Player p : new ArrayList<>(players.values())) p.leave("サーバーを止めました");
        boolean ok = save();
        rak.close();
        log(ok ? "⏹️ サーバーを止めました(保存済み)" : "⏹️ サーバーを止めました(⚠️ 保存できなかった所があります)");
    }

    // ===== チェスト(中身はチャンクの blockEntities に。保存はチャンクと一緒) =====
    static String bkey(int x, int y, int z) { return x + "," + y + "," + z; }

    /** チェストの中身(make: なければ作る) */
    public Item[] chest(int x, int y, int z, boolean make) {
        Chunk c = world.chunk(x >> 4, z >> 4);
        Object v = c.blockEntities.get(bkey(x, y, z));
        if (v instanceof Item[]) {
            Item[] items = (Item[]) v;
            for (int i = 0; i < items.length; i++) if (items[i] != null && items[i].id < 0) { Item it = Item.of(registry, items[i].name, items[i].count); if (it != null) { it.meta = items[i].meta; if (items[i].block != 0) it.block = items[i].block; } items[i] = it; }
            return items;
        }
        if (!make) return null;
        Item[] items = new Item[27];
        c.blockEntities.put(bkey(x, y, z), items);
        c.dirty = true;
        return items;
    }
    public Item[] chestItems(int x, int y, int z) { return chest(x, y, z, false); }

    /** チェストを消す: 開いている人の画面を閉じて、中身を返す */
    public Item[] removeChest(int x, int y, int z) {
        Chunk c = world.chunk(x >> 4, z >> 4);
        Object v = c.blockEntities.remove(bkey(x, y, z));
        if (!(v instanceof Item[])) return null;
        c.dirty = true;
        for (Player p : players.values()) if (p.chest == v) p.closeChest(true);
        return (Item[]) v;
    }

    /** その版用の大きな表(26.60 の表から作って、一度だけ覚える) */
    public Map<String, byte[]> cachedFor(Connection c) {
        if (c.version == null || c.version.protocol == jp.bdsbot.nukkit.net.Versions.GAME) return cached;
        return cachedByVersion.computeIfAbsent(c.version.protocol, k -> {
            Map<String, byte[]> m = new HashMap<>();
            var v = c.version;
            try {
                m.put("item_registry", v.proto.writePacket("item_registry", versions.itemRegistry(v)));
                for (String n : new String[] { "biome_definition_list", "available_entity_identifiers", "voxel_shapes", "camera_presets", "camera_aim_assist_presets", "trim_data" }) {
                    if (!v.proto.has(n)) continue;
                    try { m.put(n, v.proto.writePacket(n, Json.obj(Json.parse(Registry.load(n))))); } catch (Exception e) { log("⚠️ " + v.protocol + " の " + n + " を作れない: " + e.getMessage()); }
                }
                // クリエイティブの一覧・レシピ: アイテムの番号を直して、その版にない物は外す
                Map<String, Object> cc = Json.obj(versions.remap(Json.parse(Registry.load("creative_content")), v, true));
                List<Object> keep = new ArrayList<>();
                for (Object o : Json.arr(cc.get("items"))) if (Bin.toLong(Json.obj(Json.obj(o).get("item")).get("network_id")) != 0) keep.add(o);
                cc.put("items", keep);
                m.put("creative_content", v.proto.writePacket("creative_content", cc));
                Map<String, Object> cd = Json.obj(versions.remap(Json.parse(Registry.load("crafting_data")), v, true));
                for (Map.Entry<String, Object> e : cd.entrySet()) {
                    if (!(e.getValue() instanceof List)) continue;
                    List<Object> ok = new ArrayList<>();
                    for (Object rec : Json.arr(e.getValue())) {
                        Object out = Json.obj(rec).get("output");
                        boolean good = true;
                        if (out instanceof List) for (Object it : Json.arr(out)) if (it instanceof Map && Bin.toLong(Json.obj(it).get("network_id")) == 0) good = false;
                        if (good) ok.add(rec);
                    }
                    e.setValue(ok);
                }
                try { m.put("crafting_data", v.proto.writePacket("crafting_data", cd)); } catch (Exception e) { log("⚠️ " + v.protocol + " のレシピを作れない(レシピなしにする): " + e.getMessage()); }
                List<byte[]> props = new ArrayList<>();
                if (v.proto.has("sync_entity_property")) for (Object o : Json.arr(Json.parse(Registry.load("sync_entity_property")))) { try { props.add(v.proto.writePacket("sync_entity_property", Json.obj(o))); } catch (Exception ignored) {} }
                for (int i = 0; i < props.size(); i++) m.put("sync_entity_property#" + i, props.get(i));
            } catch (Exception e) { log("⚠️ 版 " + v.protocol + " の表を作れない: " + e); }
            return m;
        });
    }

    public void saveOps() {
        try { Files.write(root.resolve("ops.txt"), (String.join("\n", ops) + "\n").getBytes(java.nio.charset.StandardCharsets.UTF_8)); } catch (Exception e) { log("⚠️ ops.txt を書けない: " + e); }
    }

    // ===== プラグインから見える所(ServerApi) =====
    @Override public String getName() { return NAME; }
    @Override public String getVersion() { return VERSION; }
    @Override public Collection<? extends PlayerApi> getOnlinePlayers() { return new ArrayList<>(players.values()); }
    @Override public PlayerApi getPlayer(String name) { return findPlayer(name); }
    public Player findPlayer(String name) {
        if (name == null || name.isEmpty()) return null;
        Player prefix = null; int n = 0;
        for (Player p : players.values()) { if (p.name.equalsIgnoreCase(name)) return p; if (p.name.toLowerCase().startsWith(name.toLowerCase())) { prefix = p; n++; } }
        return n == 1 ? prefix : null;
    }
    @Override public void broadcastMessage(String message) { message(message); }
    @Override public PluginManager getPluginManager() { return plugins; }
    @Override public Scheduler getScheduler() {
        return new Scheduler() {
            public int scheduleDelayedTask(Object plugin, Runnable task, int delay) { int id = nextTask++; scheduled.put(id, new Object[] { tick + Math.max(1, delay), 0, task }); return id; }
            public int scheduleRepeatingTask(Object plugin, Runnable task, int period) { int id = nextTask++; scheduled.put(id, new Object[] { tick + Math.max(1, period), Math.max(1, period), task }); return id; }
            public void cancelTask(int id) { scheduled.remove(id); }
        };
    }
    @Override public String getBlock(int x, int y, int z) { return registry.blockName(world.getBlock(x, y, z)); }
    @Override public boolean setBlock(int x, int y, int z, String name) { Integer h = registry.block(name); if (h == null) return false; setBlockAndSend(x, y, z, h); return true; }
    @Override public long getTime() { return world.time % 24000; }
    @Override public void setTime(long t) { world.time = (world.time / 24000) * 24000 + t; Map<String, Object> st = new LinkedHashMap<>(); st.put("time", world.time & 0x7fffffffL); broadcast("set_time", st, null); }
    @Override public void dispatchCommand(String line) { Commands.run(this, Commands.console(this), line); }

    static final String DEFAULT_PROPERTIES = String.join("\n",
        "# 自作 Nukkit の設定",
        "motd=BDS Bot Nukkit",
        "server-port=19132",
        "level-name=world",
        "level-seed=",
        "level-type=normal",
        "gamemode=survival",
        "difficulty=normal",
        "max-players=20",
        "view-distance=8",
        "white-list=false",
        "pvp=true",
        "keep-inventory=false",
        "do-daylight-cycle=true",
        "") ;
}
