package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 持ち物。サーバーが正しい持ち物を持ち、プレイヤーの操作(item_stack_request)を確かめてから当てはめる。
 *   inv: 36 枠(0〜8 ホットバー)、armor: 4、offhand: 1、ui: カーソル 0・材料 28〜40・できた物 50
 * 1つの要求の中でおかしな操作があれば、全部やめて元に戻す。
 */
public final class Inventory {
    final Registry r;
    public final Item[] inv = new Item[36], armor = new Item[4], offhand = new Item[1];
    public Map<Integer, Item> ui = new HashMap<>();
    /** 開いているチェストの中身(ワールドの配列をそのまま使う) */
    public Item[] chest;
    public int selected = 0;
    final Map<Long, Map<String, Object>> recipes;

    public Inventory(Registry r, Map<Long, Map<String, Object>> recipes) { this.r = r; this.recipes = recipes; }

    public Item held() { return inv[selected]; }

    /** 置き場所: [配列か ui, 番号]。使えない枠は null */
    Object[] where(Map<String, Object> slotType, long slotL) {
        if (slotL < 0 || slotL > 255) return null;
        int slot = (int) slotL;
        String id = String.valueOf(slotType.get("container_id"));
        switch (id) {
            case "hotbar_and_inventory": case "hotbar": case "inventory": return slot < 36 ? new Object[] { inv, slot } : null;
            case "armor": return slot < 4 ? new Object[] { armor, slot } : null;
            case "offhand": return new Object[] { offhand, 0 };
            case "container": case "barrel": case "shulker": return chest != null && slot < chest.length ? new Object[] { chest, slot } : null;
            case "cursor": return slot == 0 ? new Object[] { ui, 0 } : null;
            case "crafting_input": return slot >= 28 && slot <= 40 ? new Object[] { ui, slot } : null;
            case "creative_output": case "crafting_output": return slot == 50 ? new Object[] { ui, 50 } : null;
            default: return null;
        }
    }

    @SuppressWarnings("unchecked")
    Item get(Object[] w) { return w[0] instanceof Map ? ((Map<Integer, Item>) w[0]).get((Integer) w[1]) : ((Item[]) w[0])[(Integer) w[1]]; }
    @SuppressWarnings("unchecked")
    void put(Object[] w, Item it) {
        if (it != null && it.count <= 0) it = null;
        if (w[0] instanceof Map) { if (it == null) ((Map<Integer, Item>) w[0]).remove((Integer) w[1]); else ((Map<Integer, Item>) w[0]).put((Integer) w[1], it); }
        else ((Item[]) w[0])[(Integer) w[1]] = it;
    }

    /** 拾った・もらった物を入れる。入りきらなかった数を返す */
    public int add(Item item, List<Integer> changed) {
        int left = item.count, max = r.maxStack(item.name);
        for (int i = 0; i < 36 && left > 0; i++) {
            Item c = inv[i];
            if (c != null && c.same(item) && c.count < max) { int n = Math.min(max - c.count, left); c.count += n; left -= n; if (changed != null) changed.add(i); }
        }
        for (int i = 0; i < 36 && left > 0; i++) {
            if (inv[i] == null) { int n = Math.min(max, left); inv[i] = item.copy(n); left -= n; if (changed != null) changed.add(i); }
        }
        return left;
    }

    static final class Fail extends RuntimeException { Fail(String m) { super(m, null, false, false); } }

    /** 1つ分の要求を当てはめる。返事(item_stack_response の1つ分)を返す。drops に捨てた物 */
    public Map<String, Object> handle(Map<String, Object> req, boolean creative, boolean workbench, List<Item> drops) {
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("request_id", req.get("request_id"));
        Item[] bInv = snap(inv), bArmor = snap(armor), bOff = snap(offhand), bChest = chest == null ? null : snap(chest);
        Map<Integer, Item> bUi = new HashMap<>();
        for (Map.Entry<Integer, Item> e : ui.entrySet()) bUi.put(e.getKey(), e.getValue().copy(e.getValue().count));
        for (Map.Entry<Integer, Item> e : bUi.entrySet()) e.getValue().stackId = ui.get(e.getKey()).stackId;
        Map<String, Object[]> touched = new LinkedHashMap<>();
        List<Item> myDrops = new ArrayList<>();
        List<Map<String, Object>> crafts = new ArrayList<>();
        List<Item> consumed = new ArrayList<>();
        try {
            List<Object> actions = Json.arr(req.get("actions"));
            if (actions.size() > 100) throw new Fail("多すぎる");
            for (Object ao : actions) {
                Map<String, Object> a = Json.obj(ao);
                String type = String.valueOf(a.get("type_id"));
                long count = a.containsKey("count") ? Bin.toLong(a.get("count")) : 0;
                if (a.containsKey("count") && count <= 0) throw new Fail("数がおかしい");
                switch (type) {
                    case "take": case "place": {
                        Map<String, Object> s = Json.obj(a.get("source")), d = Json.obj(a.get("destination"));
                        Object[] ws = where(Json.obj(s.get("slot_type")), Bin.toLong(s.get("slot"))), wd = where(Json.obj(d.get("slot_type")), Bin.toLong(d.get("slot")));
                        if (ws == null || wd == null) throw new Fail("使えない枠");
                        Item src = get(ws), dst = get(wd);
                        if (src == null || count > src.count) throw new Fail("移せない");
                        checkStack(s, src); checkStack(d, dst);
                        if (isOutput(d)) throw new Fail("できた物の枠には置けない");
                        if (dst != null && !src.same(dst)) throw new Fail("違う物");
                        if (wd[0] == armor && !armorFits((Integer) wd[1], src)) throw new Fail("防具の枠");
                        if ((dst == null ? 0 : dst.count) + count > r.maxStack(src.name)) throw new Fail("入りきらない");
                        if (dst != null) dst.count += (int) count;
                        else { Item n = src.copy((int) count); if (count == src.count) n.stackId = src.stackId; put(wd, n); }
                        src.count -= (int) count;
                        if (src.count <= 0) put(ws, null);
                        touch(touched, s, ws); touch(touched, d, wd);
                        break;
                    }
                    case "swap": {
                        Map<String, Object> s = Json.obj(a.get("source")), d = Json.obj(a.get("destination"));
                        Object[] ws = where(Json.obj(s.get("slot_type")), Bin.toLong(s.get("slot"))), wd = where(Json.obj(d.get("slot_type")), Bin.toLong(d.get("slot")));
                        if (ws == null || wd == null || isOutput(s) || isOutput(d)) throw new Fail("入れかえられない");
                        Item src = get(ws), dst = get(wd);
                        checkStack(s, src); checkStack(d, dst);
                        if ((wd[0] == armor && !armorFits((Integer) wd[1], src)) || (ws[0] == armor && !armorFits((Integer) ws[1], dst))) throw new Fail("防具の枠");
                        put(ws, dst); put(wd, src);
                        touch(touched, s, ws); touch(touched, d, wd);
                        break;
                    }
                    case "drop": case "destroy": case "consume": {
                        Map<String, Object> s = Json.obj(a.get("source"));
                        Object[] ws = where(Json.obj(s.get("slot_type")), Bin.toLong(s.get("slot")));
                        if (ws == null) throw new Fail("使えない枠");
                        Item src = get(ws);
                        if (src == null || count > src.count) throw new Fail("減らせない");
                        checkStack(s, src);
                        if (type.equals("destroy") && !creative) throw new Fail("クリエイティブだけ");
                        if (type.equals("consume")) {
                            if (!"crafting_input".equals(String.valueOf(Json.obj(s.get("slot_type")).get("container_id")))) throw new Fail("材料の枠でない");
                            consumed.add(src.copy((int) count));
                        }
                        src.count -= (int) count;
                        if (type.equals("drop")) myDrops.add(src.copy((int) count));
                        if (src.count <= 0) put(ws, null);
                        touch(touched, s, ws);
                        break;
                    }
                    case "craft_creative": {
                        if (!creative) throw new Fail("クリエイティブでない");
                        Map<String, Object> w = r.creative.get((int) Bin.toLong(a.get("item_id")));
                        if (w == null) throw new Fail("一覧にない");
                        Item it = Item.from(r, w, 1);
                        it.count = r.maxStack(it.name);
                        ui.put(50, it);
                        break;
                    }
                    case "craft_recipe": case "craft_recipe_auto": {
                        Map<String, Object> rec = recipes.get(Bin.toLong(a.get("recipe_network_id")));
                        if (rec == null) throw new Fail("レシピがない");
                        int times = (int) Math.max(1, Math.min(64, Bin.toLong(a.get("times_crafted"))));
                        if (!workbench && !fitsTwoByTwo(rec)) throw new Fail("作業台が要る");
                        if (!hasIngredients(rec, times, workbench)) throw new Fail("材料が足りない");
                        Map<String, Object> out = Json.obj(Json.arr(rec.get("output")).get(0));
                        crafts.add(jp.bdsbot.nukkit.util.Compat.mapOf("recipe", rec, "times", times));
                        ui.put(50, Item.from(r, out, (int) Bin.toLong(out.get("count")) * times));
                        break;
                    }
                    case "results_deprecated": case "create": case "mine_block": case "non_implemented": case "optional": break;
                    default: throw new Fail("まだ対応していない: " + type);
                }
            }
            if (!crafts.isEmpty() && !consumedFor(crafts, consumed)) throw new Fail("材料が使われていない");
        } catch (Fail | ClassCastException | NullPointerException e) {
            System.arraycopy(bInv, 0, inv, 0, 36); System.arraycopy(bArmor, 0, armor, 0, 4); offhand[0] = bOff[0]; ui = bUi;
            if (chest != null && bChest != null) System.arraycopy(bChest, 0, chest, 0, chest.length);
            resp.put("status", "error");
            return resp;
        }
        ui.remove(50);
        drops.addAll(myDrops);
        List<Object> containers = new ArrayList<>();
        for (Object[] t : touched.values()) {
            Map<String, Object> slotType = Json.obj(t[0]);
            List<Object> slots = new ArrayList<>();
            for (Object[] w : ((List<Object[]>) t[1])) {
                Item it = get(w);
                Map<String, Object> s = new LinkedHashMap<>();
                long slot = (Integer) w[1];
                s.put("slot", slot); s.put("hotbar_slot", slot); s.put("count", (long) (it == null ? 0 : it.count));
                s.put("item_stack_id", (long) (it == null ? 0 : it.stackId)); s.put("custom_name", ""); s.put("filtered_custom_name", ""); s.put("durability_correction", 0L);
                slots.add(s);
            }
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("slot_type", slotType);
            c.put("slots", slots);
            containers.add(c);
        }
        resp.put("status", "ok");
        resp.put("containers", containers);
        return resp;
    }

    @SuppressWarnings("unchecked")
    private void touch(Map<String, Object[]> touched, Map<String, Object> info, Object[] w) {
        Map<String, Object> slotType = Json.obj(info.get("slot_type"));
        String key = String.valueOf(slotType.get("container_id"));
        Object[] t = touched.computeIfAbsent(key, k -> new Object[] { slotType, new ArrayList<Object[]>() });
        List<Object[]> list = (List<Object[]>) t[1];
        for (Object[] x : list) if (x[0] == w[0] && x[1].equals(w[1])) return;
        list.add(w);
    }

    /** 要求に書かれた束の番号が、今その枠にある物と合っているか(正の番号のときだけ。負の番号は同じ要求の中の予想の番号) */
    static void checkStack(Map<String, Object> info, Item it) {
        long id = Bin.toLong(info.get("stack_id"));
        if (id > 0 && it != null && it.stackId != id) throw new Fail("枠の中身が変わっている");
    }

    static boolean isOutput(Map<String, Object> info) { String id = String.valueOf(Json.obj(info.get("slot_type")).get("container_id")); return id.equals("creative_output") || id.equals("crafting_output"); }

    static boolean armorFits(int slot, Item it) {
        if (it == null) return true;
        String[] kinds = { "helmet|carved_pumpkin|_head$|skull", "chestplate|elytra", "leggings", "boots" };
        return java.util.regex.Pattern.compile(kinds[slot]).matcher(it.name).find();
    }

    static boolean fitsTwoByTwo(Map<String, Object> rec) {
        if (rec.containsKey("width")) return Bin.toLong(rec.get("width")) <= 2 && Bin.toLong(rec.get("height")) <= 2;
        int n = 0; for (Object i : Json.arr(rec.get("input"))) if (valid(i)) n++;
        return n <= 4;
    }

    static boolean valid(Object i) { if (!(i instanceof Map)) return false; Map<String, Object> m = Json.obj(i); return !"invalid".equals(m.get("type")) && Bin.toLong(m.get("count")) > 0; }

    boolean hasIngredients(Map<String, Object> rec, int times, boolean workbench) {
        List<Item> have = new ArrayList<>();
        for (Map.Entry<Integer, Item> e : ui.entrySet()) {
            int s = e.getKey();
            if (workbench ? (s >= 32 && s <= 40) : (s >= 28 && s <= 31)) have.add(e.getValue().copy(e.getValue().count));
        }
        return covers(rec, times, have);
    }

    boolean consumedFor(List<Map<String, Object>> crafts, List<Item> consumed) {
        List<Item> pool = new ArrayList<>();
        for (Item i : consumed) pool.add(i.copy(i.count));
        for (Map<String, Object> c : crafts) if (!covers(Json.obj(c.get("recipe")), (Integer) c.get("times"), pool)) return false;
        return true;
    }

    /** pool の物で、レシピの材料 × times をまかなえるか(使った分は pool から減る) */
    boolean covers(Map<String, Object> rec, int times, List<Item> pool) {
        for (Object io : Json.arr(rec.get("input"))) {
            if (!valid(io)) continue;
            Map<String, Object> want = Json.obj(io);
            long need = Bin.toLong(want.get("count")) * times;
            for (Item h : pool) {
                if (need <= 0) break;
                if (h.count <= 0 || !matches(want, h)) continue;
                long n = Math.min(h.count, need);
                h.count -= (int) n;
                need -= n;
            }
            if (need > 0) return false;
        }
        return true;
    }

    static boolean matches(Map<String, Object> want, Item it) {
        Object name = want.get("name");
        if (name != null) return String.valueOf(name).replaceFirst("^minecraft:", "").replaceFirst(":\\d+$", "").equals(it.name);
        Object tag = want.get("tag");
        if (tag != null) return tagMatch(String.valueOf(tag).replaceFirst("^minecraft:", ""), it.name);
        return false;
    }

    static boolean tagMatch(String t, String n) {
        switch (t) {
            case "planks": return n.endsWith("_planks");
            case "logs": return n.matches(".*(_log|_wood|_stem|_hyphae)$");
            case "logs_that_burn": return n.matches(".*(_log|_wood)$") && !n.matches(".*(crimson|warped).*");
            case "wooden_slabs": return n.endsWith("_slab") && n.matches(".*(oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|crimson|warped|pale_oak|dark_oak).*");
            case "wool": return n.endsWith("_wool");
            case "coals": return n.equals("coal") || n.equals("charcoal");
            case "stone_tool_materials": case "stone_crafting_materials": return n.matches("cobblestone|cobbled_deepslate|blackstone");
            default: return n.contains(t.replaceFirst("s$", ""));
        }
    }

    static Item[] snap(Item[] a) { Item[] b = new Item[a.length]; for (int i = 0; i < a.length; i++) if (a[i] != null) { b[i] = a[i].copy(a[i].count); b[i].stackId = a[i].stackId; } return b; }

    /** 画面の枠(カーソル・材料)の物を持ち物に戻す。入りきらない物を返す */
    public List<Item> returnUi(List<Integer> changed) {
        List<Item> over = new ArrayList<>();
        for (Map.Entry<Integer, Item> e : new ArrayList<>(ui.entrySet())) {
            if (e.getKey() != 50) { int left = add(e.getValue(), changed); if (left > 0) over.add(e.getValue().copy(left)); }
        }
        ui.clear();
        return over;
    }

    // ---- 保存 ----
    public Map<String, Object> toJson() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("inv", save(inv)); m.put("armor", save(armor)); m.put("offhand", save(offhand)); m.put("selected", (long) selected);
        return m;
    }
    static List<Object> save(Item[] a) {
        List<Object> l = new ArrayList<>();
        for (Item it : a) {
            if (it == null) { l.add(null); continue; }
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", it.name); m.put("count", (long) it.count); m.put("metadata", (long) it.meta); m.put("block", (long) it.block);
            l.add(m);
        }
        return l;
    }
    public void load(Map<String, Object> m) {
        if (m == null) return;
        loadInto(inv, m.get("inv")); loadInto(armor, m.get("armor")); loadInto(offhand, m.get("offhand"));
        long s = Bin.toLong(m.get("selected"));
        selected = s >= 0 && s <= 8 ? (int) s : 0;
    }
    void loadInto(Item[] a, Object v) {
        if (!(v instanceof List)) return;
        List<Object> l = Json.arr(v);
        for (int i = 0; i < Math.min(a.length, l.size()); i++) {
            if (!(l.get(i) instanceof Map)) continue;
            Map<String, Object> x = Json.obj(l.get(i));
            Item it = Item.of(r, String.valueOf(x.get("name")), (int) Bin.toLong(x.get("count")));
            if (it == null) continue;
            it.meta = (int) Bin.toLong(x.get("metadata"));
            if (Bin.toLong(x.get("block")) != 0) it.block = (int) Bin.toLong(x.get("block"));
            a[i] = it;
        }
    }
}
