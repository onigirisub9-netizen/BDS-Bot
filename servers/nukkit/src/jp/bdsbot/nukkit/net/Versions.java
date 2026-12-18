package jp.bdsbot.nukkit.net;

import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/**
 * いくつもの版の統合版から入れるようにする(自作 Nukkit-MOT)
 *   ゲームの中身は 26.60(2225)の形のまま。入ってきた人の版の定義書で読み書きし、
 *   アイテムの番号は名前を通して直す(版ごとに番号が違う)。
 */
public final class Versions {
    public static final int GAME = 2225;
    public final Map<Integer, String> names = new LinkedHashMap<>(); // プロトコル番号 -> 版
    private final Map<Integer, Version> loaded = new HashMap<>();
    final Protocol gameProto;
    final Map<Integer, String> gameItemNames;
    final Map<String, Integer> gameItemIds;

    public static final class Version {
        public final int protocol;
        public final Protocol proto;
        public final Map<String, Integer> itemIds = new HashMap<>();
        public final Map<Integer, String> itemNames = new HashMap<>();
        public final List<Object> items = new ArrayList<>();
        Version(int protocol, Protocol proto) { this.protocol = protocol; this.proto = proto; }
    }

    public Versions(Protocol gameProto, Map<Integer, String> gameItemNames, Map<String, Integer> gameItemIds) throws Exception {
        this.gameProto = gameProto;
        this.gameItemNames = gameItemNames;
        this.gameItemIds = gameItemIds;
        InputStream in = Versions.class.getResourceAsStream("/data-mot/index.json");
        if (in == null) return;
        for (Object o : Json.arr(Json.parse(new String(jp.bdsbot.nukkit.util.Compat.readAll(in), StandardCharsets.UTF_8)))) {
            Map<String, Object> e = Json.obj(o);
            names.put((int) Bin.toLong(e.get("protocol")), String.valueOf(e.get("version")));
        }
    }

    public boolean supports(int protocol) { return protocol == GAME || names.containsKey(protocol); }

    public synchronized Version get(int protocol) throws Exception {
        Version v = loaded.get(protocol);
        if (v != null) return v;
        Protocol p = protocol == GAME ? gameProto : new Protocol(Json.obj(Json.parse(gz("/data-mot/" + protocol + "/protocol.json.gz"))));
        v = new Version(protocol, p);
        for (Object o : Json.arr(Json.parse(gz("/data-mot/" + protocol + "/items.json.gz")))) {
            List<Object> r = Json.arr(o);
            String name = String.valueOf(r.get(0));
            int id = (int) Bin.toLong(r.get(1));
            v.itemIds.put(name, id);
            v.itemNames.put(id, name);
            v.items.add(r);
        }
        Object shield = v.itemIds.get("shield");
        if (shield != null) p.globals.put("ShieldItemID", (long) (Integer) shield);
        loaded.put(protocol, v);
        return v;
    }

    static String gz(String res) throws Exception {
        InputStream in = Versions.class.getResourceAsStream(res);
        if (in == null) throw new IllegalStateException("データがない: " + res);
        try (GZIPInputStream g = new GZIPInputStream(in)) { return new String(jp.bdsbot.nukkit.util.Compat.readAll(g), StandardCharsets.UTF_8); }
    }

    /** アイテムの番号を直す(toClient: ゲーム -> その版、false: その版 -> ゲーム)。直せない物は 0(何もない) */
    @SuppressWarnings("unchecked")
    public Object remap(Object v, Version ver, boolean toClient) {
        if (v instanceof Map) {
            Map<String, Object> m = new LinkedHashMap<>((Map<String, Object>) v);
            for (Map.Entry<String, Object> e : m.entrySet()) e.setValue(remap(e.getValue(), ver, toClient));
            Object id = m.get("network_id");
            if (id instanceof Number && ((Number) id).longValue() != 0 && (m.containsKey("count") || m.containsKey("block_runtime_id") || m.containsKey("metadata"))) {
                int n = ((Number) id).intValue();
                Integer to = toClient ? ver.itemIds.get(gameItemNames.get(n)) : gameItemIds.get(ver.itemNames.get(n));
                m.put("network_id", to == null ? 0L : (long) (int) to);
            }
            return m;
        }
        if (v instanceof List) {
            List<Object> l = new ArrayList<>();
            for (Object o : (List<Object>) v) l.add(remap(o, ver, toClient));
            return l;
        }
        return v;
    }

    /** 古い版のコマンドの一覧は、権限を文字でなく数で書く */
    public static Map<String, Object> oldCommandPermissions(Map<String, Object> params, Protocol p) {
        try {
            p.writePacket("available_commands", params);
            return params;
        } catch (Exception e) {
            Map<String, Long> num = jp.bdsbot.nukkit.util.Compat.mapOf("any", 0L, "gamedirectors", 1L, "admin", 2L, "host", 3L, "owner", 4L, "internal", 5L);
            Map<String, Object> copy = new LinkedHashMap<>(params);
            List<Object> data = new ArrayList<>();
            for (Object o : Json.arr(params.get("command_data"))) {
                Map<String, Object> c = new LinkedHashMap<>(Json.obj(o));
                Object perm = c.get("permission_level");
                if (perm instanceof String) c.put("permission_level", num.getOrDefault(perm, 0L));
                data.add(c);
            }
            copy.put("command_data", data);
            return copy;
        }
    }

    /** その版の item_registry */
    public Map<String, Object> itemRegistry(Version ver) {
        List<Object> states = new ArrayList<>();
        for (Object o : ver.items) {
            List<Object> r = Json.arr(o);
            Map<String, Object> s = new LinkedHashMap<>();
            s.put("name", "minecraft:" + r.get(0));
            s.put("runtime_id", r.get(1));
            s.put("component_based", r.get(2));
            s.put("version", r.get(3));
            Object nbt = r.get(4);
            if (nbt == null) { Map<String, Object> c = new LinkedHashMap<>(); c.put("type", "compound"); c.put("name", ""); c.put("value", new LinkedHashMap<>()); nbt = c; }
            s.put("nbt", nbt);
            states.add(s);
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("itemstates", states);
        return p;
    }
}
