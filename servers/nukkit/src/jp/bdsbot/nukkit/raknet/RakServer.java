package jp.bdsbot.nukkit.raknet;

import jp.bdsbot.nukkit.util.Bin;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * RakNet の受け口(統合版の UDP の通信)。一から書いたもの。
 *   - 一覧に出るための ping への返事(Unconnected Pong)
 *   - つなぐ手順(Open Connection Request 1/2 → Reply 1/2)
 *   - つないだあとは RakSession が、届いた・届かないの返事(ACK/NACK)・送り直し・順番・分割を受け持つ
 */
public final class RakServer {
    static final byte[] MAGIC = Bin.unhex("00ffff00fefefefefdfdfdfd12345678");
    public static final int PROTOCOL = 11;

    final DatagramSocket socket;
    public final long guid = new Random().nextLong();
    final Map<SocketAddress, RakSession> sessions = new ConcurrentHashMap<>();
    private final Supplier<String> motd;
    private final Consumer<RakSession> onConnect;
    private volatile boolean running = true;
    public int maxMtu = 1400;
    static final int MAX_SESSIONS = 256, MAX_PER_IP = 16;

    /** motd: 一覧に出す文(MCPE;名前;プロトコル;版;人数;最大;…)。onConnect: 新しい人がつながったとき */
    public RakServer(int port, Supplier<String> motd, Consumer<RakSession> onConnect) throws Exception {
        this.socket = new DatagramSocket(new InetSocketAddress("0.0.0.0", port));
        this.socket.setReceiveBufferSize(1 << 20);
        this.socket.setSendBufferSize(1 << 20);
        this.motd = motd;
        this.onConnect = onConnect;
        Thread rx = new Thread(this::receiveLoop, "raknet-受け取り");
        rx.setDaemon(true);
        rx.start();
        Thread tick = new Thread(this::tickLoop, "raknet-tick");
        tick.setDaemon(true);
        tick.start();
    }

    public void close() {
        running = false;
        for (RakSession s : sessions.values()) s.disconnect();
        socket.close();
    }

    void send(byte[] data, SocketAddress to) {
        try { socket.send(new DatagramPacket(data, data.length, to)); } catch (Exception ignored) {}
    }

    private void tickLoop() {
        while (running) {
            long now = System.currentTimeMillis();
            for (RakSession s : sessions.values()) {
                try { s.tick(now); } catch (Exception e) { e.printStackTrace(); }
                if (s.closed) sessions.remove(s.address, s);
            }
            try { Thread.sleep(10); } catch (InterruptedException e) { return; }
        }
    }

    private void receiveLoop() {
        byte[] buf = new byte[2048];
        while (running) {
            try {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                socket.receive(p);
                byte[] data = new byte[p.getLength()];
                System.arraycopy(p.getData(), p.getOffset(), data, 0, data.length);
                handle(data, p.getSocketAddress());
            } catch (Exception e) {
                if (running) System.out.println("⚠️ RakNet の受け取りのエラー: " + e);
            }
        }
    }

    private void handle(byte[] data, SocketAddress from) {
        if (data.length == 0) return;
        RakSession s = sessions.get(from);
        int id = data[0] & 0xff;
        if (s != null && (id & 0x80) != 0) { s.receive(data); return; }
        Bin.Reader r = new Bin.Reader(data);
        r.u8();
        switch (id) {
            case 0x01: case 0x02: { // Unconnected Ping
                long time = r.i64be();
                byte[] name = motd.get().getBytes(java.nio.charset.StandardCharsets.UTF_8);
                Bin.Writer w = new Bin.Writer();
                w.u8(0x1c).i64be(time).i64be(guid).bytes(MAGIC).u16be(name.length).bytes(name);
                send(w.toBytes(), from);
                return;
            }
            case 0x05: { // Open Connection Request 1
                r.bytes(16);
                int protocol = r.u8();
                if (protocol != PROTOCOL && protocol != 10) {
                    Bin.Writer w = new Bin.Writer();
                    w.u8(0x19).u8(PROTOCOL).bytes(MAGIC).i64be(guid);
                    send(w.toBytes(), from);
                    return;
                }
                int mtu = Math.min(data.length + 28, maxMtu);
                Bin.Writer w = new Bin.Writer();
                w.u8(0x06).bytes(MAGIC).i64be(guid).u8(0).u16be(mtu);
                send(w.toBytes(), from);
                return;
            }
            case 0x07: { // Open Connection Request 2
                byte[] magic = r.bytes(16);
                if (!java.util.Arrays.equals(magic, MAGIC)) return;
                readAddress(r);
                int mtu = Math.min(r.u16be(), maxMtu);
                if (mtu < 400) return; // (小さすぎる MTU は受け付けない)
                long clientGuid = r.i64be();
                if (s == null) {
                    // つながりの数を限る(全体と、同じ IP から)
                    if (sessions.size() >= MAX_SESSIONS) return;
                    String ip = ((java.net.InetSocketAddress) from).getAddress().getHostAddress();
                    long same = sessions.values().stream().filter(x -> x.ip().equals(ip)).count();
                    if (same >= MAX_PER_IP) return;
                    s = new RakSession(this, from, mtu, clientGuid);
                    sessions.put(from, s);
                }
                Bin.Writer w = new Bin.Writer();
                w.u8(0x08).bytes(MAGIC).i64be(guid);
                writeAddress(w, (InetSocketAddress) from);
                w.u16be(mtu).u8(0);
                send(w.toBytes(), from);
                return;
            }
            default:
                if (s != null) s.receive(data);
        }
    }

    void connected(RakSession s) { onConnect.accept(s); }

    static void readAddress(Bin.Reader r) {
        int ver = r.u8();
        if (ver == 4) { r.bytes(4); r.u16be(); }
        else { r.u16le(); r.u16be(); r.bytes(4); r.bytes(16); r.bytes(4); }
    }

    static void writeAddress(Bin.Writer w, InetSocketAddress a) {
        byte[] ip = a.getAddress().getAddress();
        if (ip.length == 4) {
            w.u8(4);
            for (byte b : ip) w.u8(~b & 0xff);
            w.u16be(a.getPort());
        } else {
            w.u8(6);
            w.u16le(23); w.u16be(a.getPort()); w.i32be(0); w.bytes(ip); w.i32be(0);
        }
    }
}
