package jp.bdsbot.app;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

// スマホに入っている Minecraft(Bedrock)本体のリソースパックから、ブロックのテクスチャを読む。
// 本物と同じ構造: パック(vanilla → vanilla_1.14 → … → vanilla_1.26.52)を古い順に重ね、
//   blocks.json(ブロック名 → 面ごとのテクスチャ名)→ terrain_texture.json(テクスチャ名 → 絵の場所・色)→ 絵(PNG)
// 1.26 の絵は __brarchive(まとめファイル)に入っている。Mojang の絵はアプリに入れず、その場で本体から読む
final class ResourcePack {
    static final int TILE = 16;

    private final ZipFile zip;
    private final String root;                        // "assets/assets/resource_packs/" など
    private final List<String> packs = new ArrayList<>(); // 古い順
    private final Map<String, JSONObject> blocks = new HashMap<>();
    private final Map<String, JSONObject> textures = new HashMap<>();
    private final Map<String, Map<String, byte[]>> archives = new HashMap<>();
    private final Map<String, Bitmap> images = new HashMap<>();
    final String source;

    private static ResourcePack cached;
    private static boolean tried;

    // 本体を探して開く(見つからなければ null)。時間がかかるので、画面のスレッドでは呼ばない
    static synchronized ResourcePack get(Context context) {
        if (tried) return cached;
        tried = true;
        for (File apk : candidates(context)) {
            try {
                ResourcePack p = new ResourcePack(apk);
                if (!p.blocks.isEmpty() && !p.textures.isEmpty()) {
                    cached = p;
                    return p;
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    // 1. 入っている Minecraft 2. LeviLauncher の中 3. ダウンロードの Minecraft の APK
    private static List<File> candidates(Context context) {
        List<File> list = new ArrayList<>();
        try {
            ApplicationInfo info = context.getPackageManager().getApplicationInfo("com.mojang.minecraftpe", 0);
            list.add(new File(info.sourceDir));
            if (info.splitSourceDirs != null) for (String s : info.splitSourceDirs) list.add(new File(s));
        } catch (Exception ignored) {
        }
        findApks(new File("/storage/emulated/0/Android/media/org.levimc.launcher/minecraft"), list, 4);
        File[] downloads = new File("/storage/emulated/0/Download").listFiles();
        if (downloads != null) {
            List<File> mc = new ArrayList<>();
            for (File f : downloads) if (f.getName().toLowerCase().contains("minecraft") && f.getName().endsWith(".apk")) mc.add(f);
            // 大きい物から(本体の全部が入っている物)
            Collections.sort(mc, (a, b) -> Long.compare(b.length(), a.length()));
            list.addAll(mc);
        }
        return list;
    }

    private static void findApks(File dir, List<File> out, int depth) {
        File[] files = dir.listFiles();
        if (files == null || depth < 0) return;
        for (File f : files) {
            if (f.isDirectory()) findApks(f, out, depth - 1);
            else if (f.getName().endsWith(".apk")) out.add(f);
        }
    }

    private ResourcePack(File apk) throws Exception {
        zip = new ZipFile(apk);
        source = apk.getPath();
        // パックの場所(本体の作りによって assets/ が1つか2つ)と、パックの一覧
        String found = null;
        List<String> names = new ArrayList<>();
        Pattern packRe = Pattern.compile("^(.*resource_packs/)(vanilla[^/]*)/");
        Enumeration<? extends ZipEntry> en = zip.entries();
        while (en.hasMoreElements()) {
            Matcher m = packRe.matcher(en.nextElement().getName());
            if (!m.find()) continue;
            if (found == null) found = m.group(1);
            if (found.equals(m.group(1)) && !names.contains(m.group(2))) names.add(m.group(2));
        }
        root = found == null ? "" : found;
        // 古い順: vanilla_base・vanilla・vanilla_1.14 …(版の数で並べる)
        Collections.sort(names, (a, b) -> compareVersion(versionOf(a), versionOf(b)));
        packs.addAll(names);
        for (String pack : packs) {
            JSONObject b = json(root + pack + "/blocks.json");
            if (b != null) for (java.util.Iterator<String> it = b.keys(); it.hasNext(); ) {
                String k = it.next();
                Object v = b.opt(k);
                if (v instanceof JSONObject) blocks.put(k, (JSONObject) v);
            }
            JSONObject t = jsonInArchive(pack, "textures", "terrain_texture.json");
            if (t == null) t = json(root + pack + "/textures/terrain_texture.json");
            JSONObject data = t == null ? null : t.optJSONObject("texture_data");
            if (data != null) for (java.util.Iterator<String> it = data.keys(); it.hasNext(); ) {
                String k = it.next();
                JSONObject v = data.optJSONObject(k);
                if (v != null) textures.put(k, v);
            }
        }
    }

    private static int[] versionOf(String pack) {
        if (pack.equals("vanilla_base")) return new int[] {-2};
        if (pack.equals("vanilla")) return new int[] {-1};
        String[] parts = pack.replace("vanilla_", "").split("\\.");
        int[] v = new int[parts.length];
        for (int i = 0; i < parts.length; i++) {
            try { v[i] = Integer.parseInt(parts[i].replaceAll("[^0-9]", "")); } catch (Exception e) { v[i] = 0; }
        }
        return v;
    }

    private static int compareVersion(int[] a, int[] b) {
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int x = i < a.length ? a[i] : 0, y = i < b.length ? b[i] : 0;
            if (x != y) return Integer.compare(x, y);
        }
        return 0;
    }

    // ---------- ファイルを読む ----------

    private byte[] bytes(String entry) {
        try {
            ZipEntry e = zip.getEntry(entry);
            if (e == null) return null;
            try (InputStream in = zip.getInputStream(e)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toByteArray();
            }
        } catch (Exception e) {
            return null;
        }
    }

    // JSON(本体の JSON には // のコメントがある。コメントの中に " があることもあるので、文字列の外の // だけを行末まで外す)
    static JSONObject parse(byte[] b) {
        if (b == null) return null;
        try {
            return new JSONObject(stripComments(new String(b, "UTF-8")));
        } catch (Exception e) {
            return null;
        }
    }

    static String stripComments(String s) {
        StringBuilder out = new StringBuilder(s.length());
        boolean inString = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (inString) {
                out.append(c);
                if (c == '\\' && i + 1 < s.length()) out.append(s.charAt(++i));
                else if (c == '"') inString = false;
            } else if (c == '"') {
                inString = true;
                out.append(c);
            } else if (c == '/' && i + 1 < s.length() && s.charAt(i + 1) == '/') {
                while (i < s.length() && s.charAt(i) != '\n') i++;
                out.append('\n');
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    private JSONObject json(String entry) {
        return parse(bytes(entry));
    }

    // brarchive: 先頭16バイト(目印8・件数4・版4)、1件256バイト(名前の長さ1・名前・…・位置4・長さ4)、そのあと中身
    private Map<String, byte[]> archive(String pack, String dir) {
        String key = pack + "/" + dir;
        if (archives.containsKey(key)) return archives.get(key);
        Map<String, byte[]> files = null;
        byte[] b = bytes(root + pack + "/__brarchive/" + dir + ".brarchive");
        if (b != null && b.length >= 16) {
            files = new HashMap<>();
            java.nio.ByteBuffer buf = java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN);
            int count = buf.getInt(8);
            int start = 16 + count * 256;
            for (int i = 0; i < count && start <= b.length; i++) {
                int e = 16 + i * 256;
                int len = b[e] & 255;
                String name = new String(b, e + 1, len);
                int off = buf.getInt(e + 248), size = buf.getInt(e + 252);
                if (start + off + size <= b.length && off >= 0 && size >= 0) {
                    byte[] data = new byte[size];
                    System.arraycopy(b, start + off, data, 0, size);
                    files.put(name, data);
                }
            }
        }
        archives.put(key, files);
        return files;
    }

    private JSONObject jsonInArchive(String pack, String dir, String name) {
        Map<String, byte[]> a = archive(pack, dir);
        return a == null ? null : parse(a.get(name));
    }

    // 絵の場所(textures/blocks/stone など)→ 絵。新しいパックから探す
    Bitmap image(String path) {
        if (images.containsKey(path)) return images.get(path);
        Bitmap found = null;
        int slash = path.lastIndexOf('/');
        String dir = slash < 0 ? "" : path.substring(0, slash), base = path.substring(slash + 1);
        for (int i = packs.size() - 1; i >= 0 && found == null; i--) {
            String pack = packs.get(i);
            Map<String, byte[]> a = archive(pack, dir);
            byte[] png = a == null ? null : a.get(base + ".png");
            if (png == null) png = bytes(root + pack + "/" + path + ".png");
            if (png != null) { found = BitmapFactory.decodeByteArray(png, 0, png.length); continue; }
            // (本体の絵の3分の1ほどは TGA。Android は読めないので自分で読む)
            byte[] tga = a == null ? null : a.get(base + ".tga");
            if (tga == null) tga = bytes(root + pack + "/" + path + ".tga");
            if (tga != null) found = decodeTga(tga);
        }
        images.put(path, found);
        return found;
    }

    // TGA(色そのまま type 2・縮めた type 10。24 / 32 ビット)→ 絵
    static Bitmap decodeTga(byte[] b) {
        try {
            int idLen = b[0] & 255, type = b[2] & 255;
            int w = (b[12] & 255) | ((b[13] & 255) << 8), h = (b[14] & 255) | ((b[15] & 255) << 8);
            int bpp = b[16] & 255, desc = b[17] & 255;
            if ((type != 2 && type != 10) || (bpp != 24 && bpp != 32) || w <= 0 || h <= 0 || w > 4096 || h > 4096) return null;
            int bytesPer = bpp / 8, p = 18 + idLen;
            int[] px = new int[w * h];
            int n = 0;
            while (n < px.length && p < b.length) {
                int count = 1;
                boolean rle = false;
                if (type == 10) {
                    int head = b[p++] & 255;
                    count = (head & 127) + 1;
                    rle = (head & 128) != 0;
                }
                for (int k = 0; k < count && n < px.length; k++) {
                    if (k == 0 || !rle) {
                        int bl = b[p] & 255, g = b[p + 1] & 255, r = b[p + 2] & 255, a = bytesPer == 4 ? b[p + 3] & 255 : 255;
                        px[n] = (a << 24) | (r << 16) | (g << 8) | bl;
                        p += bytesPer;
                    } else {
                        px[n] = px[n - 1];
                    }
                    n++;
                }
            }
            // 下から上に並んでいる(desc の 0x20 がなければ)ので、上下をひっくり返す
            if ((desc & 0x20) == 0) {
                int[] flipped = new int[px.length];
                for (int y = 0; y < h; y++) System.arraycopy(px, (h - 1 - y) * w, flipped, y * w, w);
                px = flipped;
            }
            return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
        } catch (Exception e) {
            return null;
        }
    }

    // ---------- ブロック → 面ごとの絵 ----------

    static final class Face {
        String path;
        int overlay; // 灰色の所だけに重ねる色(0 = なし)
        int tint;    // 全体にかける色(0 = なし)
        String key;  // テクスチャ名
    }

    // 今の名前 → blocks.json の名前(名前が変わった物)
    private static final Map<String, String> ALIAS = new HashMap<>();
    static {
        ALIAS.put("grass_block", "grass");
        ALIAS.put("bricks", "brick_block");
    }

    // [上, 横, 下](見つからなければ null)
    Face[] faces(String block) {
        JSONObject def = blocks.get(block);
        if (def == null && ALIAS.containsKey(block)) def = blocks.get(ALIAS.get(block));
        if (def == null) return null;
        Object t = def.opt("textures");
        String up, side, down;
        if (t instanceof String) {
            up = side = down = (String) t;
        } else if (t instanceof JSONObject) {
            JSONObject o = (JSONObject) t;
            side = o.optString("side", o.optString("north", o.optString("south", o.optString("east", ""))));
            up = o.optString("up", side);
            down = o.optString("down", side);
            if (side.isEmpty()) side = up;
        } else {
            return null;
        }
        Face a = face(up), b = face(side), c = face(down);
        if (a == null || b == null || c == null) return null;
        return new Face[] {a, b, c};
    }

    private Face face(String key) {
        JSONObject t = textures.get(key);
        if (t == null) return null;
        Object v = t.opt("textures");
        if (v instanceof JSONArray) v = ((JSONArray) v).opt(0); // 昔の「種類ごと」の並び: 最初の物
        Face f = new Face();
        f.key = key;
        if (v instanceof String) {
            f.path = (String) v;
        } else if (v instanceof JSONObject) {
            JSONObject o = (JSONObject) v;
            f.path = o.optString("path");
            f.overlay = color(o.optString("overlay_color"));
            f.tint = color(o.optString("tint_color"));
        } else {
            return null;
        }
        return f.path == null || f.path.isEmpty() ? null : f;
    }

    private static int color(String hex) {
        try {
            return hex == null || hex.isEmpty() ? 0 : 0xff000000 | Color.parseColor(hex);
        } catch (Exception e) {
            return 0;
        }
    }

    // バイオームの色(本物はバイオームで変わる。ここでは草原の色)。白黒で入っている草・葉・水に重ねる
    static int biomeTint(String key, String path) {
        String p = (key + " " + path).toLowerCase();
        if (p.contains("water")) return 0xff44aff5;
        if (p.contains("leaves_spruce") || p.contains("spruce_leaves")) return 0xff619961;
        if (p.contains("leaves_birch") || p.contains("birch_leaves")) return 0xff80a755;
        if (p.contains("leaves") || p.contains("vine")) return 0xff59ae30;
        if (p.contains("grass") || p.contains("fern") || p.contains("lily_pad") || p.contains("reeds") || p.contains("sugar_cane")) return 0xff79c05a;
        return 0;
    }

    // 16×16 の絵にする(動く絵は縦に並んでいるので、いちばん上の1枚)。色を重ねる
    Bitmap tile(Face f) {
        Bitmap src = image(f.path);
        if (src == null) return null;
        int w = src.getWidth();
        Bitmap square = Bitmap.createBitmap(src, 0, 0, w, Math.min(w, src.getHeight()));
        Bitmap t = Bitmap.createScaledBitmap(square, TILE, TILE, false).copy(Bitmap.Config.ARGB_8888, true);
        int biome = biomeTint(f.key, f.path);
        int[] px = new int[TILE * TILE];
        t.getPixels(px, 0, TILE, 0, 0, TILE, TILE);
        boolean gray = saturation(px) < 0.12f;
        for (int i = 0; i < px.length; i++) {
            int c = px[i];
            if (f.tint != 0) c = multiply(c, f.tint);
            else if (f.overlay != 0 && isGray(c)) c = multiply(c, f.overlay);
            else if (biome != 0 && gray) c = multiply(c, biome);
            px[i] = c;
        }
        t.setPixels(px, 0, TILE, 0, 0, TILE, TILE);
        return t;
    }

    private static boolean isGray(int c) {
        int r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        return Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b)) < 18 && (c >>> 24) > 0;
    }

    private static float saturation(int[] px) {
        float sum = 0;
        int n = 0;
        for (int c : px) {
            if ((c >>> 24) < 128) continue;
            int r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
            int max = Math.max(r, Math.max(g, b)), min = Math.min(r, Math.min(g, b));
            sum += max == 0 ? 0 : (max - min) / (float) max;
            n++;
        }
        return n == 0 ? 0 : sum / n;
    }

    private static int multiply(int c, int tint) {
        int r = ((c >> 16) & 255) * ((tint >> 16) & 255) / 255;
        int g = ((c >> 8) & 255) * ((tint >> 8) & 255) / 255;
        int b = (c & 255) * (tint & 255) / 255;
        return (c & 0xff000000) | (r << 16) | (g << 8) | b;
    }

    // ---------- mob(EntityModels から使う) ----------

    List<String> packList() {
        return packs;
    }

    // あるパックのまとめファイル(__brarchive/<dir>.brarchive)の中身(名前 → バイト)。なければ null
    Map<String, byte[]> archiveOf(String pack, String dir) {
        return archive(pack, dir);
    }

    int blockCount() {
        return blocks.size();
    }

    static final class Built {
        Bitmap atlas;
        int cols, rows;
        int[] up, side, down, palette;
    }

    // 今のまわりのブロック(名前ごと)のアトラスを作る。本体の絵がない物は、アプリの模様(fallback: 8×4)を使う
    // palette: 届いた色(透ける物の AA を使う)、procedural: 届いた模様の番号(上 | 横 << 8 | 下 << 16)
    static Built build(ResourcePack pack, String[] names, int[] palette, int[] procedural, Bitmap fallback) {
        LinkedHashMap<String, Bitmap> tiles = new LinkedHashMap<>();
        int n = names.length;
        Built b = new Built();
        b.up = new int[n]; b.side = new int[n]; b.down = new int[n]; b.palette = palette.clone();
        List<String> order = new ArrayList<>();
        for (int i = 1; i < n; i++) {
            Face[] f = pack == null ? null : pack.faces(names[i]);
            Bitmap[] got = null;
            if (f != null) {
                got = new Bitmap[] {pack.tile(f[0]), pack.tile(f[1]), pack.tile(f[2])};
                if (got[0] == null || got[1] == null || got[2] == null) got = null;
            }
            String[] keys = new String[3];
            if (got != null) {
                for (int k = 0; k < 3; k++) {
                    keys[k] = "mc:" + f[k].key + ":" + f[k].path;
                    if (!tiles.containsKey(keys[k])) tiles.put(keys[k], got[k]);
                }
                // 本体の絵の色そのまま(水・ガラスなど透ける物は透け方だけ残す)
                int alpha = palette[i] >>> 24;
                b.palette[i] = (alpha < 255 && !names[i].contains("glass") ? (Math.max(alpha, 0xb0) << 24) : 0xff000000) | 0xffffff;
            } else {
                int tex = procedural[i];
                for (int k = 0; k < 3; k++) {
                    int t = (tex >> (k == 0 ? 0 : k == 1 ? 8 : 16)) & 255;
                    keys[k] = "app:" + t;
                    if (!tiles.containsKey(keys[k])) {
                        int tx = (t % Atlas.COLS) * TILE, ty = (t / Atlas.COLS % Atlas.ROWS) * TILE;
                        tiles.put(keys[k], Bitmap.createBitmap(fallback, tx, ty, TILE, TILE));
                    }
                }
            }
            order.add(keys[0] + "\n" + keys[1] + "\n" + keys[2]);
        }
        List<String> keyList = new ArrayList<>(tiles.keySet());
        b.cols = 32;
        b.rows = Math.max(1, (keyList.size() + b.cols - 1) / b.cols);
        b.atlas = Bitmap.createBitmap(b.cols * TILE, b.rows * TILE, Bitmap.Config.ARGB_8888);
        android.graphics.Canvas canvas = new android.graphics.Canvas(b.atlas);
        for (int i = 0; i < keyList.size(); i++) {
            canvas.drawBitmap(tiles.get(keyList.get(i)), (i % b.cols) * TILE, (i / b.cols) * TILE, null);
        }
        for (int i = 1; i < n; i++) {
            String[] k = order.get(i - 1).split("\n");
            b.up[i] = keyList.indexOf(k[0]);
            b.side[i] = keyList.indexOf(k[1]);
            b.down[i] = keyList.indexOf(k[2]);
        }
        return b;
    }
}
