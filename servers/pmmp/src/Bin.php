<?php
// バイト列の読み書き(リトルエンディアン・ビッグエンディアン・varint)
declare(strict_types=1);

final class Reader {
    public string $buf;
    public int $pos;
    public int $end;
    public function __construct(string $buf, int $pos = 0, ?int $end = null) { $this->buf = $buf; $this->pos = $pos; $this->end = $end ?? strlen($buf); }
    public function remaining(): int { return $this->end - $this->pos; }
    private function need(int $n): void { if ($this->pos + $n > $this->end) throw new RuntimeException("データが足りない: $n 必要, 残り " . ($this->end - $this->pos)); }
    public function u8(): int { $this->need(1); return ord($this->buf[$this->pos++]); }
    public function i8(): int { $v = $this->u8(); return $v >= 128 ? $v - 256 : $v; }
    public function bytes(int $n): string { $this->need($n); $s = substr($this->buf, $this->pos, $n); $this->pos += $n; return $s; }
    public function rest(): string { return $this->bytes($this->end - $this->pos); }
    public function u16be(): int { return unpack('n', $this->bytes(2))[1]; }
    public function u16le(): int { return unpack('v', $this->bytes(2))[1]; }
    public function u24le(): int { $b = $this->bytes(3); return ord($b[0]) | (ord($b[1]) << 8) | (ord($b[2]) << 16); }
    public function i32be(): int { $v = unpack('N', $this->bytes(4))[1]; return $v >= 0x80000000 ? $v - 0x100000000 : $v; }
    public function i32le(): int { $v = unpack('V', $this->bytes(4))[1]; return $v >= 0x80000000 ? $v - 0x100000000 : $v; }
    public function i64le(): int { return unpack('q', $this->bytes(8))[1]; }
    public function i64be(): int { return unpack('J', $this->bytes(8))[1]; }
    public function f32le(): float { return unpack('g', $this->bytes(4))[1]; }
    public function f64le(): float { return unpack('e', $this->bytes(8))[1]; }
    public function f32be(): float { return unpack('G', $this->bytes(4))[1]; }
    public function f64be(): float { return unpack('E', $this->bytes(8))[1]; }
    public function varint(): int {
        $v = 0; $shift = 0;
        while (true) {
            $b = $this->u8();
            $v |= ($b & 0x7f) << $shift;
            if (($b & 0x80) === 0) return $v;
            $shift += 7;
            if ($shift > 63) throw new RuntimeException('varint が長すぎる');
        }
    }
    public function zigzag32(): int { $v = $this->varint() & 0xffffffff; return ($v >> 1) ^ -($v & 1); }
    public function zigzag64(): int { $v = $this->varint(); return (($v >> 1) & PHP_INT_MAX) ^ -($v & 1); }
}

final class Writer {
    public string $buf = '';
    public function size(): int { return strlen($this->buf); }
    public function u8(int $v): self { $this->buf .= chr($v & 0xff); return $this; }
    public function bytes(string $b): self { $this->buf .= $b; return $this; }
    public function u16be(int $v): self { $this->buf .= pack('n', $v & 0xffff); return $this; }
    public function u16le(int $v): self { $this->buf .= pack('v', $v & 0xffff); return $this; }
    public function u24le(int $v): self { $this->buf .= chr($v & 0xff) . chr(($v >> 8) & 0xff) . chr(($v >> 16) & 0xff); return $this; }
    public function i32be(int $v): self { $this->buf .= pack('N', $v & 0xffffffff); return $this; }
    public function i32le(int $v): self { $this->buf .= pack('V', $v & 0xffffffff); return $this; }
    public function i64le(int $v): self { $this->buf .= pack('q', $v); return $this; }
    public function i64be(int $v): self { $this->buf .= pack('J', $v); return $this; }
    public function f32le(float $v): self { $this->buf .= pack('g', $v); return $this; }
    public function f64le(float $v): self { $this->buf .= pack('e', $v); return $this; }
    public function f32be(float $v): self { $this->buf .= pack('G', $v); return $this; }
    public function f64be(float $v): self { $this->buf .= pack('E', $v); return $this; }
    public function varint(int $v): self {
        // (符号なしとして書く: 負の数は 64bit のまま 10 バイト)
        for ($i = 0; $i < 10; $i++) {
            if (($v & ~0x7f) === 0) { $this->buf .= chr($v); return $this; }
            $this->buf .= chr(($v & 0x7f) | 0x80);
            $v = ($v >> 7) & (PHP_INT_MAX >> 6);
        }
        return $this;
    }
    public function varint32(int $v): self { return $this->varint($v & 0xffffffff); }
    public function zigzag32(int $v): self { $v = (($v << 1) ^ ($v >> 31)) & 0xffffffff; return $this->varint($v); }
    public function zigzag64(int $v): self { return $this->varint(($v << 1) ^ ($v >> 63)); }
    public function str(string $s): self { $this->varint32(strlen($s)); $this->buf .= $s; return $this; }
}

// 値をそろえる(JSON から来た値・文字)
function to_int(mixed $v): int {
    if ($v === null) return 0;
    if (is_int($v)) return $v;
    if (is_bool($v)) return $v ? 1 : 0;
    if (is_float($v)) return (int)$v;
    if (is_string($v)) { if ($v === '') return 0; if (is_numeric($v)) { return (int)$v; } return 0; }
    if (is_array($v) && isset($v['__big'])) return (int)$v['__big'];
    if (is_array($v) && array_is_list($v) && count($v) === 2) return (to_int($v[0]) << 32) | (to_int($v[1]) & 0xffffffff);
    throw new RuntimeException('数でない: ' . json_encode($v));
}
function to_float(mixed $v): float { return is_numeric($v) ? (float)$v : (is_bool($v) ? ($v ? 1.0 : 0.0) : 0.0); }
function to_bool(mixed $v): bool { if (is_bool($v)) return $v; if (is_string($v)) return $v === 'true'; return (bool)$v; }

// 文字を n 文字で切る(mbstring がなくても動くように)
function u_cut(string $s, int $n): string { return preg_match('/^.{0,' . $n . '}/us', $s, $m) ? $m[0] : substr($s, 0, $n * 4); }

// 32bit の整数のかけ算(JavaScript の Math.imul と同じ)
function imul32(int $a, int $b): int {
    $a &= 0xffffffff; $b &= 0xffffffff;
    $lo = (($a & 0xffff) * $b) & 0xffffffff;
    $hi = ((($a >> 16) & 0xffff) * $b) & 0xffffffff;
    $r = ($lo + (($hi << 16) & 0xffffffff)) & 0xffffffff;
    return $r >= 0x80000000 ? $r - 0x100000000 : $r;
}
function i32(int $v): int { $v &= 0xffffffff; return $v >= 0x80000000 ? $v - 0x100000000 : $v; }

// 共通のデータを読む({"__big"} は文字のまま・{"__buf"} はバイト列に戻す)
function load_data(string $name): mixed {
    $dir = getenv('BDS_DATA') ?: (__DIR__ . '/../data');
    if (!is_file("$dir/$name.json.gz")) $dir = __DIR__ . '/../../../mcserver/data/1.26.60';
    $j = json_decode(gzdecode(file_get_contents("$dir/$name.json.gz")), true, 4096, JSON_BIGINT_AS_STRING);
    return revive($j);
}
function revive(mixed $v): mixed {
    if (!is_array($v)) return $v;
    if (count($v) === 1 && isset($v['__buf']) && is_string($v['__buf'])) return new Bytes(hex2bin($v['__buf']));
    if (count($v) === 1 && isset($v['__big'])) return (string)$v['__big'];
    foreach ($v as $k => $x) if (is_array($x)) $v[$k] = revive($x);
    return $v;
}

/** バイト列(文字とまぎれないように包む) */
final class Bytes { public function __construct(public string $data) {} }
