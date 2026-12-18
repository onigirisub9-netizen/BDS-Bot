package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.util.Json;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/** ブロック・アイテムの表(共通のデータ data/*.json.gz を読む) */
public final class Registry {
    public final int air;
    public final Map<String, Integer> defaults = new HashMap<>();
    public final Map<Integer, String> blockNames = new HashMap<>();
    public final Map<Integer, Map<String, Object>> blockStates = new HashMap<>();
    private final Map<String, Integer> byKey = new HashMap<>();
    public final Map<String, Integer> itemIds = new HashMap<>();
    public final Map<Integer, String> itemNames = new HashMap<>();
    public final Map<String, Integer> stack = new HashMap<>();
    public final Map<Integer, Map<String, Object>> creative = new HashMap<>();

    public Registry() throws Exception {
        Map<String, Object> b = Json.obj(Json.parse(load("block_states")));
        air = (int) jp.bdsbot.nukkit.util.Bin.toLong(b.get("air"));
        for (Map.Entry<String, Object> e : Json.obj(b.get("defaults")).entrySet()) defaults.put(e.getKey(), (int) jp.bdsbot.nukkit.util.Bin.toLong(e.getValue()));
        for (Object row : Json.arr(b.get("states"))) {
            List<Object> r = Json.arr(row);
            int hash = (int) jp.bdsbot.nukkit.util.Bin.toLong(r.get(0));
            String name = (String) r.get(1);
            Map<String, Object> states = Json.obj(r.get(2));
            blockNames.put(hash, name);
            blockStates.put(hash, states);
            byKey.put(key(name, states), hash);
        }
        Map<String, Object> it = Json.obj(Json.parse(load("items")));
        for (Object row : Json.arr(it.get("items"))) {
            List<Object> r = Json.arr(row);
            int id = (int) jp.bdsbot.nukkit.util.Bin.toLong(r.get(1));
            itemIds.put((String) r.get(0), id);
            itemNames.put(id, (String) r.get(0));
        }
        for (Map.Entry<String, Object> e : Json.obj(it.get("stack")).entrySet()) stack.put(e.getKey(), (int) jp.bdsbot.nukkit.util.Bin.toLong(e.getValue()));
        Map<String, Object> cc = Json.obj(Json.parse(load("creative_content")));
        for (Object o : Json.arr(cc.get("items"))) { Map<String, Object> e = Json.obj(o); creative.put((int) jp.bdsbot.nukkit.util.Bin.toLong(e.get("entry_id")), Json.obj(e.get("item"))); }
    }

    static String key(String name, Map<String, Object> states) {
        StringBuilder b = new StringBuilder(name);
        states.keySet().stream().sorted().forEach(k -> b.append('|').append(k).append('=').append(norm(states.get(k))));
        return b.toString();
    }
    static String norm(Object v) { return v instanceof Number ? String.valueOf(((Number) v).longValue()) : String.valueOf(v); }

    /** 共通のデータを読む(jar の中の data/、なければ mcserver/data/1.26.60/) */
    public static String load(String name) throws Exception {
        InputStream in = Registry.class.getResourceAsStream("/data/" + name + ".json.gz");
        if (in == null) {
            java.nio.file.Path p = java.nio.file.Paths.get(System.getProperty("bdsdata", "../../mcserver/data/1.26.60"), name + ".json.gz");
            in = java.nio.file.Files.newInputStream(p);
        }
        try (GZIPInputStream g = new GZIPInputStream(in)) { return new String(jp.bdsbot.nukkit.util.Compat.readAll(g), StandardCharsets.UTF_8); }
    }

    public Integer block(String name) { return defaults.get(name.replaceFirst("^minecraft:", "")); }

    public int block(String name, Map<String, Object> states) {
        Integer base = block(name);
        if (base == null) return air;
        if (states == null || states.isEmpty()) return base;
        Map<String, Object> merged = new HashMap<>(blockStates.get(base));
        merged.putAll(states);
        Integer h = byKey.get(key(blockNames.get(base), merged));
        return h == null ? base : h;
    }

    public int withStates(int hash, Map<String, Object> states) {
        String n = blockNames.get(hash);
        if (n == null) return hash;
        Map<String, Object> merged = new HashMap<>(blockStates.get(hash));
        merged.putAll(states);
        Integer h = byKey.get(key(n, merged));
        return h == null ? hash : h;
    }

    public String blockName(int hash) { String n = blockNames.get(hash); return n == null ? "unknown" : n; }
    public Map<String, Object> states(int hash) { Map<String, Object> s = blockStates.get(hash); return s == null ? jp.bdsbot.nukkit.util.Compat.mapOf() : s; }
    public int maxStack(String item) { Integer s = stack.get(item); return s == null ? 64 : s; }
}
