package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.util.Bin;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** チャンク(16×16、高さ -64〜319)。段ごとに「使う番号の一覧」と「4096 マスの添え字」 */
public final class Chunk {
    public static final int MIN_Y = -64, SECTIONS = 24;
    public final int x, z, air;
    final int[][] palettes = new int[SECTIONS][];
    final short[][] data = new short[SECTIONS][];
    final int[] paletteSize = new int[SECTIONS];
    public boolean dirty = false;
    public long lastUsed = System.currentTimeMillis();
    public byte[] cache; // 送る形を覚えておく(変わったら消す)
    public final Map<String, Object> blockEntities = new HashMap<>();

    public Chunk(int x, int z, int air) { this.x = x; this.z = z; this.air = air; }

    static int index(int x, int y, int z) { return (x << 8) | (z << 4) | (y & 15); }

    public int get(int x, int y, int z) {
        int si = (y - MIN_Y) >> 4;
        if (si < 0 || si >= SECTIONS || palettes[si] == null) return air;
        short[] d = data[si];
        return palettes[si][d == null ? 0 : d[index(x, y, z)]];
    }

    public void set(int x, int y, int z, int hash) {
        int si = (y - MIN_Y) >> 4;
        if (si < 0 || si >= SECTIONS) return;
        if (palettes[si] == null) {
            if (hash == air) return;
            palettes[si] = new int[] { air, 0, 0, 0 };
            paletteSize[si] = 1;
        }
        int[] pal = palettes[si];
        int idx = -1;
        for (int i = 0; i < paletteSize[si]; i++) if (pal[i] == hash) { idx = i; break; }
        if (idx < 0) {
            if (paletteSize[si] == pal.length) { int[] n = new int[pal.length * 2]; System.arraycopy(pal, 0, n, 0, pal.length); palettes[si] = pal = n; }
            idx = paletteSize[si]++;
            pal[idx] = hash;
        }
        if (data[si] == null) { if (idx == 0) return; data[si] = new short[4096]; }
        data[si][index(x, y, z)] = (short) idx;
        cache = null;
    }

    public int top(int x, int z) {
        for (int si = SECTIONS - 1; si >= 0; si--) {
            if (palettes[si] == null) continue;
            for (int y = 15; y >= 0; y--) if (get(x, MIN_Y + si * 16 + y, z) != air) return MIN_Y + si * 16 + y;
        }
        return Integer.MIN_VALUE;
    }

    /** 使っている番号だけにまとめる */
    private int[] compact(int si, short[] outIdx) {
        List<Integer> used = new ArrayList<>();
        Map<Integer, Integer> map = new HashMap<>();
        for (int i = 0; i < 4096; i++) {
            int h = palettes[si][data[si] == null ? 0 : data[si][i]];
            Integer k = map.get(h);
            if (k == null) { k = used.size(); used.add(h); map.put(h, k); }
            outIdx[i] = (short) (int) k;
        }
        int[] p = new int[used.size()];
        for (int i = 0; i < p.length; i++) p[i] = used.get(i);
        return p;
    }

    /** 通信の形(level_chunk の payload)と、段の数 */
    public byte[] encode(int[] countOut) {
        if (cache != null) { countOut[0] = cache[0] & 0xff; byte[] b = new byte[cache.length - 1]; System.arraycopy(cache, 1, b, 0, b.length); return b; }
        Bin.Writer w = new Bin.Writer(16384);
        int count = 0;
        int[][] pals = new int[SECTIONS][];
        short[][] idxs = new short[SECTIONS][];
        for (int si = 0; si < SECTIONS; si++) {
            if (palettes[si] == null) continue;
            idxs[si] = new short[4096];
            pals[si] = compact(si, idxs[si]);
            if (pals[si].length > 1 || pals[si][0] != air) count = si + 1;
        }
        for (int si = 0; si < count; si++) {
            w.u8(9).u8(1).u8(si + (MIN_Y >> 4));
            if (pals[si] == null) { w.u8(1); w.zigzag32(air); continue; }
            writeStorage(w, pals[si], idxs[si]);
        }
        for (int si = 0; si < SECTIONS; si++) { w.u8(1); w.zigzag32(biome); }
        w.u8(0);
        byte[] body = w.toBytes();
        cache = new byte[body.length + 1];
        cache[0] = (byte) count;
        System.arraycopy(body, 0, cache, 1, body.length);
        countOut[0] = count;
        return body;
    }

    public int biome = 1;

    static void writeStorage(Bin.Writer w, int[] pal, short[] idx) {
        if (pal.length == 1) { w.u8(1); w.zigzag32(pal[0]); return; }
        int bits = 1;
        while ((1 << bits) < pal.length) bits++;
        int[] allowed = { 1, 2, 3, 4, 5, 6, 8, 16 };
        for (int a : allowed) if (a >= bits) { bits = a; break; }
        int perWord = 32 / bits;
        int words = (4096 + perWord - 1) / perWord;
        w.u8((bits << 1) | 1);
        int pos = 0;
        for (int i = 0; i < words; i++) {
            int word = 0;
            for (int b = 0; b < perWord && pos < 4096; b++) word |= (idx[pos++] & 0xffff) << (b * bits);
            w.i32le(word);
        }
        w.zigzag32(pal.length);
        for (int h : pal) w.zigzag32(h);
    }

    // ---- 保存(自前の形) ----
    public byte[] save() {
        Bin.Writer w = new Bin.Writer();
        w.u8(1);
        for (int si = 0; si < SECTIONS; si++) {
            if (palettes[si] == null) { w.u8(0); continue; }
            short[] idx = new short[4096];
            int[] pal = compact(si, idx);
            if (pal.length == 1) { w.u8(1).varint32(1).i32le(pal[0]); continue; }
            w.u8(2).varint32(pal.length);
            for (int h : pal) w.i32le(h);
            for (short s : idx) w.u16le(s);
        }
        w.varint32(biome);
        // チェストの中身: 「x,y,z」ごとに 27 枠(名前・数・metadata・ブロック)
        w.varint32(blockEntities.size());
        for (Map.Entry<String, Object> e : blockEntities.entrySet()) {
            w.str(e.getKey());
            Item[] items = (Item[]) e.getValue();
            w.varint32(items.length);
            for (Item it : items) {
                if (it == null || it.count <= 0) { w.u8(0); continue; }
                w.u8(1).str(it.name).varint32(it.count).varint32(it.meta).i32le(it.block);
            }
        }
        return w.toBytes();
    }

    public static Chunk load(int x, int z, int air, byte[] b) {
        Chunk c = new Chunk(x, z, air);
        Bin.Reader r = new Bin.Reader(b);
        if (r.u8() != 1) throw new IllegalStateException("知らない保存の形");
        for (int si = 0; si < SECTIONS; si++) {
            int kind = r.u8();
            if (kind == 0) continue;
            int n = r.varint32();
            int[] pal = new int[Math.max(4, n)];
            for (int i = 0; i < n; i++) pal[i] = r.i32le();
            c.palettes[si] = pal;
            c.paletteSize[si] = n;
            if (kind == 2) { short[] d = new short[4096]; for (int i = 0; i < 4096; i++) d[i] = (short) r.u16le(); c.data[si] = d; }
        }
        c.biome = r.varint32();
        if (r.remaining() > 0) {
            int n = r.varint32();
            for (int i = 0; i < n; i++) {
                String key = r.str(r.varint32());
                Item[] items = new Item[r.varint32()];
                for (int k = 0; k < items.length; k++) {
                    if (r.u8() == 0) continue;
                    String name = r.str(r.varint32());
                    int count = r.varint32(), meta = r.varint32(), block = r.i32le();
                    items[k] = new Item(name, -1, count, meta, block);
                }
                c.blockEntities.put(key, items);
            }
        }
        return c;
    }
}
