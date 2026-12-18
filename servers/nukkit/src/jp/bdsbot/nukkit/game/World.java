package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.util.Json;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** ワールド: チャンクの生成・保存・読み込み、ブロックの読み書き、時刻・出現地点 */
public final class World {
    public final Registry r;
    public final Path dir;
    public final Generator gen;
    public final int seed;
    public final String type;
    public long time;
    public int spawnX, spawnY, spawnZ;
    final Map<Long, Chunk> chunks = new ConcurrentHashMap<>();

    public World(Registry r, Path dir, Integer seedOpt, String typeOpt) throws Exception {
        this.r = r;
        this.dir = dir;
        Files.createDirectories(dir.resolve("chunks"));
        Files.createDirectories(dir.resolve("players"));
        Path level = dir.resolve("level.json");
        Map<String, Object> saved = Files.exists(level) ? Json.obj(Json.parse(new String(Files.readAllBytes(level), java.nio.charset.StandardCharsets.UTF_8))) : null;
        if (saved != null) {
            seed = (int) jp.bdsbot.nukkit.util.Bin.toLong(saved.get("seed"));
            type = String.valueOf(saved.get("type"));
            time = jp.bdsbot.nukkit.util.Bin.toLong(saved.get("time"));
            Map<String, Object> sp = Json.obj(saved.get("spawn"));
            spawnX = (int) jp.bdsbot.nukkit.util.Bin.toLong(sp.get("x")); spawnY = (int) jp.bdsbot.nukkit.util.Bin.toLong(sp.get("y")); spawnZ = (int) jp.bdsbot.nukkit.util.Bin.toLong(sp.get("z"));
            gen = new Generator(r, seed, type);
        } else {
            seed = seedOpt != null ? seedOpt : new java.util.Random().nextInt(Integer.MAX_VALUE);
            type = typeOpt == null ? "normal" : typeOpt;
            time = 1000;
            gen = new Generator(r, seed, type);
            findSpawn();
        }
        saveLevel();
    }

    void findSpawn() {
        for (int rad = 0; rad < 4000; rad += 16) {
            int[][] c = { { rad, 0 }, { 0, rad }, { -rad, 0 }, { 0, -rad }, { rad, rad }, { -rad, -rad } };
            for (int[] p : c) { int h = gen.height(p[0], p[1]); if (h > 63 && h < 100) { spawnX = p[0]; spawnY = h + 1; spawnZ = p[1]; return; } }
        }
        spawnX = 0; spawnZ = 0; spawnY = gen.height(0, 0) + 1;
    }

    static long key(int x, int z) { return ((long) x << 32) | (z & 0xffffffffL); }

    public Chunk chunk(int cx, int cz) {
        long k = key(cx, cz);
        Chunk c = chunks.get(k);
        if (c != null) { c.lastUsed = System.currentTimeMillis(); return c; }
        synchronized (this) {
            c = chunks.get(k);
            if (c != null) return c;
            Path f = dir.resolve("chunks").resolve(cx + "." + cz + ".bin.gz");
            if (Files.exists(f)) {
                try (GZIPInputStream in = new GZIPInputStream(Files.newInputStream(f))) { c = Chunk.load(cx, cz, r.air, jp.bdsbot.nukkit.util.Compat.readAll(in)); }
                catch (Exception e) { System.out.println("⚠️ チャンク " + cx + "," + cz + " が読めないので作り直す: " + e.getMessage()); }
            }
            if (c == null) c = gen.generate(cx, cz);
            chunks.put(k, c);
            return c;
        }
    }

    public int getBlock(int x, int y, int z) {
        if (y < Chunk.MIN_Y || y > 319) return r.air;
        return chunk(x >> 4, z >> 4).get(x & 15, y, z & 15);
    }

    public boolean setBlock(int x, int y, int z, int hash) {
        if (y < Chunk.MIN_Y || y > 319) return false;
        Chunk c = chunk(x >> 4, z >> 4);
        c.set(x & 15, y, z & 15, hash);
        c.dirty = true;
        return true;
    }

    public void saveLevel() throws Exception {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("seed", (long) seed); m.put("type", type); m.put("time", time);
        Map<String, Object> sp = new LinkedHashMap<>(); sp.put("x", (long) spawnX); sp.put("y", (long) spawnY); sp.put("z", (long) spawnZ);
        m.put("spawn", sp);
        writeAtomic(dir.resolve("level.json"), Json.stringify(m).getBytes(StandardCharsets.UTF_8));
    }

    /** 変えたチャンクを保存し、しばらく使っていないものはメモリから外す */
    public int save(java.util.Set<Long> keep) throws Exception {
        int n = 0;
        long now = System.currentTimeMillis();
        for (Map.Entry<Long, Chunk> e : chunks.entrySet()) {
            Chunk c = e.getValue();
            if (c.dirty) {
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                try (GZIPOutputStream g = new GZIPOutputStream(o)) { g.write(c.save()); }
                writeAtomic(dir.resolve("chunks").resolve(c.x + "." + c.z + ".bin.gz"), o.toByteArray());
                c.dirty = false;
                n++;
            }
            if (!keep.contains(e.getKey()) && now - c.lastUsed > 60000) chunks.remove(e.getKey());
        }
        saveLevel();
        return n;
    }

    public Path playerFile(String key) {
        String hex = jp.bdsbot.nukkit.util.Bin.hex(key.getBytes(StandardCharsets.UTF_8));
        if (hex.length() > 200) hex = "h" + Integer.toHexString(hex.hashCode()) + hex.length();
        return dir.resolve("players").resolve(hex + ".json");
    }

    static void writeAtomic(Path p, byte[] data) throws Exception {
        Path tmp = p.resolveSibling(p.getFileName() + "." + System.nanoTime() + ".tmp");
        Files.write(tmp, data);
        Files.move(tmp, p, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }
}
