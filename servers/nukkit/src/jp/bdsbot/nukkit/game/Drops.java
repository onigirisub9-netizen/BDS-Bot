package jp.bdsbot.nukkit.game;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;

/** 壊したときに落ちる物・武器の強さ */
final class Drops {
    static final Map<String, Integer> DAMAGE = Map.ofEntries(Map.entry("wooden_sword", 4), Map.entry("golden_sword", 4), Map.entry("stone_sword", 5), Map.entry("iron_sword", 6),
        Map.entry("diamond_sword", 7), Map.entry("netherite_sword", 8), Map.entry("wooden_axe", 3), Map.entry("golden_axe", 3), Map.entry("stone_axe", 4), Map.entry("iron_axe", 5),
        Map.entry("diamond_axe", 6), Map.entry("netherite_axe", 7), Map.entry("trident", 8), Map.entry("mace", 6));

    static float damage(String held) { return DAMAGE.getOrDefault(held, 1); }

    static List<String[]> of(String name, String tool, Registry r) {
        boolean pick = tool.endsWith("_pickaxe");
        int tier = !pick ? 0 : tool.matches(".*(netherite|diamond).*") ? 4 : tool.contains("iron") ? 3 : tool.contains("stone") ? 2 : 1;
        List<String[]> out = new ArrayList<>();
        ThreadLocalRandom rnd = ThreadLocalRandom.current();
        boolean stoneLike = name.matches("stone|deepslate|cobblestone|.*_ore|obsidian|sandstone|.*brick.*|andesite|diorite|granite|tuff|calcite|furnace") && !name.matches(".*(oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|crimson|warped).*");
        if (stoneLike && tier == 0) return out;
        if (name.equals("stone")) return one("cobblestone");
        if (name.equals("deepslate")) return one("cobbled_deepslate");
        if (name.matches("grass_block|mycelium|podzol")) return one("dirt");
        if (name.endsWith("coal_ore")) return one("coal");
        if (name.endsWith("diamond_ore")) return tier >= 3 ? one("diamond") : out;
        if (name.endsWith("emerald_ore")) return tier >= 3 ? one("emerald") : out;
        if (name.endsWith("gold_ore")) return tier >= 3 ? one("raw_gold") : out;
        if (name.endsWith("iron_ore")) return tier >= 2 ? one("raw_iron") : out;
        if (name.endsWith("copper_ore")) { if (tier >= 2) out.add(new String[] { "raw_copper", String.valueOf(2 + rnd.nextInt(3)) }); return out; }
        if (name.endsWith("redstone_ore")) { if (tier >= 3) out.add(new String[] { "redstone", String.valueOf(4 + rnd.nextInt(2)) }); return out; }
        if (name.endsWith("lapis_ore")) { if (tier >= 2) out.add(new String[] { "lapis_lazuli", String.valueOf(4 + rnd.nextInt(5)) }); return out; }
        if (name.endsWith("leaves")) { if (rnd.nextDouble() < 0.05) return one(name.replace("leaves", "sapling")); if (rnd.nextDouble() < 0.02 && name.contains("oak")) return one("apple"); return out; }
        if (name.matches("short_grass|tall_grass|fern|large_fern")) return rnd.nextDouble() < 0.125 ? one("wheat_seeds") : out;
        if (name.matches(".*(glass|ice|water|lava|fire|snow_layer|bedrock).*") || name.equals("air")) return out;
        if (name.equals("gravel")) return rnd.nextDouble() < 0.1 ? one("flint") : one("gravel");
        if (r.itemIds.containsKey(name)) return one(name);
        return out;
    }

    static List<String[]> one(String n) { List<String[]> l = new ArrayList<>(); l.add(new String[] { n, "1" }); return l; }
}
