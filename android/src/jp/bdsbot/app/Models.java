package jp.bdsbot.app;

// プレイヤー・mob の形(頭・体・腕・足などの箱)。単位は Minecraft と同じ 1/16 ブロック、足もとの真ん中が 0、前は +Z
// 向き(yaw)に合わせて回し、相手の高さに合わせて大きさを変える。頂点は Mesher と同じ 9つの数(模様は使わない)
final class Models {
    static final int FLOATS = Mesher.FLOATS;
    // 1つの箱 = 6面 × 6頂点
    static final int BOX_FLOATS = 36 * FLOATS;

    // 箱: x0 y0 z0 x1 y1 z1 色
    private static float[] b(float x0, float y0, float z0, float x1, float y1, float z1, int rgb) {
        return new float[] {x0, y0, z0, x1, y1, z1, rgb};
    }

    // ---------- 形 ----------

    // 人の形(頭 8・体 8×12×4・腕 4×12×4・足 4×12×4)。thin なら腕と足が細い(スケルトン)
    private static float[][] humanoid(int skin, int shirt, int pants, int eye, boolean thin, boolean robe) {
        float l = thin ? 1 : 2; // 腕・足の太さの半分
        return new float[][] {
            b(-2 - l, 0, -l, -2 + l, 12, l, pants), b(2 - l, 0, -l, 2 + l, 12, l, pants),           // 足
            robe ? b(-4, 2, -3, 4, 24, 3, shirt) : b(-4, 12, -2, 4, 24, 2, shirt),                   // 体(ローブは長い)
            b(-6 - l, 12, -l, -6 + l, 24, l, thin ? skin : shirt), b(6 - l, 12, -l, 6 + l, 24, l, thin ? skin : shirt), // 腕
            b(-4, 24, -4, 4, 32, 4, skin),                                                           // 頭
            b(-3, 28, 4, -1, 29.5f, 4.3f, eye), b(1, 28, 4, 3, 29.5f, 4.3f, eye)                     // 目
        };
    }

    // 四つ足(体・頭・足 4本)
    private static float[][] quadruped(int body, int head, int legs, float legH, float bodyW, float bodyH, float bodyL, float headS) {
        float bw = bodyW / 2, bl = bodyL / 2, hs = headS / 2;
        float lx = bw - 2, lz = bl - 2;
        return new float[][] {
            b(-lx - 2, 0, -lz - 2, -lx + 2, legH, -lz + 2, legs), b(lx - 2, 0, -lz - 2, lx + 2, legH, -lz + 2, legs),
            b(-lx - 2, 0, lz - 2, -lx + 2, legH, lz + 2, legs), b(lx - 2, 0, lz - 2, lx + 2, legH, lz + 2, legs),
            b(-bw, legH, -bl, bw, legH + bodyH, bl, body),
            b(-hs, legH + bodyH - hs, bl - 1, hs, legH + bodyH + hs, bl - 1 + headS, head),
            b(-hs + 1, legH + bodyH, bl - 1 + headS, -hs + 2.5f, legH + bodyH + 1.5f, bl - 0.7f + headS, 0xff111111),
            b(hs - 2.5f, legH + bodyH, bl - 1 + headS, hs - 1, legH + bodyH + 1.5f, bl - 0.7f + headS, 0xff111111)
        };
    }

    private static float[][] creeper() {
        int g = 0xff4caf50, d = 0xff2e7d32;
        return new float[][] {
            b(-4, 0, -6, 0, 6, -2, d), b(0, 0, -6, 4, 6, -2, d), b(-4, 0, 2, 0, 6, 6, d), b(0, 0, 2, 4, 6, 6, d),
            b(-4, 6, -2, 4, 18, 2, g), b(-4, 18, -4, 4, 26, 4, g),
            b(-3, 21, 4, -1, 23, 4.3f, 0xff111111), b(1, 21, 4, 3, 23, 4.3f, 0xff111111), b(-1, 18.5f, 4, 1, 21, 4.3f, 0xff111111)
        };
    }

    private static float[][] spider(int body) {
        float[][] parts = new float[11][];
        parts[0] = b(-5, 3, -12, 5, 11, 0, body);         // おなか
        parts[1] = b(-4, 4, 0, 4, 11, 7, body);           // 胸
        parts[2] = b(-4, 3, 7, 4, 11, 13, body);          // 頭
        for (int i = 0; i < 4; i++) {
            float z = 1 + i * 1.6f;
            parts[3 + i * 2] = b(-15, 6, z, -4, 7.5f, z + 1.2f, 0xff222222);
            parts[4 + i * 2] = b(4, 6, z, 15, 7.5f, z + 1.2f, 0xff222222);
        }
        return parts;
    }

    private static float[][] chicken() {
        return new float[][] {
            b(-1.5f, 0, -0.5f, -0.5f, 5, 0.5f, 0xffe0a020), b(0.5f, 0, -0.5f, 1.5f, 5, 0.5f, 0xffe0a020),
            b(-3, 5, -4, 3, 11, 4, 0xfff4f4f4), b(-2, 9, 3, 2, 15, 6, 0xfff4f4f4),
            b(-1, 11, 6, 1, 12.5f, 8, 0xffe0a020), b(-1, 9.5f, 6, 1, 11, 7, 0xffd83030)
        };
    }

    private static float[][] cube(float size, int color) {
        float h = size / 2;
        return new float[][] {b(-h, 0, -h, h, size, h, color)};
    }

    // 種類と名前 → 形
    static float[][] modelFor(String kind, String name) {
        String n = name == null ? "" : name.replace("minecraft:", "");
        if ("player".equals(kind)) {
            int shirt = 0xff000000 | (0x3a9fd0 ^ (n.hashCode() & 0x5f5f5f));
            return humanoid(0xffd8a07a, shirt, 0xff3a3a8a, 0xff2a2a6a, false, false);
        }
        if ("item".equals(kind)) return cube(4, 0xfff0d040);
        switch (n) {
            case "zombie": case "husk": case "zombie_villager":
                return humanoid(n.equals("husk") ? 0xffb09a6a : 0xff5a8a4a, 0xff2a8a8a, 0xff3a3a9a, 0xff111111, false, false);
            case "drowned": return humanoid(0xff5aa0a0, 0xff3a7a6a, 0xff4a6a5a, 0xff9ff0ff, false, false);
            case "skeleton": case "stray": case "wither_skeleton":
                return humanoid(n.equals("wither_skeleton") ? 0xff2a2a2a : 0xffd8d8d0, n.equals("stray") ? 0xff7a9aa0 : 0xffc8c8c0, 0xffb8b8b0, 0xff222222, true, false);
            case "creeper": return creeper();
            case "spider": return spider(0xff3a332e);
            case "cave_spider": return spider(0xff1f4a5a);
            case "enderman": {
                float[][] m = humanoid(0xff1a1a1a, 0xff1a1a1a, 0xff1a1a1a, 0xffd070ff, true, false);
                for (float[] p : m) { if (p[1] < 24) { p[1] *= 1.6f; p[4] *= 1.6f; } else { p[1] += 14.4f; p[4] += 14.4f; } }
                return m;
            }
            case "villager": case "villager_v2": case "wandering_trader":
                return humanoid(0xffc89a74, 0xff7a5232, 0xff5a3a22, 0xff2a6a2a, false, true);
            case "witch": return humanoid(0xffc89a74, 0xff4a2a6a, 0xff3a2a4a, 0xff2a6a2a, false, true);
            case "pillager": case "vindicator": case "evoker": case "illusioner":
                return humanoid(0xff9a9a90, 0xff3a3a3a, 0xff2a2a2a, 0xff222222, false, n.equals("evoker"));
            case "piglin": case "zombie_pigman": case "zombified_piglin": case "piglin_brute":
                return humanoid(0xffe8a0a0, 0xff7a5a2a, 0xff5a4a2a, 0xff111111, false, false);
            case "iron_golem": return humanoid(0xffc8c4bc, 0xffb8b4ac, 0xffa8a49c, 0xffa02020, false, false);
            case "snow_golem": return humanoid(0xfff4f4f4, 0xfff4f4f4, 0xfff4f4f4, 0xff111111, false, false);
            case "cow": case "mooshroom": return quadruped(n.equals("cow") ? 0xff4a3626 : 0xffa02a2a, 0xff5a4636, 0xff3a2a1e, 12, 12, 10, 18, 8);
            case "pig": return quadruped(0xfff0a5a2, 0xfff0a5a2, 0xffe08f8c, 6, 10, 8, 16, 8);
            case "sheep": return quadruped(0xffe8e8e8, 0xffd8c0a8, 0xffd8c0a8, 12, 12, 10, 16, 7);
            case "wolf": return quadruped(0xffc8c8c8, 0xffd0d0d0, 0xffb8b8b8, 8, 6, 6, 14, 6);
            case "cat": case "ocelot": return quadruped(0xffe0a040, 0xffe0a040, 0xffd09030, 6, 4, 5, 14, 5);
            case "fox": return quadruped(0xffe06a20, 0xffe06a20, 0xff3a2a1e, 6, 6, 6, 12, 6);
            case "horse": case "donkey": case "mule": case "skeleton_horse": case "zombie_horse":
                return quadruped(0xff8a5a2a, 0xff8a5a2a, 0xff6a4a22, 16, 10, 10, 22, 7);
            case "goat": return quadruped(0xffe0dccc, 0xffe0dccc, 0xffc8c4b4, 10, 8, 9, 14, 6);
            case "llama": case "trader_llama": return quadruped(0xffd8c8a0, 0xffd8c8a0, 0xffc8b890, 14, 10, 10, 16, 6);
            case "polar_bear": return quadruped(0xfff0f0f0, 0xfff0f0f0, 0xffe0e0e0, 12, 14, 14, 24, 9);
            case "panda": return quadruped(0xfff0f0f0, 0xfff0f0f0, 0xff1a1a1a, 9, 16, 14, 24, 10);
            case "rabbit": return quadruped(0xffb08a60, 0xffb08a60, 0xffa07a50, 2, 5, 4, 7, 4);
            case "chicken": return chicken();
            case "slime": return cube(16, 0xff6abf5a);
            case "magma_cube": return cube(16, 0xff8a2a1a);
            case "bat": return cube(5, 0xff3a2a1e);
            case "squid": case "glow_squid": return cube(12, n.equals("squid") ? 0xff2a3a6a : 0xff2aa0a0);
            case "cod": case "salmon": case "tropicalfish": case "pufferfish": return cube(5, 0xffd07a5a);
            default:
                break;
        }
        int color = "hostile".equals(kind) ? 0xff9b3bff : "animal".equals(kind) ? 0xffffd27a : 0xff5ad1ff;
        return cube(14, color);
    }

    // 形を頂点にして out[n…] に書き足す。足もと (x, y, z)・向き yawDeg・高さ h(形の高さに合わせて大きさを変える)
    static int build(float[] out, int n, float[][] model, float x, float y, float z, float yawDeg, float h) {
        float top = 0;
        for (float[] p : model) top = Math.max(top, p[4]);
        float scale = top > 0 ? h / top : 1f / 16f;
        double r = Math.toRadians(yawDeg);
        float cos = (float) Math.cos(r), sin = (float) Math.sin(r);
        for (float[] p : model) {
            // 8つの角(回す前)
            float[][] c = new float[8][3];
            for (int i = 0; i < 8; i++) {
                float mx = ((i & 1) == 0 ? p[0] : p[3]) * scale;
                float my = ((i & 2) == 0 ? p[1] : p[4]) * scale;
                float mz = ((i & 4) == 0 ? p[2] : p[5]) * scale;
                c[i][0] = x + mx * cos - mz * sin;
                c[i][1] = y + my;
                c[i][2] = z + mx * sin + mz * cos;
            }
            int rgb = (int) p[6];
            float cr = ((rgb >> 16) & 255) / 255f, cg = ((rgb >> 8) & 255) / 255f, cb = (rgb & 255) / 255f;
            // 面: 角の番号(外から見て反時計回り)と明るさ。i = x | y<<1 | z<<2
            int[][] faces = {{2, 6, 7, 3}, {0, 1, 5, 4}, {1, 3, 7, 5}, {0, 4, 6, 2}, {4, 5, 7, 6}, {0, 2, 3, 1}};
            float[] shade = {1f, 0.5f, 0.8f, 0.8f, 0.65f, 0.65f};
            int[] order = {0, 1, 2, 0, 2, 3};
            for (int f = 0; f < 6; f++) {
                for (int k : order) {
                    float[] v = c[faces[f][k]];
                    out[n++] = v[0]; out[n++] = v[1]; out[n++] = v[2];
                    out[n++] = 0; out[n++] = 0;
                    out[n++] = cr * shade[f]; out[n++] = cg * shade[f]; out[n++] = cb * shade[f]; out[n++] = 1f;
                }
            }
        }
        return n;
    }

    static int floatsFor(float[][] model) {
        return model.length * BOX_FLOATS;
    }

    private Models() {}
}
