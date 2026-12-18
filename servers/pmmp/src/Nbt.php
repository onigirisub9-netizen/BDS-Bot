<?php
// NBT の読み書き(値の形は prismarine-nbt と同じ: ['type' => 'compound', 'name' => '', 'value' => [...]])
declare(strict_types=1);

final class Nbt {
    const NAMES = ['end', 'byte', 'short', 'int', 'long', 'float', 'double', 'byteArray', 'string', 'list', 'compound', 'intArray', 'longArray'];
    static function id(string $t): int { $i = array_search($t, self::NAMES, true); if ($i === false) throw new RuntimeException("知らない NBT の型: $t"); return $i; }

    static function read(Reader $r, bool $v): array {
        $t = $r->u8();
        if ($t === 0) return ['type' => 'end'];
        $name = self::readString($r, $v);
        return ['type' => self::NAMES[$t], 'name' => $name, 'value' => self::payload($r, $t, $v)];
    }
    static function readString(Reader $r, bool $v): string { $n = $v ? $r->varint() : $r->u16le(); return $r->bytes($n); }
    static function payload(Reader $r, int $t, bool $v): mixed {
        switch ($t) {
            case 1: return $r->i8();
            case 2: $x = $r->u16le(); return $x >= 0x8000 ? $x - 0x10000 : $x;
            case 3: return $v ? $r->zigzag32() : $r->i32le();
            case 4: return $v ? $r->zigzag64() : $r->i64le();
            case 5: return $r->f32le();
            case 6: return $r->f64le();
            case 7: $n = $v ? $r->zigzag32() : $r->i32le(); return new Bytes($r->bytes($n));
            case 8: return self::readString($r, $v);
            case 9: $et = $r->u8(); $n = $v ? $r->zigzag32() : $r->i32le(); $items = []; for ($i = 0; $i < $n; $i++) $items[] = self::payload($r, $et, $v); return ['type' => self::NAMES[$et], 'value' => $items];
            case 10: $m = []; while (true) { $ct = $r->u8(); if ($ct === 0) break; $name = self::readString($r, $v); $m[$name] = ['type' => self::NAMES[$ct], 'value' => self::payload($r, $ct, $v)]; } return $m;
            case 11: $n = $v ? $r->zigzag32() : $r->i32le(); $a = []; for ($i = 0; $i < $n; $i++) $a[] = $v ? $r->zigzag32() : $r->i32le(); return $a;
            case 12: $n = $v ? $r->zigzag32() : $r->i32le(); $a = []; for ($i = 0; $i < $n; $i++) $a[] = $v ? $r->zigzag64() : $r->i64le(); return $a;
        }
        throw new RuntimeException("知らない NBT の番号: $t");
    }

    static function write(Writer $w, mixed $tag, bool $v): void {
        $type = (string)($tag['type'] ?? 'compound');
        if ($type === 'end') { $w->u8(0); return; }
        $t = self::id($type);
        $w->u8($t);
        self::writeString($w, (string)($tag['name'] ?? ''), $v);
        self::writePayload($w, $t, $tag['value'] ?? [], $v);
    }
    static function writeString(Writer $w, string $s, bool $v): void { if ($v) $w->varint32(strlen($s)); else $w->u16le(strlen($s)); $w->bytes($s); }
    static function writePayload(Writer $w, int $t, mixed $val, bool $v): void {
        switch ($t) {
            case 1: $w->u8(to_int($val)); return;
            case 2: $w->u16le(to_int($val)); return;
            case 3: if ($v) $w->zigzag32(to_int($val)); else $w->i32le(to_int($val)); return;
            case 4: if ($v) $w->zigzag64(to_int($val)); else $w->i64le(to_int($val)); return;
            case 5: $w->f32le(to_float($val)); return;
            case 6: $w->f64le(to_float($val)); return;
            case 7: $b = $val instanceof Bytes ? $val->data : implode('', array_map(fn($x) => chr(to_int($x) & 0xff), (array)$val)); if ($v) $w->zigzag32(strlen($b)); else $w->i32le(strlen($b)); $w->bytes($b); return;
            case 8: self::writeString($w, (string)$val, $v); return;
            case 9: $et = (string)($val['type'] ?? 'end'); $items = $val['value'] ?? []; $eid = $et === 'end' ? 0 : self::id($et); $w->u8($eid); if ($v) $w->zigzag32(count($items)); else $w->i32le(count($items)); foreach ($items as $o) self::writePayload($w, $eid, $o, $v); return;
            case 10: foreach ((array)$val as $k => $child) { $ct = self::id((string)$child['type']); $w->u8($ct); self::writeString($w, (string)$k, $v); self::writePayload($w, $ct, $child['value'] ?? null, $v); } $w->u8(0); return;
            case 11: $a = (array)$val; if ($v) $w->zigzag32(count($a)); else $w->i32le(count($a)); foreach ($a as $o) { if ($v) $w->zigzag32(to_int($o)); else $w->i32le(to_int($o)); } return;
            case 12: $a = (array)$val; if ($v) $w->zigzag32(count($a)); else $w->i32le(count($a)); foreach ($a as $o) { if ($v) $w->zigzag64(to_int($o)); else $w->i64le(to_int($o)); } return;
        }
        throw new RuntimeException("知らない NBT の番号: $t");
    }
}
