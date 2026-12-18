<?php
// 通信の形の定義書(protocol.json)を読んで、どのパケットでも読み書きする仕組み(自作 Nukkit と同じ作り)
declare(strict_types=1);

final class Protocol {
    private array $types;
    public array $globals = [];

    public function __construct(array $protocolJson) { $this->types = $protocolJson['types']; }

    public function has(string $name): bool { return isset($this->types['packet_' . $name]); }

    // ===== 読む =====
    public function readPacket(string $data): array {
        $r = new Reader($data);
        $stack = [];
        return $this->read('mcpe_packet', $r, $stack);
    }

    public function read(mixed $type, Reader $r, array &$stack): mixed {
        if (is_string($type)) {
            $def = $this->types[$type] ?? null;
            if ($def === null || $def === 'native') return $this->readNative($type, $r);
            return $this->read($def, $r, $stack);
        }
        $kind = $type[0];
        $opt = (isset($type[1]) && is_array($type[1]) && !array_is_list($type[1])) ? $type[1] : null;
        switch ($kind) {
            case 'container': {
                $obj = [];
                $stack[] = &$obj;
                foreach ($type[1] as $field) {
                    if (self::isEnumSize($field['type'])) { $obj[$field['name']] = self::enumSize($stack); continue; }
                    $v = $this->read($field['type'], $r, $stack);
                    if (!empty($field['anon'])) { if (is_array($v)) foreach ($v as $k => $x) $obj[$k] = $x; }
                    else $obj[$field['name']] = $v;
                }
                array_pop($stack);
                return $obj;
            }
            case 'array': case 'maybeIncompleteArray': {
                if (isset($opt['countType'])) $n = to_int($this->read($opt['countType'], $r, $stack));
                else { $c = $opt['count']; $n = is_string($c) ? to_int($this->resolve($c, $stack)) : to_int($c); }
                if ($n < 0 || $n > 0xffffff) throw new RuntimeException("配列が大きすぎる: $n");
                $list = [];
                for ($i = 0; $i < $n; $i++) { if ($kind === 'maybeIncompleteArray' && $r->remaining() <= 0) break; $list[] = $this->read($opt['type'], $r, $stack); }
                return $list;
            }
            case 'mapper': {
                $raw = to_int($this->read($opt['type'], $r, $stack));
                return $opt['mappings'][(string)$raw] ?? $raw;
            }
            case 'switch': {
                $chosen = $this->pick($opt, $this->resolve($opt['compareTo'], $stack));
                return $chosen === null ? null : $this->read($chosen, $r, $stack);
            }
            case 'option': return $r->u8() ? $this->read($type[1], $r, $stack) : null;
            case 'pstring': { $n = to_int($this->read($opt['countType'], $r, $stack)); return $r->bytes($n); }
            case 'buffer': { $n = isset($opt['countType']) ? to_int($this->read($opt['countType'], $r, $stack)) : to_int($opt['count']); return new Bytes($r->bytes($n)); }
            case 'encapsulated': {
                $n = to_int($this->read($opt['lengthType'], $r, $stack));
                if ($n === 0) return null;
                $sub = new Reader($r->buf, $r->pos, $r->pos + $n);
                $v = $this->read($opt['type'], $sub, $stack);
                $r->pos += $n;
                return $v;
            }
            case 'optionalOnRemaining': return $r->remaining() > 0 ? $this->read($opt['type'], $r, $stack) : null;
            case 'bitflags': {
                $v = to_int($this->read($opt['type'], $r, $stack));
                $out = ['_value' => $v];
                $flags = $opt['flags'];
                if (array_is_list($flags)) { foreach ($flags as $i => $name) $out[$name] = ($v & (1 << $i)) !== 0; }
                else foreach ($flags as $name => $mask) { $mask = to_int($mask); $out[$name] = $mask !== 0 && ($v & $mask) === $mask; }
                return $out;
            }
            case 'bitfield': {
                $bits = 0; foreach ($type[1] as $f) $bits += $f['size'];
                $b = $r->bytes(intdiv($bits, 8));
                $out = []; $bit = 0;
                foreach ($type[1] as $f) {
                    $v = 0;
                    for ($k = 0; $k < $f['size']; $k++, $bit++) $v = ($v << 1) | ((ord($b[intdiv($bit, 8)]) >> (7 - $bit % 8)) & 1);
                    if (!empty($f['signed']) && ($v & (1 << ($f['size'] - 1)))) $v -= 1 << $f['size'];
                    $out[$f['name']] = $v;
                }
                return $out;
            }
        }
        throw new RuntimeException("知らない型: $kind");
    }

    private function readNative(string $name, Reader $r): mixed {
        switch ($name) {
            case 'varint': return $r->varint() & 0xffffffff;
            case 'varint64': case 'varint128': return $r->varint();
            case 'zigzag32': return $r->zigzag32();
            case 'zigzag64': return $r->zigzag64();
            case 'u8': return $r->u8();
            case 'i8': return $r->i8();
            case 'bool': return $r->u8() !== 0;
            case 'lu16': return $r->u16le();
            case 'li16': $v = $r->u16le(); return $v >= 0x8000 ? $v - 0x10000 : $v;
            case 'u16': return $r->u16be();
            case 'i16': $v = $r->u16be(); return $v >= 0x8000 ? $v - 0x10000 : $v;
            case 'lu32': return $r->i32le() & 0xffffffff;
            case 'li32': return $r->i32le();
            case 'u32': return $r->i32be() & 0xffffffff;
            case 'i32': return $r->i32be();
            case 'lu64': case 'li64': return $r->i64le();
            case 'u64': case 'i64': return $r->i64be();
            case 'lf32': return $r->f32le();
            case 'lf64': return $r->f64le();
            case 'f32': return $r->f32be();
            case 'f64': return $r->f64be();
            case 'void': return null;
            case 'uuid': { $h = bin2hex($r->bytes(16)); return substr($h, 0, 8) . '-' . substr($h, 8, 4) . '-' . substr($h, 12, 4) . '-' . substr($h, 16, 4) . '-' . substr($h, 20); }
            case 'restBuffer': return new Bytes($r->rest());
            case 'nbt': return Nbt::read($r, true);
            case 'lnbt': return Nbt::read($r, false);
            case 'nbtLoop': { $l = []; while ($r->remaining() > 0 && ord($r->buf[$r->pos]) !== 0) $l[] = Nbt::read($r, true); $r->u8(); return $l; }
            case 'byterot': return $r->u8() * (360 / 256);
            case 'cstring': { $s = $r->pos; while (ord($r->buf[$r->pos]) !== 0) $r->pos++; $v = substr($r->buf, $s, $r->pos - $s); $r->pos++; return $v; }
        }
        throw new RuntimeException("知らない基本の型: $name");
    }

    // ===== 書く =====
    public function writePacket(string $name, array $params): string {
        $w = new Writer();
        $stack = [];
        $this->write('mcpe_packet', ['name' => $name, 'params' => $params], $w, $stack);
        return $w->buf;
    }

    public function write(mixed $type, mixed $value, Writer $w, array &$stack): void {
        if (is_string($type)) {
            $def = $this->types[$type] ?? null;
            if ($def === null || $def === 'native') { $this->writeNative($type, $value, $w); return; }
            $this->write($def, $value, $w, $stack);
            return;
        }
        $kind = $type[0];
        $opt = (isset($type[1]) && is_array($type[1]) && !array_is_list($type[1])) ? $type[1] : null;
        switch ($kind) {
            case 'container': {
                $obj = is_array($value) ? $value : [];
                $stack[] = &$obj;
                foreach ($type[1] as $field) {
                    if (self::isEnumSize($field['type'])) { $obj[$field['name']] = self::enumSize($stack); continue; }
                    $v = !empty($field['anon']) ? $obj : ($obj[$field['name']] ?? null);
                    $this->write($field['type'], $v, $w, $stack);
                }
                array_pop($stack);
                return;
            }
            case 'array': case 'maybeIncompleteArray': {
                $list = is_array($value) ? array_values($value) : [];
                if (isset($opt['countType'])) $this->write($opt['countType'], count($list), $w, $stack);
                foreach ($list as $o) $this->write($opt['type'], $o, $w, $stack);
                return;
            }
            case 'mapper': {
                $raw = $value;
                if (is_bool($value)) $value = $value ? 'true' : 'false';
                if (is_string($value)) {
                    $k = array_search($value, $opt['mappings'], true);
                    if ($k !== false) $raw = (int)$k;
                    elseif (is_numeric($value)) $raw = (int)$value;
                    else throw new RuntimeException("mapper に無い値: $value");
                }
                $this->write($opt['type'], $raw, $w, $stack);
                return;
            }
            case 'switch': {
                $chosen = $this->pick($opt, $this->resolve($opt['compareTo'], $stack));
                if ($chosen !== null) $this->write($chosen, $value, $w, $stack);
                return;
            }
            case 'option': if ($value === null) { $w->u8(0); return; } $w->u8(1); $this->write($type[1], $value, $w, $stack); return;
            case 'pstring': { $s = (string)($value ?? ''); $this->write($opt['countType'], strlen($s), $w, $stack); $w->bytes($s); return; }
            case 'buffer': { $b = $value instanceof Bytes ? $value->data : (string)($value ?? ''); if (isset($opt['countType'])) $this->write($opt['countType'], strlen($b), $w, $stack); $w->bytes($b); return; }
            case 'encapsulated': {
                if ($value === null) { $this->write($opt['lengthType'], 0, $w, $stack); return; }
                $sub = new Writer();
                $this->write($opt['type'], $value, $sub, $stack);
                $this->write($opt['lengthType'], strlen($sub->buf), $w, $stack);
                $w->bytes($sub->buf);
                return;
            }
            case 'optionalOnRemaining': if ($value !== null) $this->write($opt['type'], $value, $w, $stack); return;
            case 'bitflags': {
                $v = 0;
                if (is_array($value) && !array_is_list($value)) {
                    $any = false;
                    $flags = $opt['flags'];
                    if (array_is_list($flags)) { foreach ($flags as $i => $name) if (array_key_exists($name, $value)) { $any = true; if (to_bool($value[$name])) $v |= 1 << $i; } }
                    else foreach ($flags as $name => $mask) if (array_key_exists($name, $value)) { $any = true; if (to_bool($value[$name])) $v |= to_int($mask); }
                    if (!$any && array_key_exists('_value', $value)) $v = to_int($value['_value']);
                } elseif ($value !== null) $v = to_int($value);
                $this->write($opt['type'], $v, $w, $stack);
                return;
            }
            case 'bitfield': {
                $bits = 0; foreach ($type[1] as $f) $bits += $f['size'];
                $b = array_fill(0, intdiv($bits, 8), 0);
                $m = is_array($value) ? $value : [];
                $bit = 0;
                foreach ($type[1] as $f) { $v = to_int($m[$f['name']] ?? 0); for ($k = $f['size'] - 1; $k >= 0; $k--, $bit++) if (($v >> $k) & 1) $b[intdiv($bit, 8)] |= 1 << (7 - $bit % 8); }
                $w->bytes(implode('', array_map('chr', $b)));
                return;
            }
        }
        throw new RuntimeException("知らない型: $kind");
    }

    private function writeNative(string $name, mixed $v, Writer $w): void {
        switch ($name) {
            case 'varint': $w->varint(to_int($v) & 0xffffffff); return;
            case 'varint64': case 'varint128': $w->varint(to_int($v)); return;
            case 'zigzag32': $w->zigzag32(to_int($v)); return;
            case 'zigzag64': $w->zigzag64(to_int($v)); return;
            case 'u8': case 'i8': $w->u8(to_int($v)); return;
            case 'bool': $w->u8(to_bool($v) ? 1 : 0); return;
            case 'lu16': case 'li16': $w->u16le(to_int($v)); return;
            case 'u16': case 'i16': $w->u16be(to_int($v)); return;
            case 'lu32': case 'li32': $w->i32le(to_int($v)); return;
            case 'u32': case 'i32': $w->i32be(to_int($v)); return;
            case 'lu64': case 'li64': $w->i64le(to_int($v)); return;
            case 'u64': case 'i64': $w->i64be(to_int($v)); return;
            case 'lf32': $w->f32le(to_float($v)); return;
            case 'lf64': $w->f64le(to_float($v)); return;
            case 'f32': $w->f32be(to_float($v)); return;
            case 'f64': $w->f64be(to_float($v)); return;
            case 'void': return;
            case 'uuid': $w->bytes(hex2bin(str_replace('-', '', (string)($v ?? '00000000-0000-0000-0000-000000000000')))); return;
            case 'restBuffer': if ($v !== null) $w->bytes($v instanceof Bytes ? $v->data : (string)$v); return;
            case 'nbt': Nbt::write($w, $v ?? ['type' => 'compound', 'name' => '', 'value' => []], true); return;
            case 'lnbt': Nbt::write($w, $v ?? ['type' => 'compound', 'name' => '', 'value' => []], false); return;
            case 'nbtLoop': foreach ((array)$v as $o) Nbt::write($w, $o, true); $w->u8(0); return;
            case 'byterot': $w->u8((int)(to_float($v) / (360 / 256))); return;
            case 'cstring': $w->bytes((string)$v . "\0"); return;
        }
        throw new RuntimeException("知らない基本の型: $name");
    }

    // ===== 手伝い =====
    private function resolve(string $path, array $stack): mixed {
        if ($path[0] === '/') return $this->globals[substr($path, 1)] ?? null;
        $level = count($stack) - 1;
        while (str_starts_with($path, '../')) { $level--; $path = substr($path, 3); }
        if ($level < 0) return null;
        $cur = $stack[$level];
        foreach (preg_split('#[/.]#', $path) as $part) { if (is_array($cur)) $cur = $cur[$part] ?? null; else return null; }
        return $cur;
    }

    private function pick(array $opt, mixed $cmp): mixed {
        $fields = $opt['fields'];
        $key = $cmp === null ? 'undefined' : (is_bool($cmp) ? ($cmp ? 'true' : 'false') : (string)(is_float($cmp) ? (int)$cmp : $cmp));
        if (array_key_exists($key, $fields)) return $fields[$key];
        foreach ($fields as $k => $t) if (is_string($k) && $k !== '' && $k[0] === '/') { $g = $this->globals[substr($k, 1)] ?? null; if ($g !== null && (string)$g === $key) return $t; }
        return $opt['default'] ?? null;
    }

    static function isEnumSize(mixed $t): bool { return $t === 'enum_size_based_on_values_len' || (is_array($t) && ($t[0] ?? null) === 'enum_size_based_on_values_len'); }
    static function enumSize(array $stack): string {
        $n = 0;
        for ($i = count($stack) - 1; $i >= 0; $i--) { if (isset($stack[$i]['values_len'])) { $n = to_int($stack[$i]['values_len']); break; } if (isset($stack[$i]['enum_values']) && is_array($stack[$i]['enum_values'])) { $n = count($stack[$i]['enum_values']); break; } }
        return $n <= 0x100 ? 'byte' : ($n <= 0x10000 ? 'short' : 'int');
    }
}
