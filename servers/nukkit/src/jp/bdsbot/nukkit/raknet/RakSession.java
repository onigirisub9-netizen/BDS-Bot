package jp.bdsbot.nukkit.raknet;

import jp.bdsbot.nukkit.util.Bin;

import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.Consumer;

/** 1人分の RakNet のつながり(届いた返事・送り直し・順番そろえ・分割の組み立て) */
public final class RakSession {
    final RakServer server;
    public final SocketAddress address;
    final int mtu;
    final long clientGuid;
    volatile boolean closed = false;
    boolean connected = false;
    long lastReceive = System.currentTimeMillis();
    final long born = System.currentTimeMillis();
    private long splitBytes = 0;

    /** 届いたゲームのパケット(0xFE の後ろ)を渡す先 */
    public volatile Consumer<byte[]> onPacket = b -> {};
    public volatile Runnable onClose = () -> {};

    // ---- 受け取り ----
    private final TreeSet<Integer> ackQueue = new TreeSet<>();
    private final TreeSet<Integer> nackQueue = new TreeSet<>();
    private int highestSeq = -1;
    private final BitSet receivedReliable = new BitSet();
    private int reliableBase = 0; // これより前の番号は全部届いた
    private int expectedOrder = 0;
    private final Map<Integer, byte[]> orderWait = new HashMap<>();
    private final Map<Integer, byte[][]> splits = new HashMap<>();

    // ---- 送り ----
    private final ConcurrentLinkedQueue<byte[]> outGame = new ConcurrentLinkedQueue<>();
    private int sendSeq = 0;
    private int sendReliable = 0;
    private int sendOrder = 0;
    private int splitId = 0;
    private final ArrayDeque<byte[]> outFrames = new ArrayDeque<>();
    private final Map<Integer, Sent> recovery = new HashMap<>();

    // (溜めすぎないための上限。こえたら、その相手を切る)
    static final int MAX_SPLITS = 64, MAX_ORDER_WAIT = 4096, MAX_OUT_FRAMES = 32768, MAX_RECOVERY = 8192;
    /** 24bit の番号の差(一周しても正しく比べる) */
    static int diff24(int a, int b) { int d = (a - b) & 0xffffff; return d >= 0x800000 ? d - 0x1000000 : d; }

    static final class Sent { byte[] data; long at; List<byte[]> frames; Sent(byte[] d, long at, List<byte[]> f) { data = d; this.at = at; frames = f; } }

    RakSession(RakServer server, SocketAddress address, int mtu, long clientGuid) {
        this.server = server;
        this.address = address;
        this.mtu = mtu;
        this.clientGuid = clientGuid;
    }

    public String ip() { return ((InetSocketAddress) address).getAddress().getHostAddress(); }

    // ===== 受け取る =====
    synchronized void receive(byte[] data) {
        if (data.length > mtu + 100) return; // (MTU より大きいものは捨てる)
        lastReceive = System.currentTimeMillis();
        int flags = data[0] & 0xff;
        Bin.Reader r = new Bin.Reader(data);
        r.u8();
        if ((flags & 0x40) != 0) { // ACK
            for (int seq : readRanges(r)) recovery.remove(seq);
            return;
        }
        if ((flags & 0x20) != 0) { // NACK: すぐ送り直す
            for (int seq : readRanges(r)) {
                Sent s = recovery.remove(seq);
                if (s != null) for (byte[] f : s.frames) outFrames.addFirst(f);
            }
            return;
        }
        if ((flags & 0x80) == 0) return;
        int seq = r.u24le();
        if (ackQueue.size() < 4096) ackQueue.add(seq);
        int gap = highestSeq < 0 ? 0 : diff24(seq, highestSeq);
        if (gap > 1) for (int k = 1; k < gap && nackQueue.size() < 512; k++) nackQueue.add((highestSeq + k) & 0xffffff);
        nackQueue.remove(seq);
        if (highestSeq < 0 || gap > 0) highestSeq = seq;
        while (r.remaining() > 0) readFrame(r);
    }

    private List<Integer> readRanges(Bin.Reader r) {
        List<Integer> out = new ArrayList<>();
        int n = r.u16be();
        for (int i = 0; i < n; i++) {
            boolean single = r.u8() != 0;
            int start = r.u24le();
            int end = single ? start : r.u24le();
            for (int s = start; s <= end && out.size() < 8192; s++) out.add(s);
        }
        return out;
    }

    private void readFrame(Bin.Reader r) {
        int flags = r.u8();
        int reliability = (flags >> 5) & 7;
        boolean split = (flags & 0x10) != 0;
        int length = (r.u16be() + 7) / 8;
        int reliableIndex = -1;
        if (reliability == 2 || reliability == 3 || reliability == 4 || reliability == 6 || reliability == 7) reliableIndex = r.u24le();
        if (reliability == 1 || reliability == 4) r.u24le(); // sequence index
        int orderIndex = -1;
        if (reliability == 1 || reliability == 3 || reliability == 4 || reliability == 7) { orderIndex = r.u24le(); r.u8(); }
        int splitCount = 0, sId = 0, splitIndex = 0;
        if (split) { splitCount = r.i32be(); sId = r.u16be(); splitIndex = r.i32be(); }
        byte[] body = r.bytes(length);

        if (reliableIndex >= 0) {
            int off = diff24(reliableIndex, reliableBase);
            if (off < 0 || off > 1 << 16) return; // (古い・先すぎる番号: 同じものが2回届いたか、おかしな番号)
            if (receivedReliable.get(off)) return;
            receivedReliable.set(off);
            // 窓を前に進める
            int shift = receivedReliable.nextClearBit(0);
            if (shift > 1024) { reliableBase = (reliableBase + shift) & 0xffffff; BitSet b = receivedReliable.get(shift, Math.max(shift, receivedReliable.length())); receivedReliable.clear(); receivedReliable.or(b); }
        }
        if (split) {
            if (splitCount <= 0 || splitCount > 4096 || splitIndex < 0 || splitIndex >= splitCount) return;
            if (!splits.containsKey(sId) && splits.size() >= MAX_SPLITS) { close(); return; } // (組み立て途中が多すぎる)
            final int cnt = splitCount;
            byte[][] parts = splits.computeIfAbsent(sId, k -> new byte[cnt][]);
            if (parts.length != splitCount) return;
            if (parts[splitIndex] == null) splitBytes += body.length;
            if (splitBytes > 8 * 1024 * 1024) { close(); return; } // (組み立て途中の合計が大きすぎる)
            parts[splitIndex] = body;
            for (byte[] p : parts) if (p == null) return;
            splits.remove(sId);
            for (byte[] p : parts) splitBytes -= p.length;
            int total = 0; for (byte[] p : parts) total += p.length;
            body = new byte[total];
            int o = 0; for (byte[] p : parts) { System.arraycopy(p, 0, body, o, p.length); o += p.length; }
        }
        if (reliability == 3 || reliability == 7) {
            // 順番どおりに渡す(先に来たものは待たせる。番号は 24bit で一周する)
            int d = diff24(orderIndex, expectedOrder);
            if (d < 0) return;
            if (d > 0 && (d > MAX_ORDER_WAIT || orderWait.size() >= MAX_ORDER_WAIT)) { close(); return; }
            orderWait.put(orderIndex, body);
            while (orderWait.containsKey(expectedOrder)) { byte[] b = orderWait.remove(expectedOrder); expectedOrder = (expectedOrder + 1) & 0xffffff; handlePacket(b); }
        } else handlePacket(body);
    }

    private void handlePacket(byte[] body) {
        if (body.length == 0) return;
        int id = body[0] & 0xff;
        Bin.Reader r = new Bin.Reader(body);
        r.u8();
        switch (id) {
            case 0x09: { // Connection Request
                r.i64be();
                long time = r.i64be();
                Bin.Writer w = new Bin.Writer();
                w.u8(0x10);
                RakServer.writeAddress(w, (InetSocketAddress) address);
                w.u16be(0);
                InetSocketAddress dummy = new InetSocketAddress("0.0.0.0", 0);
                for (int i = 0; i < 20; i++) RakServer.writeAddress(w, dummy);
                w.i64be(time).i64be(System.currentTimeMillis());
                queueFrame(w.toBytes(), false);
                return;
            }
            case 0x13: // New Incoming Connection
                if (!connected) { connected = true; server.connected(this); }
                return;
            case 0x00: { // Connected Ping
                long time = r.i64be();
                Bin.Writer w = new Bin.Writer();
                w.u8(0x03).i64be(time).i64be(System.currentTimeMillis());
                queueFrame(w.toBytes(), false);
                return;
            }
            case 0x15: // Disconnect
                close();
                return;
            case 0xfe:
                if (connected) { try { onPacket.accept(r.rest()); } catch (Exception e) { System.out.println("⚠️ パケットの処理でエラー: " + e); e.printStackTrace(); } }
                return;
            default:
        }
    }

    // ===== 送る =====
    /** ゲームのパケット(0xFE を付けて)を、届くことと順番を守って送る */
    public void sendGame(byte[] payload) {
        byte[] b = new byte[payload.length + 1];
        b[0] = (byte) 0xfe;
        System.arraycopy(payload, 0, b, 1, payload.length);
        outGame.add(b);
    }

    private synchronized void queueFrame(byte[] body, boolean ordered) {
        int maxBody = mtu - 60;
        if (body.length <= maxBody) { outFrames.add(frame(body, ordered ? sendOrder++ : -1, false, 0, 0, 0)); return; }
        int count = (body.length + maxBody - 1) / maxBody;
        int id = splitId++ & 0xffff;
        int order = ordered ? sendOrder++ : -1;
        for (int i = 0; i < count; i++) {
            int off = i * maxBody, len = Math.min(maxBody, body.length - off);
            byte[] part = new byte[len];
            System.arraycopy(body, off, part, 0, len);
            outFrames.add(frame(part, order, true, count, id, i));
        }
    }

    private byte[] frame(byte[] body, int order, boolean split, int count, int id, int index) {
        Bin.Writer w = new Bin.Writer(body.length + 24);
        int reliability = order >= 0 ? 3 : 2;
        w.u8((reliability << 5) | (split ? 0x10 : 0));
        w.u16be(body.length * 8);
        w.u24le(sendReliable++);
        if (order >= 0) { w.u24le(order); w.u8(0); }
        if (split) { w.i32be(count); w.u16be(id); w.i32be(index); }
        w.bytes(body);
        return w.toBytes();
    }

    synchronized void tick(long now) {
        if (closed) return;
        if (now - lastReceive > 15000) { close(); return; }
        if (!connected && now - born > 10000) { close(); return; } // (つなぐ手順が10秒で終わらない)
        byte[] g;
        while ((g = outGame.poll()) != null) queueFrame(g, true);
        // 返事(ACK)が来ないまま溜まりすぎた相手は切る
        if (outFrames.size() > MAX_OUT_FRAMES || recovery.size() > MAX_RECOVERY) { close(); return; }
        // 届いた返事
        // (返事は MTU に収まるように分けて送る)
        while (!ackQueue.isEmpty()) server.send(ranges(0xc0, ackQueue, (mtu - 40) / 7), address);
        while (!nackQueue.isEmpty()) server.send(ranges(0xa0, nackQueue, (mtu - 40) / 7), address);
        // 返事のないものは送り直す
        Iterator<Map.Entry<Integer, Sent>> it = recovery.entrySet().iterator();
        List<byte[]> resend = new ArrayList<>();
        while (it.hasNext()) {
            Sent s = it.next().getValue();
            if (now - s.at > 800) { resend.addAll(s.frames); it.remove(); }
        }
        for (int i = resend.size() - 1; i >= 0; i--) outFrames.addFirst(resend.get(i));
        // 詰めて送る
        int sent = 0;
        while (!outFrames.isEmpty() && sent < 64) {
            Bin.Writer w = new Bin.Writer(mtu);
            List<byte[]> frames = new ArrayList<>();
            int seq = sendSeq++ & 0xffffff;
            w.u8(0x84).u24le(seq);
            while (!outFrames.isEmpty() && w.size() + outFrames.peek().length <= mtu - 28) { byte[] f = outFrames.poll(); w.bytes(f); frames.add(f); }
            if (frames.isEmpty()) { byte[] f = outFrames.poll(); w.bytes(f); frames.add(f); }
            byte[] d = w.toBytes();
            recovery.put(seq, new Sent(d, now, frames));
            server.send(d, address);
            sent++;
        }
    }

    /** 番号の並びを返事の形にする(最大 maxRanges 個。使った番号は seqs から消す) */
    private static byte[] ranges(int id, TreeSet<Integer> seqs, int maxRanges) {
        List<int[]> rs = new ArrayList<>();
        int start = -1, prev = -1;
        Iterator<Integer> it = seqs.iterator();
        while (it.hasNext()) {
            int s = it.next();
            if (start >= 0 && s != prev + 1 && rs.size() + 1 >= maxRanges) break;
            it.remove();
            if (start < 0) { start = s; prev = s; continue; }
            if (s == prev + 1) { prev = s; continue; }
            rs.add(new int[] { start, prev }); start = s; prev = s;
        }
        if (start >= 0) rs.add(new int[] { start, prev });
        Bin.Writer w = new Bin.Writer();
        w.u8(id).u16be(rs.size());
        for (int[] r : rs) {
            if (r[0] == r[1]) { w.u8(1).u24le(r[0]); }
            else { w.u8(0).u24le(r[0]).u24le(r[1]); }
        }
        return w.toBytes();
    }

    public void disconnect() {
        if (closed) return;
        queueFrame(new byte[] { 0x15 }, false);
        tick(System.currentTimeMillis());
        close();
    }

    void close() {
        if (closed) return;
        closed = true;
        server.sessions.remove(address, this);
        try { onClose.run(); } catch (Exception ignored) {}
    }
}
