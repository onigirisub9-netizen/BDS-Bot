package jp.bdsbot.app;

import android.graphics.Bitmap;

import java.util.Random;

// ブロックの模様の絵(16×16 を 8×4 枚)。Mojang の絵は配れないので、アプリの中で描く
// 番号は src/app/view.js の T と同じ順番(変えるときは両方)
final class Atlas {
    static final int COLS = 8, ROWS = 4, TILE = 16;

    static final int NOISE = 0, GRASS_TOP = 1, GRASS_SIDE = 2, DIRT = 3, STONE = 4, LOG_SIDE = 5, LOG_TOP = 6, PLANKS = 7,
        LEAVES = 8, SAND = 9, WATER = 10, GLASS = 11, BRICK = 12, CLOTH = 13, GRAVEL = 14, COBBLE = 15, ORE_COAL = 16,
        ORE_IRON = 17, ORE_GOLD = 18, ORE_DIAMOND = 19, ORE_REDSTONE = 20, ORE_LAPIS = 21, ORE_EMERALD = 22, ORE_COPPER = 23,
        SNOW = 24, LAVA = 25, BEDROCK = 26, DEEPSLATE = 27, OBSIDIAN = 28, CHEST = 29, CRAFTING_TOP = 30, FURNACE = 31;

    private final int[] px = new int[COLS * TILE * ROWS * TILE];

    static Bitmap build() {
        Atlas a = new Atlas();
        a.draw();
        return Bitmap.createBitmap(a.px, COLS * TILE, ROWS * TILE, Bitmap.Config.ARGB_8888);
    }

    private void draw() {
        // 白黒の模様(色はブロックごとにかける)
        speckle(NOISE, 0xffbdbdbd, 0.10f);
        speckle(STONE, 0xff8f8f8f, 0.14f);
        speckle(CLOTH, 0xffe8e8e8, 0.05f);
        cloth(CLOTH);
        speckle(WATER, 0xffd0d0d0, 0.06f);
        waves(WATER);
        leaves(LEAVES);
        glass(GLASS);
        // 色つきの模様(色はかけない)
        speckle(DIRT, 0xff7b5636, 0.16f);
        grassTop(GRASS_TOP);
        grassSide(GRASS_SIDE);
        logSide(LOG_SIDE);
        logTop(LOG_TOP);
        planks(PLANKS);
        speckle(SAND, 0xffdccf9a, 0.07f);
        brick(BRICK);
        gravel(GRAVEL);
        cobble(COBBLE, 0xff8a8a8a);
        ore(ORE_COAL, 0xff2b2b2b);
        ore(ORE_IRON, 0xffd8af93);
        ore(ORE_GOLD, 0xfff7d33a);
        ore(ORE_DIAMOND, 0xff5ff0e0);
        ore(ORE_REDSTONE, 0xffd8231a);
        ore(ORE_LAPIS, 0xff2f56c8);
        ore(ORE_EMERALD, 0xff3ce06b);
        ore(ORE_COPPER, 0xffd0784e);
        speckle(SNOW, 0xfff4f7fa, 0.03f);
        lava(LAVA);
        speckle(BEDROCK, 0xff555555, 0.45f);
        speckle(DEEPSLATE, 0xff4d4d55, 0.12f);
        stripes(DEEPSLATE, 0xff3f3f46);
        speckle(OBSIDIAN, 0xff1e1430, 0.25f);
        chest(CHEST);
        craftingTop(CRAFTING_TOP);
        furnace(FURNACE);
    }

    // ---------- 描く道具 ----------

    private void set(int tile, int x, int y, int argb) {
        int ox = (tile % COLS) * TILE, oy = (tile / COLS) * TILE;
        px[(oy + (y & 15)) * COLS * TILE + ox + (x & 15)] = argb;
    }

    private int get(int tile, int x, int y) {
        int ox = (tile % COLS) * TILE, oy = (tile / COLS) * TILE;
        return px[(oy + (y & 15)) * COLS * TILE + ox + (x & 15)];
    }

    private static int shade(int argb, float k) {
        int a = argb >>> 24;
        int r = clamp((int) (((argb >> 16) & 255) * k)), g = clamp((int) (((argb >> 8) & 255) * k)), b = clamp((int) ((argb & 255) * k));
        return (a << 24) | (r << 16) | (g << 8) | b;
    }

    private static int clamp(int v) {
        return v < 0 ? 0 : v > 255 ? 255 : v;
    }

    // ざらざら(明るさを少しずつ変える)
    private void speckle(int tile, int base, float amount) {
        Random r = new Random(tile * 7919L + 1);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) set(tile, x, y, shade(base, 1 + (r.nextFloat() * 2 - 1) * amount));
    }

    private void grassTop(int tile) {
        Random r = new Random(11);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) set(tile, x, y, shade(0xff5fa03a, 0.85f + r.nextFloat() * 0.3f));
    }

    private void grassSide(int tile) {
        speckle(tile, 0xff7b5636, 0.16f);
        Random r = new Random(12);
        for (int x = 0; x < TILE; x++) {
            int depth = 3 + r.nextInt(3);
            for (int y = 0; y < depth; y++) set(tile, x, y, shade(0xff5fa03a, 0.85f + r.nextFloat() * 0.25f));
        }
    }

    private void logSide(int tile) {
        Random r = new Random(13);
        for (int x = 0; x < TILE; x++) {
            float k = 0.8f + r.nextFloat() * 0.35f;
            for (int y = 0; y < TILE; y++) set(tile, x, y, shade(0xff6b4f2e, k * (0.95f + r.nextFloat() * 0.1f)));
        }
    }

    private void logTop(int tile) {
        for (int y = 0; y < TILE; y++) {
            for (int x = 0; x < TILE; x++) {
                float d = (float) Math.hypot(x - 7.5, y - 7.5);
                boolean bark = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5)) > 6.5;
                set(tile, x, y, bark ? shade(0xff6b4f2e, 0.9f) : shade(0xffb8945a, ((int) d) % 2 == 0 ? 1.0f : 0.85f));
            }
        }
    }

    private void planks(int tile) {
        Random r = new Random(14);
        for (int y = 0; y < TILE; y++) {
            boolean seam = y % 4 == 3;
            for (int x = 0; x < TILE; x++) {
                boolean joint = (x + (y / 4) * 5) % 16 == 0;
                set(tile, x, y, seam || joint ? shade(0xffa8834f, 0.65f) : shade(0xffa8834f, 0.92f + r.nextFloat() * 0.12f));
            }
        }
    }

    private void leaves(int tile) {
        Random r = new Random(15);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            float n = r.nextFloat();
            set(tile, x, y, n < 0.12f ? shade(0xffcfcfcf, 0.45f) : shade(0xffd0d0d0, 0.75f + n * 0.3f));
        }
    }

    private void glass(int tile) {
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            boolean frame = x == 0 || y == 0 || x == 15 || y == 15;
            boolean glint = (x - y == 3 || x - y == 4) && x > 3 && x < 10;
            set(tile, x, y, frame ? 0xffffffff : glint ? 0xffffffff : 0xffe8f4f8);
        }
    }

    private void waves(int tile) {
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            if ((x + (int) (Math.sin(y * 0.8) * 2)) % 8 == 0) set(tile, x, y, 0xffffffff);
        }
    }

    private void cloth(int tile) {
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) if ((x + y) % 4 == 0) set(tile, x, y, shade(get(tile, x, y), 0.9f));
    }

    private void brick(int tile) {
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            boolean mortar = y % 4 == 3 || (x + (y / 4 % 2) * 4) % 8 == 7;
            set(tile, x, y, mortar ? 0xffb8b0a8 : shade(0xff9b5a46, 0.9f + ((x * 7 + y * 3) % 5) * 0.04f));
        }
    }

    private void gravel(int tile) {
        Random r = new Random(16);
        int[] colors = {0xff8a8380, 0xff6f6a68, 0xffa39c98, 0xff7d7774};
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) set(tile, x, y, colors[r.nextInt(colors.length)]);
    }

    private void cobble(int tile, int base) {
        Random r = new Random(17);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            int cell = ((x / 4) * 3 + (y / 4) * 5 + ((x + y) / 5)) % 4;
            boolean edge = x % 4 == 0 || y % 4 == 0;
            set(tile, x, y, edge ? shade(base, 0.6f) : shade(base, 0.8f + cell * 0.08f + r.nextFloat() * 0.06f));
        }
    }

    private void ore(int tile, int color) {
        speckle(tile, 0xff8f8f8f, 0.14f);
        int[][] spots = {{3, 3}, {10, 2}, {6, 8}, {12, 10}, {2, 12}, {9, 13}};
        for (int[] s : spots) {
            set(tile, s[0], s[1], color);
            set(tile, s[0] + 1, s[1], shade(color, 0.85f));
            set(tile, s[0], s[1] + 1, shade(color, 0.75f));
            set(tile, s[0] + 1, s[1] + 1, shade(color, 1.1f));
        }
    }

    private void lava(int tile) {
        Random r = new Random(18);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            float n = r.nextFloat();
            set(tile, x, y, n < 0.15f ? 0xfffff09a : n < 0.6f ? 0xffef7a1a : 0xffd2531a);
        }
    }

    private void stripes(int tile, int color) {
        for (int y = 0; y < TILE; y += 4) for (int x = 0; x < TILE; x++) set(tile, x, y, color);
    }

    private void chest(int tile) {
        planks(tile);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            if (x == 0 || x == 15 || y == 0 || y == 15 || y == 6) set(tile, x, y, 0xff4a3215);
        }
        for (int y = 5; y < 9; y++) for (int x = 7; x < 9; x++) set(tile, x, y, 0xffc8c8c8);
    }

    private void craftingTop(int tile) {
        planks(tile);
        for (int i = 0; i < TILE; i++) {
            set(tile, i, 0, 0xff4a3215); set(tile, i, 15, 0xff4a3215); set(tile, 0, i, 0xff4a3215); set(tile, 15, i, 0xff4a3215);
            set(tile, i, 5, 0xff5a4020); set(tile, i, 10, 0xff5a4020); set(tile, 5, i, 0xff5a4020); set(tile, 10, i, 0xff5a4020);
        }
    }

    private void furnace(int tile) {
        cobble(tile, 0xff8a8a8a);
        for (int y = 8; y < 13; y++) for (int x = 4; x < 12; x++) set(tile, x, y, y > 10 ? 0xffef7a1a : 0xff222222);
    }

    private Atlas() {}
}
