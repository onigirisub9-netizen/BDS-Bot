package jp.bdsbot.app;

import android.graphics.Bitmap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

// mob の形と絵を、Minecraft 本体と同じ構造で読む:
//   entity/*.entity.json(identifier → 形の名前・絵の場所)→ models(mobs.json・models/entity/*.geo.json)→ textures/entity/…
// 形は 1.8 の書き方(geometry.名前[:親の名前])と 1.12 以降の書き方(minecraft:geometry)の両方。骨の回転・親の骨・箱の UV / 面ごとの UV。
// 動き(歩く手足)は付けず、止まった姿勢で描く
final class EntityModels {
    static final int FLOATS = Mesher.FLOATS;

    static final class Model {
        float[] vertices;   // 形の中の座標(ブロック単位、足もと 0、前は -Z)・UV・色(明るさ)
        Bitmap texture;
        int glTexture;      // 描く側が作る
    }

    private final ResourcePack pack;
    private final Map<String, JSONObject> defs = new HashMap<>();      // minecraft:zombie → description
    private final Map<String, JSONObject> geometries = new HashMap<>(); // geometry.zombie.v1.8 → { texW, texH, bones, parent }
    private final Map<String, Model> cache = new HashMap<>();

    EntityModels(ResourcePack pack) {
        this.pack = pack;
        for (String p : pack.packList()) {
            Map<String, byte[]> ent = pack.archiveOf(p, "entity");
            if (ent != null) for (byte[] b : ent.values()) {
                JSONObject j = ResourcePack.parse(b);
                JSONObject ce = j == null ? null : j.optJSONObject("minecraft:client_entity");
                JSONObject d = ce == null ? null : ce.optJSONObject("description");
                if (d != null && d.has("identifier")) defs.put(d.optString("identifier"), d);
            }
            for (String dir : new String[] {"models", "models/entity", "models/mobs"}) {
                Map<String, byte[]> files = pack.archiveOf(p, dir);
                if (files != null) for (byte[] b : files.values()) addGeometries(ResourcePack.parse(b));
            }
        }
    }

    // 画面(GL)が作り直されたら、絵の番号は使えなくなる
    synchronized void resetGl() {
        for (Model m : cache.values()) if (m != null) m.glTexture = 0;
    }

    int definitionCount() {
        return defs.size();
    }

    private void addGeometries(JSONObject file) {
        if (file == null) return;
        // 1.12 以降: "minecraft:geometry": [{ description: { identifier, texture_width, texture_height }, bones }]
        JSONArray list = file.optJSONArray("minecraft:geometry");
        if (list != null) {
            for (int i = 0; i < list.length(); i++) {
                JSONObject g = list.optJSONObject(i);
                JSONObject d = g == null ? null : g.optJSONObject("description");
                if (d == null) continue;
                JSONObject e = new JSONObject();
                try {
                    e.put("texW", d.optInt("texture_width", 64));
                    e.put("texH", d.optInt("texture_height", 64));
                    e.put("bones", g.optJSONArray("bones"));
                    geometries.put(d.optString("identifier"), e);
                } catch (Exception ignored) {
                }
            }
            return;
        }
        // 1.8: "geometry.名前" または "geometry.名前:geometry.親"
        for (java.util.Iterator<String> it = file.keys(); it.hasNext(); ) {
            String key = it.next();
            if (!key.startsWith("geometry.")) continue;
            JSONObject g = file.optJSONObject(key);
            if (g == null) continue;
            String name = key, parent = null;
            int colon = key.indexOf(':');
            if (colon > 0) { name = key.substring(0, colon); parent = key.substring(colon + 1); }
            JSONObject e = new JSONObject();
            try {
                e.put("texW", g.optInt("texturewidth", 64));
                e.put("texH", g.optInt("textureheight", 32));
                if (g.has("bones")) e.put("bones", g.optJSONArray("bones"));
                if (parent != null) e.put("parent", parent);
                if (g.has("texturewidth")) e.put("hasTex", true);
                geometries.put(name, e);
            } catch (Exception ignored) {
            }
        }
    }

    // 親の骨を受け継いで、名前の同じ骨は子のほうにする
    private List<JSONObject> bones(String name, int depth, int[] tex) {
        JSONObject g = geometries.get(name);
        List<JSONObject> out = new ArrayList<>();
        if (g == null || depth > 8) return out;
        if (g.has("parent")) out.addAll(bones(g.optString("parent"), depth + 1, tex));
        if (!g.has("parent") || g.optBoolean("hasTex")) { tex[0] = g.optInt("texW", 64); tex[1] = g.optInt("texH", 32); }
        JSONArray own = g.optJSONArray("bones");
        if (own != null) for (int i = 0; i < own.length(); i++) {
            JSONObject b = own.optJSONObject(i);
            if (b == null) continue;
            for (int k = 0; k < out.size(); k++) if (out.get(k).optString("name").equals(b.optString("name"))) { out.remove(k); break; }
            out.add(b);
        }
        return out;
    }

    // identifier(minecraft:zombie)→ 形と絵(なければ null)
    synchronized Model get(String identifier) {
        if (cache.containsKey(identifier)) return cache.get(identifier);
        Model m = null;
        try {
            m = build(identifier);
        } catch (Exception ignored) {
        }
        cache.put(identifier, m);
        return m;
    }

    private static String first(JSONObject o, String prefer) {
        if (o == null) return null;
        if (o.has(prefer)) return o.optString(prefer);
        java.util.Iterator<String> it = o.keys();
        return it.hasNext() ? o.optString(it.next()) : null;
    }

    private Model build(String identifier) {
        JSONObject d = defs.get(identifier);
        if (d == null) return null;
        String geo = first(d.optJSONObject("geometry"), "default");
        String texPath = first(d.optJSONObject("textures"), "default");
        if (geo == null || texPath == null) return null;
        Bitmap tex = pack.image(texPath);
        if (tex == null) return null;
        int[] texSize = {64, 32};
        List<JSONObject> bones = bones(geo, 0, texSize);
        if (bones.isEmpty()) return null;
        // 絵の大きさは、実際の絵の大きさに合わせる(形の書いている大きさの倍数のことがある)
        float texW = texSize[0], texH = texSize[1];

        Map<String, JSONObject> byName = new HashMap<>();
        for (JSONObject b : bones) byName.put(b.optString("name"), b);
        List<Float> v = new ArrayList<>();
        for (JSONObject b : bones) {
            if (b.optBoolean("neverRender")) continue;
            JSONArray cubes = b.optJSONArray("cubes");
            if (cubes == null) continue;
            float[] boneMatrix = boneMatrix(b, byName, 0);
            boolean boneMirror = b.optBoolean("mirror");
            for (int i = 0; i < cubes.length(); i++) {
                JSONObject c = cubes.optJSONObject(i);
                if (c == null) continue;
                addCube(v, c, boneMatrix, texW, texH, c.optBoolean("mirror", boneMirror));
            }
        }
        if (v.isEmpty()) return null;
        Model m = new Model();
        m.vertices = new float[v.size()];
        for (int i = 0; i < m.vertices.length; i++) m.vertices[i] = v.get(i);
        m.texture = tex;
        return m;
    }

    // 骨の変換(親から順に: 支点で回す)。単位はピクセル(1/16 ブロック)
    private float[] boneMatrix(JSONObject b, Map<String, JSONObject> byName, int depth) {
        float[] m = new float[16];
        android.opengl.Matrix.setIdentityM(m, 0);
        if (depth < 16 && b.has("parent") && byName.containsKey(b.optString("parent"))) {
            m = boneMatrix(byName.get(b.optString("parent")), byName, depth + 1);
        }
        JSONArray rot = b.optJSONArray("rotation");
        if (rot == null) rot = b.optJSONArray("bind_pose_rotation");
        JSONArray piv = b.optJSONArray("pivot");
        return rotateAround(m, piv, rot);
    }

    private static float[] rotateAround(float[] m, JSONArray piv, JSONArray rot) {
        if (rot == null || (rot.optDouble(0) == 0 && rot.optDouble(1) == 0 && rot.optDouble(2) == 0)) return m;
        float px = piv == null ? 0 : (float) piv.optDouble(0), py = piv == null ? 0 : (float) piv.optDouble(1), pz = piv == null ? 0 : (float) piv.optDouble(2);
        float[] out = m.clone();
        android.opengl.Matrix.translateM(out, 0, px, py, pz);
        // (Bedrock の形は x の向きが逆なので、y・z の回りは向きを逆にする)
        android.opengl.Matrix.rotateM(out, 0, (float) rot.optDouble(2), 0, 0, 1);
        android.opengl.Matrix.rotateM(out, 0, -(float) rot.optDouble(1), 0, 1, 0);
        android.opengl.Matrix.rotateM(out, 0, -(float) rot.optDouble(0), 1, 0, 0);
        android.opengl.Matrix.translateM(out, 0, -px, -py, -pz);
        return out;
    }

    // 箱 1つ → 6面(UV は箱の書き方か、面ごとの書き方)
    private void addCube(List<Float> v, JSONObject c, float[] boneMatrix, float texW, float texH, boolean mirror) {
        JSONArray o = c.optJSONArray("origin"), s = c.optJSONArray("size");
        if (o == null || s == null) return;
        float inflate = (float) c.optDouble("inflate", 0);
        float x0 = (float) o.optDouble(0) - inflate, y0 = (float) o.optDouble(1) - inflate, z0 = (float) o.optDouble(2) - inflate;
        float w = (float) s.optDouble(0), h = (float) s.optDouble(1), d = (float) s.optDouble(2);
        float x1 = x0 + w + inflate * 2, y1 = y0 + h + inflate * 2, z1 = z0 + d + inflate * 2;
        float[] m = rotateAround(boneMatrix, c.optJSONArray("pivot"), c.optJSONArray("rotation"));

        // 面ごとの UV の場所 [u, v, 幅, 高さ](ピクセル)
        Object uv = c.opt("uv");
        float[][] faceUv = new float[6][]; // 上・下・北(前)・南(後ろ)・東・西
        String[] names = {"up", "down", "north", "south", "east", "west"};
        if (uv instanceof JSONArray) {
            float u = (float) ((JSONArray) uv).optDouble(0), t = (float) ((JSONArray) uv).optDouble(1);
            float W = (float) Math.floor(w), H = (float) Math.floor(h), D = (float) Math.floor(d);
            faceUv[0] = new float[] {u + D, t, W, D};
            faceUv[1] = new float[] {u + D + W, t, W, D};
            faceUv[2] = new float[] {u + D, t + D, W, H};
            faceUv[3] = new float[] {u + D + W + D, t + D, W, H};
            faceUv[4] = new float[] {u, t + D, D, H};
            faceUv[5] = new float[] {u + D + W, t + D, D, H};
            if (mirror) { float[] tmp = faceUv[4]; faceUv[4] = faceUv[5]; faceUv[5] = tmp; }
        } else if (uv instanceof JSONObject) {
            for (int i = 0; i < 6; i++) {
                JSONObject f = ((JSONObject) uv).optJSONObject(names[i]);
                if (f == null) continue;
                JSONArray a = f.optJSONArray("uv"), b = f.optJSONArray("uv_size");
                if (a == null || b == null) continue;
                faceUv[i] = new float[] {(float) a.optDouble(0), (float) a.optDouble(1), (float) b.optDouble(0), (float) b.optDouble(1)};
            }
        } else {
            return;
        }
        // 面の4つの角(外から見て反時計回り)。uv は左上 → 左下 → 右下 → 右上 の順に当てる
        float[][][] corners = {
            {{x0, y1, z0}, {x0, y1, z1}, {x1, y1, z1}, {x1, y1, z0}}, // 上
            {{x0, y0, z1}, {x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}}, // 下
            {{x1, y1, z0}, {x1, y0, z0}, {x0, y0, z0}, {x0, y1, z0}}, // 北(前)
            {{x0, y1, z1}, {x0, y0, z1}, {x1, y0, z1}, {x1, y1, z1}}, // 南(後ろ)
            {{x1, y1, z1}, {x1, y0, z1}, {x1, y0, z0}, {x1, y1, z0}}, // 東
            {{x0, y1, z0}, {x0, y0, z0}, {x0, y0, z1}, {x0, y1, z1}}  // 西
        };
        float[] shade = {1f, 0.5f, 0.8f, 0.8f, 0.65f, 0.65f};
        int[] order = {0, 1, 2, 0, 2, 3};
        float[] in = new float[4], out = new float[4];
        for (int f = 0; f < 6; f++) {
            if (faceUv[f] == null) continue;
            float u0 = faceUv[f][0] / texW, v0 = faceUv[f][1] / texH, u1 = (faceUv[f][0] + faceUv[f][2]) / texW, v1 = (faceUv[f][1] + faceUv[f][3]) / texH;
            float[][] uvs = {{u0, v0}, {u0, v1}, {u1, v1}, {u1, v0}};
            for (int k : order) {
                float[] p = corners[f][k];
                in[0] = p[0]; in[1] = p[1]; in[2] = p[2]; in[3] = 1;
                android.opengl.Matrix.multiplyMV(out, 0, m, 0, in, 0);
                // ピクセル → ブロック。Bedrock の形は x が逆向き
                v.add(-out[0] / 16f); v.add(out[1] / 16f); v.add(out[2] / 16f);
                v.add(uvs[k][0]); v.add(uvs[k][1]);
                v.add(shade[f]); v.add(shade[f]); v.add(shade[f]); v.add(1f);
            }
        }
    }
}
