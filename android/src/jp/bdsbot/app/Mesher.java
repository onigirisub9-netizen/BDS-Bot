package jp.bdsbot.app;

// ブロック → 3D の三角形(C++: android/native/mesher.cpp → libbotview.so)
final class Mesher {
    static final int FLOATS = 9; // 1頂点: x, y, z, u, v, r, g, b, a

    static {
        System.loadLibrary("botview");
    }

    // blocks: 色の番号の並び(x → z → y。0 = 空気)、palette: 番号 → かける色 0xAARRGGBB、
    // up / side / down: 番号 → 面ごとの絵の番号(アトラスの左上から横に数える)、flags: 番号 → 形(1 = X 形の植物)、cols × rows: アトラスの枚数
    // 返すのは [不透明な頂点の数, 頂点…](不透明な面が先、透ける面が後)
    static native float[] build(byte[] blocks, int sx, int sy, int sz, int[] palette, int[] up, int[] side, int[] down, int[] flags, int cols, int rows);

    private Mesher() {}
}
