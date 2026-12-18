package jp.bdsbot.nukkit.game;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/** アイテム(統合版の形) */
public final class Item {
    static final AtomicInteger NEXT = new AtomicInteger(1);
    public String name;
    public int id, count, meta, block, stackId;

    public Item(String name, int id, int count, int meta, int block) { this.name = name; this.id = id; this.count = count; this.meta = meta; this.block = block; this.stackId = NEXT.getAndIncrement(); }

    public static Item of(Registry r, String name, int count) {
        name = name.replaceFirst("^minecraft:", "");
        Integer id = r.itemIds.get(name);
        if (id == null) return null;
        Integer block = r.block(name);
        return new Item(name, id, count, 0, block == null ? 0 : block);
    }

    public Item copy(int count) { return new Item(name, id, count, meta, block); }
    public boolean same(Item o) { return o != null && o.id == id && o.meta == meta && o.block == block; }

    /** 通信の形(ItemV4) */
    public static Map<String, Object> wire(Item it) {
        Map<String, Object> m = new LinkedHashMap<>();
        if (it == null || it.count <= 0) {
            m.put("network_id", 0L); m.put("count", 0L); m.put("metadata", 0L); m.put("has_stack_id", false); m.put("block_runtime_id", 0L);
            return m;
        }
        m.put("network_id", (long) it.id);
        m.put("count", (long) it.count);
        m.put("metadata", (long) it.meta);
        m.put("has_stack_id", true);
        m.put("stack_id", (long) it.stackId);
        m.put("block_runtime_id", (long) it.block);
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("has_nbt", "false");
        extra.put("can_place_on", new java.util.ArrayList<>());
        extra.put("can_destroy", new java.util.ArrayList<>());
        extra.put("blocking_tick", 0L);
        m.put("extra", extra);
        return m;
    }

    /** 通信の形 -> アイテム(クリエイティブの一覧・レシピの結果) */
    public static Item from(Registry r, Map<String, Object> w, int count) {
        int id = (int) jp.bdsbot.nukkit.util.Bin.toLong(w.get("network_id"));
        if (id == 0) return null;
        String name = r.itemNames.getOrDefault(id, "#" + id);
        return new Item(name, id, count, (int) jp.bdsbot.nukkit.util.Bin.toLong(w.get("metadata")), (int) jp.bdsbot.nukkit.util.Bin.toLong(w.get("block_runtime_id")));
    }
}
