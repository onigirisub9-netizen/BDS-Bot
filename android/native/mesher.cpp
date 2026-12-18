// ============================================================
// bot のまわりのブロック → 3D の三角形(視点・操作の画面で描く)
//
// blocks:   色の番号の並び(x → z → y の順。0 = 空気)
// palette:  番号 → かける色(0xAARRGGBB。AA < 255 は透ける: 水・ガラス)
// up / side / down: 番号 → 面ごとの絵の番号(アトラスの左上から横に数える。cols × rows 枚)
// flags:    番号 → bit0: 形(1 = X 形の植物。となりを隠さない・陰を付けない・両面)、bit1〜4: 発光の強さ(0〜15。torch・lava など)
//
// cols / rows: アトラスの絵の枚数(横・縦)
// 明るさ: 読み込んだ範囲の中だけで簡易に計算する(Minecraft と同じ、空からの光・発光ブロックからの光を0〜15で広げ、
// 2^(-(15-L)/3) で実際の明るさにする)。範囲の外には伝わらないので、端はその分暗めになる(表示だけなので十分)。
// 返す float の並び: [不透明な頂点の数, 頂点…]。頂点は 9つの数(x, y, z, u, v, r, g, b, a)。
// 不透明な面を先に、透ける面を後に並べる(透ける面は後から重ねて描く)。
// 見えている面(となりが空気・透ける物)だけを作る。面の向きの明るさと、角の陰(アンビエントオクルージョン)を付ける。
// 標準ライブラリを使わない(libc++ なしで動くように)
//
// 面の間引き・陰の核は buildMesh(JNI を使わない純粋な関数。test/mesher.cpp で g++ で確かめる)。
// JNI の口は、Java の配列を取り出して buildMesh を呼ぶだけ。
// ============================================================

#include <stdlib.h>

namespace meshcore {

const float INSET = 0.5f / 16.0f;  // 隣の絵がにじまないように、少し内側を使う
const int FLOATS = 9;

struct Face {
  int n[3];        // 外向き
  int kind;        // 0 上・1 横・2 下(模様を選ぶ)
  float shade;     // 向きの明るさ
  int c[4][3];     // 4つの角(ブロックの中の 0/1)
  float uv[4][2];  // 角ごとの模様の位置(v = 0 が上)
};

const Face FACES[6] = {
  { {0, 1, 0}, 0, 1.00f, {{0, 1, 0}, {0, 1, 1}, {1, 1, 1}, {1, 1, 0}}, {{0, 0}, {0, 1}, {1, 1}, {1, 0}} },   // 上
  { {0, -1, 0}, 2, 0.50f, {{0, 0, 0}, {1, 0, 0}, {1, 0, 1}, {0, 0, 1}}, {{0, 0}, {1, 0}, {1, 1}, {0, 1}} },  // 下
  { {1, 0, 0}, 1, 0.80f, {{1, 0, 0}, {1, 1, 0}, {1, 1, 1}, {1, 0, 1}}, {{1, 1}, {1, 0}, {0, 0}, {0, 1}} },   // 東
  { {-1, 0, 0}, 1, 0.80f, {{0, 0, 0}, {0, 0, 1}, {0, 1, 1}, {0, 1, 0}}, {{0, 1}, {1, 1}, {1, 0}, {0, 0}} },  // 西
  { {0, 0, 1}, 1, 0.65f, {{0, 0, 1}, {1, 0, 1}, {1, 1, 1}, {0, 1, 1}}, {{0, 1}, {1, 1}, {1, 0}, {0, 0}} },   // 南
  { {0, 0, -1}, 1, 0.65f, {{0, 0, 0}, {0, 1, 0}, {1, 1, 0}, {1, 0, 0}}, {{1, 1}, {1, 0}, {0, 0}, {0, 1}} }   // 北
};
const float AO[4] = {1.0f, 0.80f, 0.64f, 0.50f};

struct Grid {
  const unsigned char* b;
  int sx, sy, sz;
  const unsigned* pal;
  const int* flags;
  int palSize;
  int at(int x, int y, int z) const {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return -1;
    return b[(y * sz + z) * sx + x];
  }
  unsigned color(int i) const { return i > 0 && i < palSize ? pal[i] : 0u; }
  bool cross(int i) const { return i > 0 && i < palSize && (flags[i] & 1); }
  int light(int i) const { return i > 0 && i < palSize ? (flags[i] >> 1) & 0xF : 0; }
  // 光をさえぎる(陰を作る)ブロックか: 透けない物
  bool opaque(int x, int y, int z) const {
    const int i = at(x, y, z);
    if (i <= 0) return false;
    const unsigned c = color(i);
    return c && (c >> 24) == 255 && !cross(i);
  }
};

inline bool clearColor(unsigned c) { return (c >> 24) < 255; }

// 1つの面の4つの角の陰(0〜3)
void cornerAo(const Grid& g, int x, int y, int z, const Face& f, int out[4]) {
  // 面の外側の段で、角に向かう2つのとなりと、ななめ
  int axisN = f.n[0] ? 0 : f.n[1] ? 1 : 2;
  int a = (axisN + 1) % 3, b = (axisN + 2) % 3;
  int base[3] = {x + f.n[0], y + f.n[1], z + f.n[2]};
  for (int k = 0; k < 4; k++) {
    int da = f.c[k][a] ? 1 : -1, db = f.c[k][b] ? 1 : -1;
    int p1[3] = {base[0], base[1], base[2]}; p1[a] += da;
    int p2[3] = {base[0], base[1], base[2]}; p2[b] += db;
    int p3[3] = {base[0], base[1], base[2]}; p3[a] += da; p3[b] += db;
    const bool s1 = g.opaque(p1[0], p1[1], p1[2]), s2 = g.opaque(p2[0], p2[1], p2[2]), cr = g.opaque(p3[0], p3[1], p3[2]);
    out[k] = s1 && s2 ? 3 : (int)s1 + (int)s2 + (int)cr;
  }
}

// X 形(植物): ブロックの対角線に2枚、表と裏(4枚の面)
const float CROSS[4][4][3] = {
  {{0.15f, 0, 0.15f}, {0.85f, 0, 0.85f}, {0.85f, 1, 0.85f}, {0.15f, 1, 0.15f}},
  {{0.85f, 0, 0.85f}, {0.15f, 0, 0.15f}, {0.15f, 1, 0.15f}, {0.85f, 1, 0.85f}},
  {{0.15f, 0, 0.85f}, {0.85f, 0, 0.15f}, {0.85f, 1, 0.15f}, {0.15f, 1, 0.85f}},
  {{0.85f, 0, 0.15f}, {0.15f, 0, 0.85f}, {0.15f, 1, 0.85f}, {0.85f, 1, 0.15f}}
};
const float CROSS_UV[4][2] = {{0, 1}, {1, 1}, {1, 0}, {0, 0}};

// 明るさ 0〜15 → 実際の明るさ(Minecraft と同じ 2^(-(15-L)/3)。あらかじめ計算した表)
const float BRIGHT[16] = {
  0.03125f, 0.039374f, 0.0496f, 0.0625f, 0.078748f, 0.099213f, 0.125f, 0.15749f,
  0.19843f, 0.25f, 0.3150f, 0.3969f, 0.5f, 0.6300f, 0.7937f, 1.0f
};

// 明るさを広げるための、いっぱいになったら諦める簡単なキュー(malloc した int 配列を使う)
struct LightQ {
  int* buf; long cap, head, tail;
  bool push(int v) {
    const long nt = (tail + 1) % cap;
    if (nt == head) return false;  // いっぱい(表示だけなので諦めてよい)
    buf[tail] = v; tail = nt; return true;
  }
  bool pop(int* v) {
    if (head == tail) return false;
    *v = buf[head]; head = (head + 1) % cap; return true;
  }
};

// 空からの光・発光ブロックからの光を、読み込んだ範囲の中だけで広げる(BFS)。
// sky / blk はあらかじめ sx*sy*sz 個ぶん確保しておく(呼び出し側が確保・解放)。
// メモリが足りないときは sky を 15(フルブライト = 今までと同じ見た目)で埋めて諦める。
void computeLight(const Grid& g, unsigned char* sky, unsigned char* blk) {
  const int sx = g.sx, sy = g.sy, sz = g.sz;
  const long n = (long)sx * sy * sz;
  for (long i = 0; i < n; i++) { sky[i] = 0; blk[i] = 0; }
  long want = n * 6 + 64;
  const long cap = want > 2000000L ? 2000000L : want;
  int* buf = (int*)malloc(sizeof(int) * cap);
  if (!buf) { for (long i = 0; i < n; i++) sky[i] = 15; return; }
  LightQ q = {buf, cap, 0, 0};

  // 発光ブロック(torch・lava など): その場に強さをそのまま置く
  for (int y = 0; y < sy; y++) for (int z = 0; z < sz; z++) for (int x = 0; x < sx; x++) {
    const long idx = ((long)y * sz + z) * sx + x;
    const int lv = g.light(g.b[idx]);
    if (lv > 0) blk[idx] = (unsigned char)lv;
  }
  // 空からの光: 各列、上から下に、不透明なブロックに当たるまで 15
  for (int x = 0; x < sx; x++) for (int z = 0; z < sz; z++) {
    for (int y = sy - 1; y >= 0; y--) {
      if (g.opaque(x, y, z)) break;
      sky[((long)y * sz + z) * sx + x] = 15;
    }
  }
  // 種をキューに入れる
  for (long i = 0; i < n; i++) if (sky[i] || blk[i]) if (!q.push((int)i)) break;

  static const int DX[6] = {1, -1, 0, 0, 0, 0}, DY[6] = {0, 0, 1, -1, 0, 0}, DZ[6] = {0, 0, 0, 0, 1, -1};
  int cur;
  while (q.pop(&cur)) {
    const int x = cur % sx, rest = cur / sx, z = rest % sz, y = rest / sz;
    const unsigned char s0 = sky[cur], b0 = blk[cur];
    for (int d = 0; d < 6; d++) {
      const int nx = x + DX[d], ny = y + DY[d], nz = z + DZ[d];
      if (nx < 0 || ny < 0 || nz < 0 || nx >= sx || ny >= sy || nz >= sz) continue;
      if (g.opaque(nx, ny, nz)) continue;
      const long nidx = ((long)ny * sz + nz) * sx + nx;
      // 空の光は真下へはそのまま伝わる(d==3 が下向き)。それ以外・block light は1減る
      const int ns = (d == 3 && s0 == 15) ? 15 : s0 - 1;
      if (ns > (int)sky[nidx] && ns > 0) { sky[nidx] = (unsigned char)ns; q.push(nidx); }
      const int nb = b0 - 1;
      if (nb > (int)blk[nidx] && nb > 0) { blk[nidx] = (unsigned char)nb; q.push(nidx); }
    }
  }
  free(buf);
}

// 面の間引き・陰の核(JNI を使わない)。malloc した float 配列を返す(頂点 × 9)。
// *outVerts = 頂点の数、*outOpaqueVerts = 不透明な頂点の数(透ける面より前にある)。
// out が null(ブロックなし・メモリ不足)のときは *outVerts = 0。
float* buildMesh(const Grid& g, const int* texUp, const int* texSide, const int* texDown,
                 int cols, int rows, unsigned long* outVerts, unsigned long* outOpaqueVerts) {
  const int sx = g.sx, sy = g.sy, sz = g.sz;
  const long voxelN = (long)sx * sy * sz;
  unsigned char* sky = (unsigned char*)malloc(voxelN);
  unsigned char* blk = (unsigned char*)malloc(voxelN);
  if (sky && blk) computeLight(g, sky, blk);
  else if (sky) for (long i = 0; i < voxelN; i++) sky[i] = 15;  // メモリ不足: 今までと同じフルブライトで諦める
  // このマスの明るさ(0〜1)。範囲の外や、メモリが確保できなかったときはフルブライト
  auto worldLight = [&](int lx, int ly, int lz) -> float {
    if (!sky || lx < 0 || ly < 0 || lz < 0 || lx >= sx || ly >= sy || lz >= sz) return 1.0f;
    const long idx = ((long)ly * sz + lz) * sx + lx;
    const float skyB = BRIGHT[sky[idx]];
    const float blkB = blk ? BRIGHT[blk[idx]] : 0.0f;
    return skyB > blkB ? skyB : blkB;
  };
  const float du = 1.0f / cols, dv = 1.0f / rows;
  auto tileUv = [&](int t, float u, float v, float* o) {
    const float u0 = (float)(t % cols) / cols, v0 = (float)(t / cols % rows) / rows;
    o[0] = u0 + (INSET + u * (1 - 2 * INSET)) * du;
    o[1] = v0 + (INSET + v * (1 - 2 * INSET)) * dv;
  };

  // 1回目: 面の数を数える 2回目: 不透明を先に 3回目: 透ける面を後に
  unsigned long opaqueFaces = 0, clearFaces = 0;
  float* out = nullptr;
  unsigned long n = 0;
  for (int pass = 0; pass < 3; pass++) {
    for (int y = 0; y < sy; y++) {
      for (int z = 0; z < sz; z++) {
        for (int x = 0; x < sx; x++) {
          const int i = g.at(x, y, z);
          if (i <= 0) continue;
          const unsigned c = g.color(i);
          if (!c) continue;
          const bool clear = clearColor(c);
          if (pass == 1 && clear) continue;
          if (pass == 2 && !clear) continue;
          const float r = ((c >> 16) & 255) / 255.0f, gr = ((c >> 8) & 255) / 255.0f, b = (c & 255) / 255.0f;
          const float a = clear ? ((c >> 24) & 255) / 255.0f : 1.0f;
          if (g.cross(i)) {
            if (pass == 0) { if (clear) clearFaces += 4; else opaqueFaces += 4; continue; }
            static const int ORDER[6] = {0, 1, 2, 0, 2, 3};
            const float wl = 0.9f * worldLight(x, y, z);
            for (int q = 0; q < 4; q++) {
              for (int k = 0; k < 6; k++) {
                const int v = ORDER[k];
                float* o = out + n * FLOATS;
                o[0] = x + CROSS[q][v][0]; o[1] = y + CROSS[q][v][1]; o[2] = z + CROSS[q][v][2];
                tileUv(texSide[i], CROSS_UV[v][0], CROSS_UV[v][1], o + 3);
                o[5] = r * wl; o[6] = gr * wl; o[7] = b * wl; o[8] = a;
                n++;
              }
            }
            continue;
          }
          for (const Face& f : FACES) {
            const int j = g.at(x + f.n[0], y + f.n[1], z + f.n[2]);
            if (j < 0) continue;  // 範囲の外は描かない(端の壁を作らない)
            const unsigned nc = g.color(j);
            // となりが空気・植物なら見える。となりが透ける物なら、自分が透けない物のときと、ちがう透ける物のときだけ見える
            const bool visible = j == 0 || !nc || g.cross(j) || (clearColor(nc) && (!clear || j != i));
            if (!visible) continue;
            if (pass == 0) {
              if (clear) clearFaces++; else opaqueFaces++;
              continue;
            }
            const int t = f.kind == 0 ? texUp[i] : f.kind == 2 ? texDown[i] : texSide[i];
            int ao[4];
            if (clear) { ao[0] = ao[1] = ao[2] = ao[3] = 0; } else cornerAo(g, x, y, z, f, ao);
            // 陰の向きで三角形の分け方を変える(陰がななめに不自然に流れないように)
            static const int ORDER_A[6] = {0, 1, 2, 0, 2, 3};
            static const int ORDER_B[6] = {1, 2, 3, 1, 3, 0};
            const int* order = ao[0] + ao[2] > ao[1] + ao[3] ? ORDER_B : ORDER_A;
            // この面の明るさ(面の外側=見ている側で1回だけ測る、簡易版)
            const float wl = worldLight(x + f.n[0], y + f.n[1], z + f.n[2]);
            for (int k = 0; k < 6; k++) {
              const int q = order[k];
              const float light = f.shade * AO[ao[q]] * wl;
              float* o = out + n * FLOATS;
              o[0] = x + f.c[q][0]; o[1] = y + f.c[q][1]; o[2] = z + f.c[q][2];
              tileUv(t, f.uv[q][0], f.uv[q][1], o + 3);
              o[5] = r * light; o[6] = gr * light; o[7] = b * light; o[8] = a;
              n++;
            }
          }
        }
      }
    }
    if (pass == 0) {
      out = (float*)malloc(sizeof(float) * FLOATS * 6 * ((opaqueFaces + clearFaces) ? (opaqueFaces + clearFaces) : 1));
      if (!out) break;
    }
  }

  free(sky);
  free(blk);
  *outVerts = out ? n : 0;
  *outOpaqueVerts = opaqueFaces * 6;
  return out;
}

}  // namespace meshcore

// ---- JNI の口(Android のときだけ。Java の配列を取り出して buildMesh を呼ぶ)----
#ifdef __ANDROID__
#include <jni.h>

extern "C" JNIEXPORT jfloatArray JNICALL
Java_jp_bdsbot_app_Mesher_build(JNIEnv* env, jclass, jbyteArray blocksArray, jint sx, jint sy, jint sz,
                                jintArray paletteArray, jintArray upArray, jintArray sideArray, jintArray downArray,
                                jintArray flagsArray, jint cols, jint rows) {
  const jsize count = env->GetArrayLength(blocksArray);
  const jsize palSize = env->GetArrayLength(paletteArray);
  if (sx <= 0 || sy <= 0 || sz <= 0 || count < sx * sy * sz || cols <= 0 || rows <= 0 ||
      env->GetArrayLength(upArray) < palSize || env->GetArrayLength(sideArray) < palSize ||
      env->GetArrayLength(downArray) < palSize || env->GetArrayLength(flagsArray) < palSize) {
    return env->NewFloatArray(1);
  }
  jbyte* blocks = env->GetByteArrayElements(blocksArray, nullptr);
  jint* palette = env->GetIntArrayElements(paletteArray, nullptr);
  jint* texUp = env->GetIntArrayElements(upArray, nullptr);
  jint* texSide = env->GetIntArrayElements(sideArray, nullptr);
  jint* texDown = env->GetIntArrayElements(downArray, nullptr);
  jint* flags = env->GetIntArrayElements(flagsArray, nullptr);
  const meshcore::Grid g = {(const unsigned char*)blocks, sx, sy, sz, (const unsigned*)palette, flags, palSize};
  unsigned long verts = 0, opaqueVerts = 0;
  float* out = meshcore::buildMesh(g, texUp, texSide, texDown, cols, rows, &verts, &opaqueVerts);

  jfloatArray result = env->NewFloatArray((jsize)(1 + verts * meshcore::FLOATS));
  const float head = (float)opaqueVerts;
  env->SetFloatArrayRegion(result, 0, 1, &head);
  if (verts) env->SetFloatArrayRegion(result, 1, (jsize)(verts * meshcore::FLOATS), out);
  free(out);
  env->ReleaseByteArrayElements(blocksArray, blocks, JNI_ABORT);
  env->ReleaseIntArrayElements(paletteArray, palette, JNI_ABORT);
  env->ReleaseIntArrayElements(upArray, texUp, JNI_ABORT);
  env->ReleaseIntArrayElements(sideArray, texSide, JNI_ABORT);
  env->ReleaseIntArrayElements(downArray, texDown, JNI_ABORT);
  env->ReleaseIntArrayElements(flagsArray, flags, JNI_ABORT);
  return result;
}
#endif  // __ANDROID__
