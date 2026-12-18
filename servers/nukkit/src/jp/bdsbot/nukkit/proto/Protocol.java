package jp.bdsbot.nukkit.proto;

import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 通信の形の定義書(protocol.json)を読んで、どのパケットでも読み書きする仕組み。
 * 値の形は Node の bedrock-protocol と同じ(container = Map、配列 = List、mapper = 名前の文字)。
 */
public final class Protocol {
    private final Map<String, Object> types;
    /** "/ShieldItemID" のような、どこからでも見える値 */
    public final Map<String, Object> globals = new HashMap<>();

    public Protocol(Map<String, Object> protocolJson) {
        this.types = Json.obj(protocolJson.get("types"));
    }

    // ===== 読む =====
    /** この版にそのパケットがあるか */
    public boolean has(String name) { return types.containsKey("packet_" + name); }

    public Map<String, Object> readPacket(byte[] data) {
        Bin.Reader r = new Bin.Reader(data);
        Object v = read("mcpe_packet", r, new ArrayList<>());
        return Json.obj(v);
    }

    public Object read(Object type, Bin.Reader r, List<Map<String, Object>> stack) {
        if (type instanceof String) {
            String name = (String) type;
            Object def = types.get(name);
            if (def == null || "native".equals(def)) return readNative(name, r, stack);
            return read(def, r, stack);
        }
        List<Object> t = Json.arr(type);
        String kind = (String) t.get(0);
        Map<String, Object> opt = t.size() > 1 && t.get(1) instanceof Map ? Json.obj(t.get(1)) : null;
        switch (kind) {
            case "container": {
                Map<String, Object> obj = new LinkedHashMap<>();
                stack.add(obj);
                for (Object f : Json.arr(t.get(1))) {
                    Map<String, Object> field = Json.obj(f);
                    if (isEnumSize(field.get("type"))) { obj.put((String) field.get("name"), enumSize(stack)); continue; }
                    Object v = read(field.get("type"), r, stack);
                    if (Bin.toBool(field.get("anon"))) { if (v instanceof Map) obj.putAll(Json.obj(v)); }
                    else obj.put((String) field.get("name"), v);
                }
                stack.remove(stack.size() - 1);
                return obj;
            }
            case "array":
            case "maybeIncompleteArray": {
                long n;
                if (opt.containsKey("countType")) n = Bin.toLong(read(opt.get("countType"), r, stack));
                else { Object c = opt.get("count"); n = c instanceof String ? Bin.toLong(resolve((String) c, stack)) : Bin.toLong(c); }
                if (n < 0 || n > 0xffffff) throw new IllegalStateException("配列が大きすぎる: " + n);
                List<Object> list = new ArrayList<>();
                for (long i = 0; i < n; i++) {
                    if (kind.equals("maybeIncompleteArray") && r.remaining() <= 0) break;
                    list.add(read(opt.get("type"), r, stack));
                }
                return list;
            }
            case "mapper": {
                Object raw = read(opt.get("type"), r, stack);
                Map<String, Object> m = Json.obj(opt.get("mappings"));
                Object name = m.get(String.valueOf(Bin.toLong(raw)));
                return name != null ? name : raw;
            }
            case "switch": {
                Object cmp = resolve((String) opt.get("compareTo"), stack);
                Object chosen = pick(opt, cmp);
                return chosen == null ? null : read(chosen, r, stack);
            }
            case "option": {
                boolean has = r.u8() != 0;
                return has ? read(t.get(1), r, stack) : null;
            }
            case "pstring": {
                long n = Bin.toLong(read(opt.get("countType"), r, stack));
                return r.str((int) n);
            }
            case "buffer": {
                long n = opt.containsKey("countType") ? Bin.toLong(read(opt.get("countType"), r, stack)) : Bin.toLong(opt.get("count"));
                return r.bytes((int) n);
            }
            case "encapsulated": {
                long n = Bin.toLong(read(opt.get("lengthType"), r, stack));
                if (n == 0) return null;
                Bin.Reader sub = new Bin.Reader(r.buf, r.pos, r.pos + (int) n);
                Object v = read(opt.get("type"), sub, stack);
                r.pos += (int) n;
                return v;
            }
            case "optionalOnRemaining": return r.remaining() > 0 ? read(opt.get("type"), r, stack) : null;
            case "bitflags": {
                Object raw = read(opt.get("type"), r, stack);
                long v = raw instanceof BigInteger ? ((BigInteger) raw).longValue() : Bin.toLong(raw);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("_value", v);
                Object flags = opt.get("flags");
                if (flags instanceof List) { List<Object> names = Json.arr(flags); for (int i = 0; i < names.size(); i++) out.put(String.valueOf(names.get(i)), (v & (1L << i)) != 0); }
                else for (Map.Entry<String, Object> e : Json.obj(flags).entrySet()) { long mask = Bin.toLong(e.getValue()); out.put(e.getKey(), (v & mask) == mask && mask != 0); }
                return out;
            }
            case "bitfield": {
                List<Object> fields = Json.arr(t.get(1));
                int bits = 0; for (Object f : fields) bits += (int) Bin.toLong(Json.obj(f).get("size"));
                byte[] b = r.bytes(bits / 8);
                Map<String, Object> out = new LinkedHashMap<>();
                int bit = 0;
                for (Object fo : fields) {
                    Map<String, Object> f = Json.obj(fo);
                    int size = (int) Bin.toLong(f.get("size"));
                    long v = 0;
                    for (int k = 0; k < size; k++, bit++) v = (v << 1) | ((b[bit / 8] >> (7 - bit % 8)) & 1);
                    if (Bin.toBool(f.get("signed")) && size > 0 && (v & (1L << (size - 1))) != 0) v -= 1L << size;
                    out.put((String) f.get("name"), v);
                }
                return out;
            }
            default: throw new IllegalStateException("知らない型: " + kind);
        }
    }

    private Object readNative(String name, Bin.Reader r, List<Map<String, Object>> stack) {
        switch (name) {
            case "varint": return r.varint() & 0xffffffffL;
            case "varint64": return r.varint();
            case "varint128": return r.varint();
            case "zigzag32": return (long) r.zigzag32();
            case "zigzag64": return r.zigzag64();
            case "u8": return (long) r.u8();
            case "i8": return (long) r.i8();
            case "bool": return r.u8() != 0;
            case "lu16": return (long) r.u16le();
            case "li16": return (long) (short) r.u16le();
            case "u16": return (long) r.u16be();
            case "i16": return (long) (short) r.u16be();
            case "lu32": return r.i32le() & 0xffffffffL;
            case "li32": return (long) r.i32le();
            case "u32": return r.i32be() & 0xffffffffL;
            case "i32": return (long) r.i32be();
            case "lu64": case "li64": return r.i64le();
            case "u64": case "i64": return r.i64be();
            case "lf32": return (double) r.f32le();
            case "lf64": return r.f64le();
            case "f32": return (double) r.f32be();
            case "f64": return r.f64be();
            case "void": return null;
            case "uuid": return uuidString(r.bytes(16));
            case "restBuffer": return r.rest();
            case "nbt": return Nbt.read(r, true);
            case "lnbt": return Nbt.read(r, false);
            case "nbtLoop": { List<Object> l = new ArrayList<>(); while (r.remaining() > 0 && r.buf[r.pos] != 0) l.add(Nbt.read(r, true)); r.u8(); return l; }
            case "byterot": return r.u8() * (360.0 / 256);
            case "cstring": { int s = r.pos; while (r.buf[r.pos] != 0) r.pos++; String v = new String(r.buf, s, r.pos - s, java.nio.charset.StandardCharsets.UTF_8); r.pos++; return v; }
            default: throw new IllegalStateException("知らない基本の型: " + name);
        }
    }

    // ===== 書く =====
    public byte[] writePacket(String name, Map<String, Object> params) {
        Map<String, Object> pk = new LinkedHashMap<>();
        pk.put("name", name);
        pk.put("params", params);
        Bin.Writer w = new Bin.Writer();
        write("mcpe_packet", pk, w, new ArrayList<>());
        return w.toBytes();
    }

    public void write(Object type, Object value, Bin.Writer w, List<Map<String, Object>> stack) {
        if (type instanceof String) {
            String name = (String) type;
            Object def = types.get(name);
            if (def == null || "native".equals(def)) { writeNative(name, value, w); return; }
            write(def, value, w, stack);
            return;
        }
        List<Object> t = Json.arr(type);
        String kind = (String) t.get(0);
        Map<String, Object> opt = t.size() > 1 && t.get(1) instanceof Map ? Json.obj(t.get(1)) : null;
        switch (kind) {
            case "container": {
                Map<String, Object> obj = value instanceof Map ? Json.obj(value) : new LinkedHashMap<>();
                stack.add(obj);
                for (Object f : Json.arr(t.get(1))) {
                    Map<String, Object> field = Json.obj(f);
                    // (コマンドの一覧の「数の大きさ」: 書く物はなく、values_len から決めて覚えておく)
                    if (isEnumSize(field.get("type"))) { obj = new LinkedHashMap<>(obj); stack.set(stack.size() - 1, obj); obj.put((String) field.get("name"), enumSize(stack)); continue; }
                    Object v = Bin.toBool(field.get("anon")) ? obj : obj.get((String) field.get("name"));
                    write(field.get("type"), v, w, stack);
                }
                stack.remove(stack.size() - 1);
                return;
            }
            case "array":
            case "maybeIncompleteArray": {
                List<Object> list = value == null ? new ArrayList<>() : Json.arr(value);
                if (opt.containsKey("countType")) write(opt.get("countType"), (long) list.size(), w, stack);
                for (Object o : list) write(opt.get("type"), o, w, stack);
                return;
            }
            case "mapper": {
                Object raw = value;
                if (value instanceof Boolean) value = value.toString(); // (true/false は "true"/"false" として対応表を引く)
                if (value instanceof String) {
                    raw = null;
                    for (Map.Entry<String, Object> e : Json.obj(opt.get("mappings")).entrySet()) if (value.equals(e.getValue())) { raw = Long.parseLong(e.getKey()); break; }
                    if (raw == null) {
                        try { raw = Long.parseLong((String) value); } catch (NumberFormatException ex) { throw new IllegalArgumentException("mapper に無い値: " + value); }
                    }
                }
                write(opt.get("type"), raw, w, stack);
                return;
            }
            case "switch": {
                Object cmp = resolve((String) opt.get("compareTo"), stack);
                Object chosen = pick(opt, cmp);
                if (chosen != null) write(chosen, value, w, stack);
                return;
            }
            case "option": {
                if (value == null) { w.u8(0); return; }
                w.u8(1);
                write(t.get(1), value, w, stack);
                return;
            }
            case "pstring": {
                byte[] b = String.valueOf(value == null ? "" : value).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                write(opt.get("countType"), (long) b.length, w, stack);
                w.bytes(b);
                return;
            }
            case "buffer": {
                byte[] b = value == null ? new byte[0] : (byte[]) value;
                if (opt.containsKey("countType")) write(opt.get("countType"), (long) b.length, w, stack);
                w.bytes(b);
                return;
            }
            case "encapsulated": {
                if (value == null) { write(opt.get("lengthType"), 0L, w, stack); return; }
                Bin.Writer sub = new Bin.Writer();
                write(opt.get("type"), value, sub, stack);
                byte[] b = sub.toBytes();
                write(opt.get("lengthType"), (long) b.length, w, stack);
                w.bytes(b);
                return;
            }
            case "optionalOnRemaining": if (value != null) write(opt.get("type"), value, w, stack); return;
            case "bitflags": {
                long v = 0;
                if (value instanceof Map) {
                    Map<String, Object> m = Json.obj(value);
                    boolean any = false;
                    Object flags = opt.get("flags");
                    if (flags instanceof List) { List<Object> names = Json.arr(flags); for (int i = 0; i < names.size(); i++) if (m.containsKey(String.valueOf(names.get(i)))) { any = true; if (Bin.toBool(m.get(String.valueOf(names.get(i))))) v |= 1L << i; } }
                    else for (Map.Entry<String, Object> e : Json.obj(flags).entrySet()) if (m.containsKey(e.getKey())) { any = true; if (Bin.toBool(m.get(e.getKey()))) v |= Bin.toLong(e.getValue()); }
                    if (!any && m.containsKey("_value")) v = Nbt.long64(m.get("_value"));
                } else if (value != null) v = Nbt.long64(value);
                write(opt.get("type"), v, w, stack);
                return;
            }
            case "bitfield": {
                List<Object> fields = Json.arr(t.get(1));
                int bits = 0; for (Object f : fields) bits += (int) Bin.toLong(Json.obj(f).get("size"));
                byte[] b = new byte[bits / 8];
                Map<String, Object> m = value instanceof Map ? Json.obj(value) : new HashMap<>();
                int bit = 0;
                for (Object fo : fields) {
                    Map<String, Object> f = Json.obj(fo);
                    int size = (int) Bin.toLong(f.get("size"));
                    long v = Bin.toLong(m.get((String) f.get("name")));
                    for (int k = size - 1; k >= 0; k--, bit++) if (((v >> k) & 1) != 0) b[bit / 8] |= (byte) (1 << (7 - bit % 8));
                }
                w.bytes(b);
                return;
            }
            default: throw new IllegalStateException("知らない型: " + kind);
        }
    }

    private void writeNative(String name, Object v, Bin.Writer w) {
        switch (name) {
            case "varint": w.varint(Bin.toLong(v) & 0xffffffffL); return;
            case "varint64": case "varint128": w.varint(Nbt.long64(v)); return;
            case "zigzag32": w.zigzag32((int) Bin.toLong(v)); return;
            case "zigzag64": w.zigzag64(Nbt.long64(v)); return;
            case "u8": case "i8": w.u8((int) Bin.toLong(v)); return;
            case "bool": w.u8(Bin.toBool(v) ? 1 : 0); return;
            case "lu16": case "li16": w.u16le((int) Bin.toLong(v)); return;
            case "u16": case "i16": w.u16be((int) Bin.toLong(v)); return;
            case "lu32": case "li32": w.i32le((int) Bin.toLong(v)); return;
            case "u32": case "i32": w.i32be((int) Bin.toLong(v)); return;
            case "lu64": case "li64": w.i64le(Nbt.long64(v)); return;
            case "u64": case "i64": w.i64be(Nbt.long64(v)); return;
            case "lf32": w.f32le((float) Bin.toDouble(v)); return;
            case "lf64": w.f64le(Bin.toDouble(v)); return;
            case "f32": w.f32be((float) Bin.toDouble(v)); return;
            case "f64": w.f64be(Bin.toDouble(v)); return;
            case "void": return;
            case "uuid": w.bytes(uuidBytes(v == null ? "00000000-0000-0000-0000-000000000000" : String.valueOf(v))); return;
            case "restBuffer": if (v != null) w.bytes((byte[]) v); return;
            case "nbt": Nbt.write(w, v == null ? Nbt.emptyCompound() : v, true); return;
            case "lnbt": Nbt.write(w, v == null ? Nbt.emptyCompound() : v, false); return;
            case "nbtLoop": { if (v != null) for (Object o : Json.arr(v)) Nbt.write(w, o, true); w.u8(0); return; }
            case "byterot": w.u8((int) (Bin.toDouble(v) / (360.0 / 256))); return;
            case "cstring": w.bytes(String.valueOf(v).getBytes(java.nio.charset.StandardCharsets.UTF_8)); w.u8(0); return;
            default: throw new IllegalStateException("知らない基本の型: " + name);
        }
    }

    // ===== 手伝い =====
    static boolean isEnumSize(Object type) {
        if ("enum_size_based_on_values_len".equals(type)) return true;
        return type instanceof List && !Json.arr(type).isEmpty() && "enum_size_based_on_values_len".equals(Json.arr(type).get(0));
    }

    /** values_len の大きさで、番号を 1・2・4 バイトのどれで書くか */
    static String enumSize(List<Map<String, Object>> stack) {
        long n = 0;
        for (int i = stack.size() - 1; i >= 0; i--) {
            Object v = stack.get(i).get("values_len");
            if (v == null && stack.get(i).get("enum_values") instanceof List) v = (long) Json.arr(stack.get(i).get("enum_values")).size();
            if (v != null) { n = Bin.toLong(v); break; }
        }
        return n <= 0x100 ? "byte" : n <= 0x10000 ? "short" : "int";
    }

    /** switch の compareTo の場所を探す("名前"・"../名前"・"/全体の値"・"a/b") */
    private Object resolve(String path, List<Map<String, Object>> stack) {
        if (path.startsWith("/")) return globals.get(path.substring(1));
        int level = stack.size() - 1;
        String p = path;
        while (p.startsWith("../")) { level--; p = p.substring(3); }
        if (level < 0) return null;
        Object cur = stack.get(level);
        for (String part : p.split("[/.]")) { // (「input_data.block_action」のように . で区切る書き方もある)
            if (cur instanceof Map) cur = Json.obj(cur).get(part);
            else return null;
        }
        return cur;
    }

    private Object pick(Map<String, Object> opt, Object cmp) {
        Map<String, Object> fields = Json.obj(opt.get("fields"));
        String key = cmp == null ? "undefined" : cmp instanceof Boolean ? cmp.toString() : cmp instanceof Number ? String.valueOf(((Number) cmp).longValue()) : String.valueOf(cmp);
        if (fields.containsKey(key)) return fields.get(key);
        // ("/ShieldItemID" のように、全体の値と比べる書き方)
        for (Map.Entry<String, Object> e : fields.entrySet()) {
            if (e.getKey().startsWith("/")) {
                Object g = globals.get(e.getKey().substring(1));
                if (g != null && String.valueOf(Bin.toLong(g)).equals(key)) return e.getValue();
            }
        }
        return opt.get("default");
    }

    static String uuidString(byte[] b) {
        String h = Bin.hex(b);
        return h.substring(0, 8) + "-" + h.substring(8, 12) + "-" + h.substring(12, 16) + "-" + h.substring(16, 20) + "-" + h.substring(20);
    }

    static byte[] uuidBytes(String s) { return Bin.unhex(s.replace("-", "")); }
}
