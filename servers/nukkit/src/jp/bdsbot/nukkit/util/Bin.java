package jp.bdsbot.nukkit.util;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;

/** バイト列の読み書き(リトルエンディアン・ビッグエンディアン・varint) */
public final class Bin {
    private Bin() {}

    /** 読む側 */
    public static final class Reader {
        public final byte[] buf;
        public int pos;
        public final int end;
        public Reader(byte[] buf) { this(buf, 0, buf.length); }
        public Reader(byte[] buf, int pos, int end) { this.buf = buf; this.pos = pos; this.end = end; }
        public int remaining() { return end - pos; }
        private void need(int n) { if (pos + n > end) throw new IndexOutOfBoundsException("データが足りない: " + n + " 必要, 残り " + (end - pos)); }
        public int u8() { need(1); return buf[pos++] & 0xff; }
        public int i8() { need(1); return buf[pos++]; }
        public byte[] bytes(int n) { need(n); byte[] b = new byte[n]; System.arraycopy(buf, pos, b, 0, n); pos += n; return b; }
        public byte[] rest() { return bytes(end - pos); }
        public int u16be() { need(2); int v = ((buf[pos] & 0xff) << 8) | (buf[pos + 1] & 0xff); pos += 2; return v; }
        public int u16le() { need(2); int v = (buf[pos] & 0xff) | ((buf[pos + 1] & 0xff) << 8); pos += 2; return v; }
        public int u24le() { need(3); int v = (buf[pos] & 0xff) | ((buf[pos + 1] & 0xff) << 8) | ((buf[pos + 2] & 0xff) << 16); pos += 3; return v; }
        public int i32be() { need(4); int v = ((buf[pos] & 0xff) << 24) | ((buf[pos + 1] & 0xff) << 16) | ((buf[pos + 2] & 0xff) << 8) | (buf[pos + 3] & 0xff); pos += 4; return v; }
        public int i32le() { need(4); int v = (buf[pos] & 0xff) | ((buf[pos + 1] & 0xff) << 8) | ((buf[pos + 2] & 0xff) << 16) | ((buf[pos + 3] & 0xff) << 24); pos += 4; return v; }
        public long i64le() { long lo = i32le() & 0xffffffffL; long hi = i32le() & 0xffffffffL; return (hi << 32) | lo; }
        public long i64be() { long hi = i32be() & 0xffffffffL; long lo = i32be() & 0xffffffffL; return (hi << 32) | lo; }
        public float f32le() { return Float.intBitsToFloat(i32le()); }
        public double f64le() { return Double.longBitsToDouble(i64le()); }
        public float f32be() { return Float.intBitsToFloat(i32be()); }
        public double f64be() { return Double.longBitsToDouble(i64be()); }
        public long varint() {
            long v = 0; int shift = 0;
            while (true) {
                int b = u8();
                v |= (long) (b & 0x7f) << shift;
                if ((b & 0x80) == 0) return v;
                shift += 7;
                if (shift > 63) throw new IllegalStateException("varint が長すぎる");
            }
        }
        public int varint32() { return (int) varint(); }
        public int zigzag32() { long v = varint() & 0xffffffffL; return (int) ((v >>> 1) ^ -(v & 1)); }
        public long zigzag64() { long v = varint(); return (v >>> 1) ^ -(v & 1); }
        public String str(int len) { return new String(bytes(len), StandardCharsets.UTF_8); }
    }

    /** 書く側 */
    public static final class Writer {
        private final ByteArrayOutputStream out;
        public Writer() { out = new ByteArrayOutputStream(256); }
        public Writer(int size) { out = new ByteArrayOutputStream(size); }
        public int size() { return out.size(); }
        public byte[] toBytes() { return out.toByteArray(); }
        public Writer u8(int v) { out.write(v & 0xff); return this; }
        public Writer bytes(byte[] b) { out.write(b, 0, b.length); return this; }
        public Writer bytes(byte[] b, int off, int len) { out.write(b, off, len); return this; }
        public Writer u16be(int v) { u8(v >>> 8); return u8(v); }
        public Writer u16le(int v) { u8(v); return u8(v >>> 8); }
        public Writer u24le(int v) { u8(v); u8(v >>> 8); return u8(v >>> 16); }
        public Writer i32be(int v) { u8(v >>> 24); u8(v >>> 16); u8(v >>> 8); return u8(v); }
        public Writer i32le(int v) { u8(v); u8(v >>> 8); u8(v >>> 16); return u8(v >>> 24); }
        public Writer i64le(long v) { i32le((int) v); return i32le((int) (v >>> 32)); }
        public Writer i64be(long v) { i32be((int) (v >>> 32)); return i32be((int) v); }
        public Writer f32le(float v) { return i32le(Float.floatToIntBits(v)); }
        public Writer f64le(double v) { return i64le(Double.doubleToLongBits(v)); }
        public Writer f32be(float v) { return i32be(Float.floatToIntBits(v)); }
        public Writer f64be(double v) { return i64be(Double.doubleToLongBits(v)); }
        public Writer varint(long v) {
            while ((v & ~0x7fL) != 0) { u8((int) ((v & 0x7f) | 0x80)); v >>>= 7; }
            return u8((int) v);
        }
        public Writer varint32(int v) { return varint(v & 0xffffffffL); }
        public Writer zigzag32(int v) { return varint(((v << 1) ^ (v >> 31)) & 0xffffffffL); }
        public Writer zigzag64(long v) { return varint((v << 1) ^ (v >> 63)); }
        public Writer str(String s) { byte[] b = s.getBytes(StandardCharsets.UTF_8); varint32(b.length); return bytes(b); }
    }

    // ---- 数をそろえる(JSON から来た値・文字・大きな整数) ----
    public static long toLong(Object v) {
        if (v == null) return 0;
        if (v instanceof Number) return v instanceof BigInteger ? ((BigInteger) v).longValue() : ((Number) v).longValue();
        if (v instanceof Boolean) return ((Boolean) v) ? 1 : 0;
        if (v instanceof String) { String s = (String) v; if (s.isEmpty()) return 0; return new BigInteger(s).longValue(); }
        throw new IllegalArgumentException("数でない: " + v);
    }
    public static double toDouble(Object v) {
        if (v == null) return 0;
        if (v instanceof Number) return ((Number) v).doubleValue();
        if (v instanceof String) return Double.parseDouble((String) v);
        if (v instanceof Boolean) return ((Boolean) v) ? 1 : 0;
        throw new IllegalArgumentException("数でない: " + v);
    }
    public static boolean toBool(Object v) {
        if (v instanceof Boolean) return (Boolean) v;
        if (v instanceof Number) return ((Number) v).longValue() != 0;
        if (v instanceof String) return "true".equals(v);
        return v != null;
    }

    public static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(String.format("%02x", x & 0xff));
        return s.toString();
    }
    public static byte[] unhex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return b;
    }
}
