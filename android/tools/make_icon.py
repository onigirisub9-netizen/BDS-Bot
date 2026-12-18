# アプリのアイコン(16×16 のドット絵を拡大した PNG)を作る: python3 android/tools/make_icon.py
# 草ブロック(上が草・下が土)の上に、四角い頭の bot。標準の部品だけで PNG を書く
import os, random, struct, zlib

GRASS, GRASS_D, DIRT, DIRT_D = (95, 160, 58), (74, 130, 44), (123, 86, 54), (98, 68, 42)
HEAD, HEAD_D, LINE, EYE, TIP = (196, 208, 222), (160, 174, 192), (34, 42, 56), (63, 240, 255), (232, 66, 58)

def pixels():
    rnd = random.Random(7)
    img = [[None] * 16 for _ in range(16)]
    for y in range(16):
        for x in range(16):
            if y < 5:
                img[y][x] = GRASS_D if rnd.random() < 0.25 else GRASS
            else:
                img[y][x] = DIRT_D if rnd.random() < 0.3 else DIRT
    # 草の縁のギザギザ
    for x in range(16):
        if rnd.random() < 0.5:
            img[5][x] = GRASS
    # 頭(縁どり・陰)
    for y in range(4, 14):
        for x in range(3, 13):
            edge = y in (4, 13) or x in (3, 12)
            img[y][x] = LINE if edge else (HEAD_D if y >= 11 or x == 11 else HEAD)
    # 目
    for y in (7, 8):
        for x in (5, 6, 9, 10):
            img[y][x] = EYE
    # 口
    for x in range(6, 10):
        img[11][x] = LINE
    img[10][5] = LINE
    img[10][10] = LINE
    # アンテナ
    for y in (2, 3):
        img[y][7] = LINE
        img[y][8] = LINE
    for y in (0, 1):
        img[y][7] = TIP
        img[y][8] = TIP
    return img

def png(path, size):
    img = pixels()
    scale = size / 16
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            r, g, b = img[int(y / scale)][int(x / scale)]
            raw += bytes((r, g, b, 255))
    def chunk(kind, data):
        c = struct.pack('>I', len(data)) + kind + data
        return c + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)

here = os.path.join(os.path.dirname(__file__), '..', 'res')
for name, size in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
    png(os.path.join(here, 'mipmap-' + name, 'ic_launcher.png'), size)
# (見本: png('icon-preview.png', 512))
print('ok')
