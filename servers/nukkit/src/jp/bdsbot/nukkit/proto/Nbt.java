package jp.bdsbot.nukkit.proto;

import jp.bdsbot.nukkit.util.Bin;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * NBT(統合版のデータの形)の読み書き。値は prismarine-nbt と同じ形:
 *   { "type": "compound", "name": "", "value": { "キー": { "type": "int", "value": 1 }, ... } }
 * varint=true: 通信用(数や長さが varint)。false: ふつうのリトルエンディアン(lnbt)
 */
public final class Nbt {
    private Nbt() {}
    static final String[] NAMES = { "end", "byte", "short", "int", "long", "float", "double", "byteArray", "string", "list", "compound", "intArray", "longArray" };

    static int id(String type) { for (int i = 0; i < NAMES.length; i++) if (NAMES[i].equals(type)) return i; throw new IllegalArgumentException("知らない NBT の型: " + type); }

    // ---- 読む ----
    public static Map<String, Object> read(Bin.Reader r, boolean varint) {
        int t = r.u8();
        Map<String, Object> root = new LinkedHashMap<>();
        if (t == 0) { root.put("type", "end"); return root; }
        root.put("type", NAMES[t]);
        root.put("name", readString(r, varint));
        root.put("value", readPayload(r, t, varint));
        return root;
    }

    static String readString(Bin.Reader r, boolean varint) { int len = varint ? (int) r.varint() : r.u16le(); return r.str(len); }

    static Object readPayload(Bin.Reader r, int t, boolean v) {
        switch (t) {
            case 1: return (long) r.i8();
            case 2: return (long) (short) r.u16le();
            case 3: return (long) (v ? r.zigzag32() : r.i32le());
            case 4: return v ? r.zigzag64() : r.i64le();
            case 5: return (double) r.f32le();
            case 6: return r.f64le();
            case 7: { int n = v ? r.zigzag32() : r.i32le(); return r.bytes(n); }
            case 8: return readString(r, v);
            case 9: {
                int et = r.u8();
                int n = v ? r.zigzag32() : r.i32le();
                List<Object> items = new ArrayList<>();
                for (int i = 0; i < n; i++) items.add(readPayload(r, et, v));
                Map<String, Object> list = new LinkedHashMap<>();
                list.put("type", NAMES[et]);
                list.put("value", items);
                return list;
            }
            case 10: {
                Map<String, Object> m = new LinkedHashMap<>();
                while (true) {
                    int ct = r.u8();
                    if (ct == 0) break;
                    String name = readString(r, v);
                    Map<String, Object> tag = new LinkedHashMap<>();
                    tag.put("type", NAMES[ct]);
                    tag.put("value", readPayload(r, ct, v));
                    m.put(name, tag);
                }
                return m;
            }
            case 11: { int n = v ? r.zigzag32() : r.i32le(); List<Object> a = new ArrayList<>(); for (int i = 0; i < n; i++) a.add((long) (v ? r.zigzag32() : r.i32le())); return a; }
            case 12: { int n = v ? r.zigzag32() : r.i32le(); List<Object> a = new ArrayList<>(); for (int i = 0; i < n; i++) a.add(v ? r.zigzag64() : r.i64le()); return a; }
            default: throw new IllegalArgumentException("知らない NBT の型の番号: " + t);
        }
    }

    // ---- 書く ----
    @SuppressWarnings("unchecked")
    public static void write(Bin.Writer w, Object tagObj, boolean varint) {
        Map<String, Object> tag = (Map<String, Object>) tagObj;
        String type = String.valueOf(tag.get("type"));
        if ("end".equals(type)) { w.u8(0); return; }
        int t = id(type);
        w.u8(t);
        writeString(w, tag.get("name") == null ? "" : String.valueOf(tag.get("name")), varint);
        writePayload(w, t, tag.get("value"), varint);
    }

    static void writeString(Bin.Writer w, String s, boolean v) {
        byte[] b = s.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        if (v) w.varint32(b.length); else w.u16le(b.length);
        w.bytes(b);
    }

    @SuppressWarnings("unchecked")
    static void writePayload(Bin.Writer w, int t, Object val, boolean v) {
        switch (t) {
            case 1: w.u8((int) Bin.toLong(val)); return;
            case 2: w.u16le((int) Bin.toLong(val)); return;
            case 3: if (v) w.zigzag32((int) Bin.toLong(val)); else w.i32le((int) Bin.toLong(val)); return;
            case 4: { long l = long64(val); if (v) w.zigzag64(l); else w.i64le(l); return; }
            case 5: w.f32le((float) Bin.toDouble(val)); return;
            case 6: w.f64le(Bin.toDouble(val)); return;
            case 7: { byte[] b = val instanceof byte[] ? (byte[]) val : listBytes((List<Object>) val); if (v) w.zigzag32(b.length); else w.i32le(b.length); w.bytes(b); return; }
            case 8: writeString(w, String.valueOf(val), v); return;
            case 9: {
                Map<String, Object> list = (Map<String, Object>) val;
                String et = String.valueOf(list.get("type"));
                List<Object> items = (List<Object>) list.get("value");
                int eid = items == null || items.isEmpty() ? ("end".equals(et) ? 0 : id(et)) : id(et);
                w.u8(eid);
                int n = items == null ? 0 : items.size();
                if (v) w.zigzag32(n); else w.i32le(n);
                if (items != null) for (Object o : items) writePayload(w, eid, o, v);
                return;
            }
            case 10: {
                Map<String, Object> m = (Map<String, Object>) val;
                for (Map.Entry<String, Object> e : m.entrySet()) {
                    Map<String, Object> child = (Map<String, Object>) e.getValue();
                    int ct = id(String.valueOf(child.get("type")));
                    w.u8(ct);
                    writeString(w, e.getKey(), v);
                    writePayload(w, ct, child.get("value"), v);
                }
                w.u8(0);
                return;
            }
            case 11: { List<Object> a = (List<Object>) val; if (v) w.zigzag32(a.size()); else w.i32le(a.size()); for (Object o : a) { if (v) w.zigzag32((int) Bin.toLong(o)); else w.i32le((int) Bin.toLong(o)); } return; }
            case 12: { List<Object> a = (List<Object>) val; if (v) w.zigzag32(a.size()); else w.i32le(a.size()); for (Object o : a) { long l = long64(o); if (v) w.zigzag64(l); else w.i64le(l); } return; }
            default: throw new IllegalArgumentException("知らない NBT の型の番号: " + t);
        }
    }

    /** 64bit の数: [上32bit, 下32bit] の形・BigInteger・Long */
    @SuppressWarnings("unchecked")
    public static long long64(Object val) {
        if (val instanceof List) { List<Object> p = (List<Object>) val; return (Bin.toLong(p.get(0)) << 32) | (Bin.toLong(p.get(1)) & 0xffffffffL); }
        if (val instanceof BigInteger) return ((BigInteger) val).longValue();
        return Bin.toLong(val);
    }

    static byte[] listBytes(List<Object> l) { byte[] b = new byte[l.size()]; for (int i = 0; i < b.length; i++) b[i] = (byte) Bin.toLong(l.get(i)); return b; }

    // 作る手伝い
    public static Map<String, Object> tag(String type, Object value) { Map<String, Object> m = new LinkedHashMap<>(); m.put("type", type); m.put("value", value); return m; }
    public static Map<String, Object> emptyCompound() { Map<String, Object> m = tag("compound", new LinkedHashMap<String, Object>()); m.put("name", ""); return m; }
}
