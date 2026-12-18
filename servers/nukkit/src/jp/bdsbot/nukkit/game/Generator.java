package jp.bdsbot.nukkit.game;

/** 地形を作る(自作サーバー(JavaScript)と同じ作り方。同じシードなら同じ地形) */
public final class Generator {
    public static final int SEA = 62;
    final int seed;
    final String type;
    final int AIR, BEDROCK, STONE, DEEPSLATE, DIRT, GRASS, SAND, SANDSTONE, GRAVEL, WATER, SNOW, OAK_LOG, OAK_LEAVES, BIRCH_LOG, BIRCH_LEAVES, SHORT_GRASS, DANDELION, POPPY;
    final int COAL, IRON, COPPER, GOLD, REDSTONE, LAPIS, D_COAL, D_IRON, D_GOLD, D_REDSTONE, D_LAPIS, D_DIAMOND, LAVA;

    public Generator(Registry r, int seed, String type) {
        this.seed = seed;
        this.type = type;
        AIR = r.air; BEDROCK = b(r, "bedrock"); STONE = b(r, "stone"); DEEPSLATE = b(r, "deepslate"); DIRT = b(r, "dirt"); GRASS = b(r, "grass_block");
        SAND = b(r, "sand"); SANDSTONE = b(r, "sandstone"); GRAVEL = b(r, "gravel"); WATER = b(r, "water"); SNOW = b(r, "snow_layer");
        OAK_LOG = b(r, "oak_log"); OAK_LEAVES = b(r, "oak_leaves"); BIRCH_LOG = b(r, "birch_log"); BIRCH_LEAVES = b(r, "birch_leaves");
        SHORT_GRASS = b(r, "short_grass"); DANDELION = b(r, "dandelion"); POPPY = b(r, "poppy");
        COAL = b(r, "coal_ore"); IRON = b(r, "iron_ore"); COPPER = b(r, "copper_ore"); GOLD = b(r, "gold_ore"); REDSTONE = b(r, "redstone_ore"); LAPIS = b(r, "lapis_ore");
        D_COAL = b(r, "deepslate_coal_ore"); D_IRON = b(r, "deepslate_iron_ore"); D_GOLD = b(r, "deepslate_gold_ore"); D_REDSTONE = b(r, "deepslate_redstone_ore");
        D_LAPIS = b(r, "deepslate_lapis_ore"); D_DIAMOND = b(r, "deepslate_diamond_ore"); LAVA = b(r, "lava");
    }

    static int b(Registry r, String n) { Integer h = r.block(n); if (h == null) throw new IllegalStateException("ブロックがない: " + n); return h; }

    static double hash3(int seed, int x, int y, int z) {
        int h = seed ^ (x * 374761393) ^ (y * 668265263) ^ (z * 2147483647);
        h = (h ^ (h >>> 13)) * 1274126177;
        h ^= h >>> 16;
        return (h & 0xffffffffL) / 4294967296.0;
    }

    static double smooth(double t) { return t * t * (3 - 2 * t); }

    static double noise2(int seed, double x, double z) {
        int x0 = (int) Math.floor(x), z0 = (int) Math.floor(z);
        double fx = smooth(x - x0), fz = smooth(z - z0);
        double a = hash3(seed, x0, 0, z0), b = hash3(seed, x0 + 1, 0, z0), c = hash3(seed, x0, 0, z0 + 1), d = hash3(seed, x0 + 1, 0, z0 + 1);
        return (a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz) * 2 - 1;
    }

    static double fbm(int seed, double x, double z, int octaves) {
        double sum = 0, amp = 1, norm = 0, f = 1;
        for (int i = 0; i < octaves; i++) { sum += noise2(seed + i * 1013, x * f, z * f) * amp; norm += amp; amp *= 0.5; f *= 2; }
        return sum / norm;
    }

    public int height(int x, int z) {
        if ("flat".equals(type)) return Chunk.MIN_Y + 3;
        double continent = fbm(seed, x / 320.0, z / 320.0, 4);
        double hills = fbm(seed + 77, x / 70.0, z / 70.0, 4);
        double mountain = Math.max(0, fbm(seed + 555, x / 220.0, z / 220.0, 3) - 0.15);
        return (int) Math.floor(SEA + 2 + continent * 26 + hills * 7 + mountain * mountain * 260);
    }

    int biomeAt(int x, int z, int h) {
        if ("flat".equals(type)) return 1;
        if (h < SEA - 3) return 0;
        if (h <= SEA + 1) return 16;
        if (h > 110) return 34;
        return fbm(seed + 999, x / 150.0, z / 150.0, 2) > 0.1 ? 4 : 1;
    }

    public Chunk generate(int cx, int cz) {
        Chunk c = new Chunk(cx, cz, AIR);
        if ("flat".equals(type)) {
            for (int x = 0; x < 16; x++) for (int z = 0; z < 16; z++) {
                c.set(x, Chunk.MIN_Y, z, BEDROCK); c.set(x, Chunk.MIN_Y + 1, z, DIRT); c.set(x, Chunk.MIN_Y + 2, z, DIRT); c.set(x, Chunk.MIN_Y + 3, z, GRASS);
            }
            c.cache = null;
            return c;
        }
        int s = seed;
        int[] heights = new int[256];
        int biome = 1;
        for (int x = 0; x < 16; x++) {
            for (int z = 0; z < 16; z++) {
                int wx = cx * 16 + x, wz = cz * 16 + z;
                int h = height(wx, wz);
                heights[x * 16 + z] = h;
                int bi = biomeAt(wx, wz, h);
                if (x == 8 && z == 8) biome = bi;
                boolean beach = h <= SEA + 1;
                for (int y = Chunk.MIN_Y; y <= h; y++) {
                    int block;
                    if (y == Chunk.MIN_Y || (y < Chunk.MIN_Y + 4 && hash3(s, wx, y, wz) < 0.5)) block = BEDROCK;
                    else if (y < h - 3) block = y < 0 ? DEEPSLATE : STONE;
                    else if (beach) block = y >= h - 1 ? SAND : SANDSTONE;
                    else if (h > 110) block = STONE;
                    else block = y == h ? GRASS : DIRT;
                    if (block == STONE || block == DEEPSLATE) block = ore(wx, y, wz, block);
                    c.set(x, y, z, block);
                }
                for (int y = h + 1; y <= SEA; y++) c.set(x, y, z, WATER);
                if (h < SEA - 3) c.set(x, h, z, hash3(s, wx, 1, wz) < 0.3 ? GRAVEL : SAND);
                if (h > 118) c.set(x, h + 1, z, SNOW);
                if (!beach && h <= 110 && h >= SEA) {
                    double r = hash3(s + 5, wx, h, wz);
                    if (r < 0.08) c.set(x, h + 1, z, SHORT_GRASS);
                    else if (r < 0.088) c.set(x, h + 1, z, DANDELION);
                    else if (r < 0.094) c.set(x, h + 1, z, POPPY);
                }
            }
        }
        c.biome = biome;
        for (int x = 2; x < 14; x++) {
            for (int z = 2; z < 14; z++) {
                int wx = cx * 16 + x, wz = cz * 16 + z;
                int h = heights[x * 16 + z];
                if (h <= SEA + 1 || h > 105) continue;
                boolean forest = biomeAt(wx, wz, h) == 4;
                if (hash3(s + 31, wx, 0, wz) > (forest ? 0.035 : 0.004)) continue;
                boolean birch = hash3(s + 32, wx, 0, wz) < 0.3;
                tree(c, x, h + 1, z, birch ? BIRCH_LOG : OAK_LOG, birch ? BIRCH_LEAVES : OAK_LEAVES, 4 + (int) Math.floor(hash3(s + 33, wx, 0, wz) * 3));
            }
        }
        c.cache = null;
        return c;
    }

    int ore(int x, int y, int z, int base) {
        double r = hash3(seed + 7, x, y, z);
        boolean deep = base == DEEPSLATE;
        if (r < 0.012 && y < 128) return deep ? D_COAL : COAL;
        if (r < 0.019 && y < 64) return deep ? D_IRON : IRON;
        if (r < 0.023 && y < 48 && y > -16) return COPPER;
        if (r < 0.0255 && y < 32) return deep ? D_GOLD : GOLD;
        if (r < 0.029 && y < 16) return deep ? D_REDSTONE : REDSTONE;
        if (r < 0.0305 && y < 32) return deep ? D_LAPIS : LAPIS;
        if (r < 0.0317 && y < 0) return D_DIAMOND;
        if (r < 0.0322 && y < -54) return LAVA;
        return base;
    }

    void tree(Chunk c, int x, int y, int z, int log, int leaves, int height) {
        for (int dy = height - 3; dy <= height; dy++) {
            int radius = dy >= height - 1 ? 1 : 2;
            for (int dx = -radius; dx <= radius; dx++) for (int dz = -radius; dz <= radius; dz++) {
                if (Math.abs(dx) == radius && Math.abs(dz) == radius && (dy == height || hash3(seed, x + dx, y + dy, z + dz) < 0.5)) continue;
                if (c.get(x + dx, y + dy, z + dz) == AIR) c.set(x + dx, y + dy, z + dz, leaves);
            }
        }
        for (int dy = 0; dy < height; dy++) c.set(x, y + dy, z, log);
        c.set(x, y - 1, z, DIRT);
    }
}
