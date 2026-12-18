// レンダリング(メッシュ作り)の核のテスト。
//   c++ -std=c++17 -O2 test/mesher.cpp -o /tmp/meshtest && /tmp/meshtest
//   (test/mesher.js が、コンパイラがあれば自動で行う)
// mesher.cpp の buildMesh を、JNI 抜きでそのまま使う(__ANDROID__ を定義しないので JNI 部分は入らない)。
#include "../android/native/mesher.cpp"
#include <cstdio>
#include <cstring>

using namespace meshcore;

static int failed = 0;
static void check(const char* label, bool cond, const char* info) {
  printf("%s %s %s\n", cond ? "OK " : "NG ", label, info);
  if (!cond) failed++;
}

// 1ブロックぶんの палитラ・模様表(色番号 1 = 不透明の白、2 = 透ける青(水)、3 = X形の草)
static unsigned PAL[4] = {0u, 0xFFFFFFFFu, 0x8040A0FFu, 0xFF40C040u};
static int FLAGS[4] = {0, 0, 0, 1};  // 3 = cross(植物)
static int TEX[4] = {0, 0, 0, 0};

// blocks: x→z→y の順(mesher.cpp の at と同じ並び)
static Grid makeGrid(const unsigned char* b, int sx, int sy, int sz) {
  return Grid{b, sx, sy, sz, PAL, FLAGS, 4};
}
static unsigned long verts(const Grid& g, unsigned long* opaqueOut = nullptr) {
  unsigned long v = 0, op = 0;
  float* out = buildMesh(g, TEX, TEX, TEX, 1, 1, &v, &op);
  if (out) free(out);
  if (opaqueOut) *opaqueOut = op;
  return v;
}

int main() {
  // 1) 空気だけ → 面なし
  {
    unsigned char b[1] = {0};
    check("空気だけなら頂点0", verts(makeGrid(b, 1, 1, 1)) == 0, "");
  }

  // 2) 1ブロックだけ(まわりは範囲外=描かない)→ 範囲の外に面を作らないので 0
  {
    unsigned char b[1] = {1};
    check("端の1ブロックは外向きの面を作らない", verts(makeGrid(b, 1, 1, 1)) == 0, "(範囲外は壁にしない)");
  }

  // 3) 3x3x3 の中心にだけブロック(まわり全部空気)→ 6面 × 6頂点 = 36
  {
    unsigned char b[27];
    memset(b, 0, sizeof(b));
    // 中心 (1,1,1): index = (y*sz+z)*sx+x = (1*3+1)*3+1 = 13
    b[13] = 1;
    unsigned long op = 0;
    unsigned long v = verts(makeGrid(b, 3, 3, 3), &op);
    check("空気に囲まれた1ブロックは6面=36頂点", v == 36, v == 36 ? "" : "ちがう数");
    check("不透明な頂点の数が頭に入る", op == 36, "");
  }

  // 4) となり合う2つの不透明ブロックは、間の面を作らない(面の間引き)
  //    4x3x3 の中に (1,1,1) と (2,1,1) を置く。孤立なら各6面だが、接する面を1枚ずつ減らすので 10面
  {
    unsigned char b[4 * 3 * 3];
    memset(b, 0, sizeof(b));
    auto idx = [](int x, int y, int z, int sx, int sz) { return (y * sz + z) * sx + x; };
    b[idx(1, 1, 1, 4, 3)] = 1;
    b[idx(2, 1, 1, 4, 3)] = 1;
    unsigned long v = verts(makeGrid(b, 4, 3, 3));
    // 10面 × 6頂点 = 60(12面ぶんの72より、接する2枚ぶん少ない)
    char info[64]; snprintf(info, sizeof(info), "頂点=%lu (期待60)", v);
    check("くっついた面は間引く", v == 60, info);
  }

  // 5) 透ける水どうしは、間の面を作らない(同じ透ける物の隣は見えない)。水の面は不透明の後ろ
  {
    unsigned char b[4 * 3 * 3];
    memset(b, 0, sizeof(b));
    auto idx = [](int x, int y, int z, int sx, int sz) { return (y * sz + z) * sx + x; };
    b[idx(1, 1, 1, 4, 3)] = 2;
    b[idx(2, 1, 1, 4, 3)] = 2;
    unsigned long op = 0;
    unsigned long v = verts(makeGrid(b, 4, 3, 3), &op);
    char info[80]; snprintf(info, sizeof(info), "頂点=%lu 不透明=%lu", v, op);
    check("同じ水どうしは間引く", v == 60, info);
    check("水は不透明より後ろ(不透明0)", op == 0, info);
  }

  // 6) X形(植物)は、まわりが空気でも隠されず、4枚(表裏2組)= 24頂点。隣のブロックの面も隠さない
  {
    unsigned char b[3 * 3 * 3];
    memset(b, 0, sizeof(b));
    b[13] = 3;  // 中心に草
    unsigned long v = verts(makeGrid(b, 3, 3, 3));
    check("X形の植物は4枚=24頂点", v == 24, v == 24 ? "" : "ちがう数");
  }

  // 7) 不透明ブロックの隣に植物があっても、不透明の面は隠れない(植物は向こうが見える)
  {
    unsigned char b[4 * 3 * 3];
    memset(b, 0, sizeof(b));
    auto idx = [](int x, int y, int z, int sx, int sz) { return (y * sz + z) * sx + x; };
    b[idx(1, 1, 1, 4, 3)] = 1;  // 不透明
    b[idx(2, 1, 1, 4, 3)] = 3;  // 草
    unsigned long v = verts(makeGrid(b, 4, 3, 3));
    // 不透明は6面(草側も隠れない)=36、草は4枚=24 → 60
    char info[64]; snprintf(info, sizeof(info), "頂点=%lu (期待60)", v);
    check("植物は隣の不透明の面を隠さない", v == 60, info);
  }

  // 8) 発光ブロック(torch・lava 相当)の明るさは、閉じた部屋の中でも届き、離れるほど1ずつ暗くなる
  {
    static unsigned LPAL[3] = {0u, 0xFFFFFFFFu, 0xFFFFFFFFu};
    static int LFLAGS[3] = {0, 0, 15 << 1};  // 2番だけ発光15、bit0(X形)は立てない
    const int sx = 9, sy = 3, sz = 1;
    unsigned char b[9 * 3];
    memset(b, 0, sizeof(b));
    auto idx = [](int x, int y) { return y * 9 + x; };  // sz=1 なので (y*sz+z)*sx+x = y*9+x
    for (int x = 0; x < sx; x++) { b[idx(x, 0)] = 1; b[idx(x, 2)] = 1; }  // 床・天井(空の光を防ぐ)
    b[idx(0, 1)] = 1; b[idx(8, 1)] = 1;  // 通路の両端の壁
    b[idx(4, 1)] = 2;                    // 真ん中に発光ブロック
    Grid g{b, sx, sy, sz, LPAL, LFLAGS, 3};
    unsigned char sky[9 * 3], blk[9 * 3];
    computeLight(g, sky, blk);
    check("発光ブロックの真下は明るさ15", blk[idx(4, 1)] == 15, "");
    check("1マス離れると14", blk[idx(3, 1)] == 14 && blk[idx(5, 1)] == 14, "");
    check("2マス離れると13", blk[idx(2, 1)] == 13 && blk[idx(6, 1)] == 13, "");
    check("3マス離れると12", blk[idx(1, 1)] == 12 && blk[idx(7, 1)] == 12, "");
    check("閉じた部屋なので空の光は入らない", sky[idx(4, 1)] == 0, "");
  }

  if (failed == 0) printf("\xE2\x9C\x85 \xE3\x83\xAC\xE3\x83\xB3\xE3\x83\x80\xE3\x83\xAA\xE3\x83\xB3\xE3\x82\xB0 OK\n");
  else printf("NG %d\n", failed);
  return failed ? 1 : 0;
}
