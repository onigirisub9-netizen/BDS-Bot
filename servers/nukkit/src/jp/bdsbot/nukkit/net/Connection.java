package jp.bdsbot.nukkit.net;

import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.raknet.RakSession;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;

import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

/**
 * 統合版の通信の層(一から書いたもの)
 *   まとめ(batch)・圧縮(deflate)・暗号(ECDH P-384 → AES-256-CTR、checksum は SHA-256)・ログインの読み取り
 */
public final class Connection {
    public interface Listener {
        /** ログインが終わった(暗号の準備も済んだ) */
        void onLogin(Connection c);
        /** ふつうのパケット */
        void onPacket(Connection c, String name, Map<String, Object> params);
        void onClose(Connection c);
    }

    public static final int PROTOCOL = 2225;
    public final RakSession rak;
    Protocol proto;
    /** いくつもの版に対応するとき(自作 Nukkit-MOT)。null なら 26.60 だけ */
    final Versions versions;
    public Versions.Version version;
    final Listener listener;
    private boolean compression = false;
    private boolean loginDone = false;
    private Cipher enc, dec;
    private byte[] key;
    private long sendCounter = 0, recvCounter = 0;
    private final List<byte[]> out = new ArrayList<>();
    public volatile boolean closed = false;

    // ログインで分かったこと
    public String name = "Player", uuid, xuid = "", clientPublicKey;
    public boolean authenticated = false;
    public Map<String, Object> clientData = new LinkedHashMap<>();
    public int protocolVersion;

    public Connection(RakSession rak, Protocol proto, Listener listener) { this(rak, proto, listener, null); }

    public Connection(RakSession rak, Protocol proto, Listener listener, Versions versions) {
        this.rak = rak;
        this.proto = proto;
        this.versions = versions;
        this.listener = listener;
        rak.onPacket = this::onRaw;
        rak.onClose = () -> { closed = true; listener.onClose(this); };
    }

    // ===== 受け取る =====
    private boolean batchEncrypted = false;
    private synchronized void onRaw(byte[] payload) {
        byte[] data = payload;
        batchEncrypted = dec != null; // (このまとめが暗号で届いたか)
        if (payload.length > (loginDone ? 16 : 4) * 1024 * 1024) { disconnect("大きすぎる"); return; }
        if (dec != null) {
            data = dec.update(payload);
            if (data.length < 9) return;
            byte[] body = new byte[data.length - 8];
            System.arraycopy(data, 0, body, 0, body.length);
            byte[] sum = checksum(body, recvCounter++);
            for (int i = 0; i < 8; i++) if (sum[i] != data[body.length + i]) { disconnect("disconnectionScreen.badPacket"); return; }
            data = body;
        }
        if (compression) {
            int hdr = data[0] & 0xff;
            byte[] body = new byte[data.length - 1];
            System.arraycopy(data, 1, body, 0, body.length);
            if (hdr == 0) data = inflate(body, loginDone ? 16 * 1024 * 1024 : 4 * 1024 * 1024);
            else if (hdr == 0xff) data = body;
            else { disconnect("知らない圧縮の方式: " + hdr); return; }
        }
        Bin.Reader r = new Bin.Reader(data);
        int count = 0;
        while (r.remaining() > 0) {
            if (++count > 1024) { disconnect("一度に送るパケットが多すぎる"); return; }
            int len = (int) r.varint();
            byte[] pk = r.bytes(len);
            Map<String, Object> p;
            try { p = proto.readPacket(pk); } catch (Exception e) {
                int id = new Bin.Reader(pk).varint32() & 0x3ff;
                System.out.println("⚠️ 読めないパケット(番号 " + id + "): " + e.getMessage());
                continue;
            }
            String pname = String.valueOf(p.get("name"));
            Map<String, Object> params = Json.obj(p.get("params"));
            if (versions != null && version != null && version.protocol != Versions.GAME) params = Json.obj(versions.remap(params, version, false));
            try { handle(pname, params); } catch (Exception e) { System.out.println("⚠️ " + pname + " の処理でエラー: " + e); e.printStackTrace(); }
        }
    }

    private void handle(String name, Map<String, Object> p) throws Exception {
        if (!loginDone) {
            switch (name) {
                case "request_network_settings": {
                    protocolVersion = (int) Bin.toLong(p.get("client_protocol"));
                    boolean ok = versions != null ? versions.supports(protocolVersion) : protocolVersion == PROTOCOL;
                    if (ok && versions != null) { version = versions.get(protocolVersion); proto = version.proto; }
                    if (!ok) {
                        Map<String, Object> st = new LinkedHashMap<>();
                        st.put("status", protocolVersion < PROTOCOL ? "failed_client" : "failed_spawn");
                        send("play_status", st);
                        flush();
                        rak.disconnect();
                        return;
                    }
                    Map<String, Object> ns = new LinkedHashMap<>();
                    ns.put("compression_threshold", 256L);
                    ns.put("compression_algorithm", "deflate");
                    ns.put("client_throttle", false);
                    ns.put("client_throttle_threshold", 0L);
                    ns.put("client_throttle_scalar", 0.0);
                    send("network_settings", ns);
                    flush(); // (これだけは圧縮しないで送る)
                    compression = true;
                    return;
                }
                case "login": onLogin(p); return;
                case "client_to_server_handshake":
                    if (enc == null || !batchEncrypted) { disconnect("ログインの手順がおかしい"); return; } // (暗号の準備の前に「準備できた」は来ない)
                    loginDone = true;
                    listener.onLogin(this);
                    return;
                default: return;
            }
        }
        listener.onPacket(this, name, p);
    }

    // ログインの中身を読む(26.x の新しい形: identity の JSON の中の Token か Certificate)
    @SuppressWarnings("unchecked")
    private void onLogin(Map<String, Object> p) throws Exception {
        Map<String, Object> tokens = Json.obj(p.get("tokens"));
        Map<String, Object> envelope = Json.obj(Json.parse(String.valueOf(tokens.get("identity"))));
        String token = envelope.get("Token") == null ? "" : String.valueOf(envelope.get("Token")).replaceFirst("^MCToken\\s+", "");
        if (!token.isEmpty()) {
            Map<String, Object> header = jwtPart(token, 0), claims = jwtPart(token, 1);
            clientPublicKey = str(claims.get("cpk"), str(claims.get("clientPublicKey"), str(header.get("x5u"), null)));
            name = str(claims.get("xname"), str(claims.get("displayName"), "Player"));
            xuid = str(claims.get("xid"), str(claims.get("XUID"), ""));
            uuid = str(claims.get("leguuid"), str(claims.get("identity"), null));
        } else {
            List<Object> chain;
            if (envelope.get("Certificate") != null) chain = Json.arr(Json.obj(Json.parse(String.valueOf(envelope.get("Certificate")))).get("chain"));
            else chain = Json.arr(envelope.get("chain"));
            for (Object t : chain) {
                Map<String, Object> claims = jwtPart(String.valueOf(t), 1);
                if (claims.get("identityPublicKey") != null) clientPublicKey = String.valueOf(claims.get("identityPublicKey"));
                if (claims.get("extraData") instanceof Map) {
                    Map<String, Object> ex = Json.obj(claims.get("extraData"));
                    name = str(ex.get("displayName"), name);
                    uuid = str(ex.get("identity"), uuid);
                    xuid = str(ex.get("XUID"), "");
                }
            }
        }
        if (clientPublicKey == null) { disconnect("ログインの鍵がありません"); return; }
        if (uuid == null) uuid = java.util.UUID.nameUUIDFromBytes(("offline:" + name).getBytes(StandardCharsets.UTF_8)).toString();
        try { clientData = jwtPart(String.valueOf(tokens.get("client")), 1); } catch (Exception e) { clientData = new LinkedHashMap<>(); }
        // (Xbox の本人の確認はまだしない: だれでもアカウントなしの扱い)
        authenticated = false;
        startEncryption();
    }

    private void startEncryption() throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
        g.initialize(new ECGenParameterSpec("secp384r1"));
        KeyPair kp = g.generateKeyPair();
        PublicKey remote = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(clientPublicKey)));
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(kp.getPrivate());
        ka.doPhase(remote, true);
        byte[] secret = ka.generateSecret();
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        sha.update(salt);
        sha.update(secret);
        key = sha.digest();
        String pub = Base64.getEncoder().encodeToString(kp.getPublic().getEncoded());
        String header = "{\"alg\":\"ES384\",\"x5u\":\"" + pub + "\"}";
        String claims = "{\"salt\":\"" + Base64.getEncoder().encodeToString(salt) + "\",\"signedToken\":\"" + pub + "\"}";
        String unsigned = b64url(header.getBytes(StandardCharsets.UTF_8)) + "." + b64url(claims.getBytes(StandardCharsets.UTF_8));
        String jwt = unsigned + "." + b64url(signEs384(kp.getPrivate(), unsigned.getBytes(StandardCharsets.UTF_8)));
        Map<String, Object> hs = new LinkedHashMap<>();
        hs.put("token", jwt);
        send("server_to_client_handshake", hs);
        flush();
        // ここから先は暗号
        byte[] iv = new byte[16];
        System.arraycopy(key, 0, iv, 0, 12);
        iv[15] = 2;
        enc = Cipher.getInstance("AES/CTR/NoPadding");
        enc.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
        dec = Cipher.getInstance("AES/CTR/NoPadding");
        dec.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
    }

    // ===== 送る =====
    public synchronized void send(String name, Map<String, Object> params) {
        if (closed) return;
        if (version != null && version.protocol != Versions.GAME) {
            if (!proto.has(name)) return; // (その版にないパケットは送らない)
            params = Json.obj(versions.remap(params, version, true));
            if (name.equals("available_commands")) params = Versions.oldCommandPermissions(params, proto);
        }
        try { out.add(proto.writePacket(name, params)); } catch (Exception e) { System.out.println("⚠️ " + name + " を作れない: " + e); e.printStackTrace(); }
    }

    /** もう作ってあるパケット(番号つき)を送る(大きな表を毎回作らないため) */
    public synchronized void sendRaw(byte[] packet) { if (!closed && packet != null) out.add(packet); }

    /** 今つないでいる版の番号(26.60 なら 2225) */
    public int protocol() { return version == null ? PROTOCOL : version.protocol; }

    public synchronized void flush() {
        if (out.isEmpty() || closed) return;
        Bin.Writer batch = new Bin.Writer();
        for (byte[] p : out) { batch.varint32(p.length); batch.bytes(p); }
        out.clear();
        byte[] data = batch.toBytes();
        if (compression) {
            byte[] body = data.length >= 256 ? deflate(data) : data;
            byte[] withHeader = new byte[body.length + 1];
            withHeader[0] = (byte) (data.length >= 256 ? 0 : 0xff);
            System.arraycopy(body, 0, withHeader, 1, body.length);
            data = withHeader;
        }
        if (enc != null) {
            byte[] sum = checksum(data, sendCounter++);
            byte[] plain = new byte[data.length + 8];
            System.arraycopy(data, 0, plain, 0, data.length);
            System.arraycopy(sum, 0, plain, data.length, 8);
            data = enc.update(plain);
        }
        rak.sendGame(data);
    }

    private volatile boolean disconnecting = false;
    static final java.util.concurrent.ScheduledExecutorService LATER = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "切断の後片付け"); t.setDaemon(true); return t; });

    public void disconnect(String reason) {
        if (disconnecting) return; // (何度呼ばれても、切るのは1回)
        disconnecting = true;
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("reason", 0L);
        d.put("hide_disconnect_reason", false);
        d.put("message", reason);
        d.put("filtered_message", "");
        send("disconnect", d);
        flush();
        LATER.schedule(rak::disconnect, 300, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    // ===== 手伝い =====
    private byte[] checksum(byte[] body, long counter) {
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            Bin.Writer c = new Bin.Writer(8);
            c.i64le(counter);
            sha.update(c.toBytes());
            sha.update(body);
            sha.update(key);
            return sha.digest();
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    static byte[] deflate(byte[] data) {
        Deflater d = new Deflater(7, true);
        d.setInput(data);
        d.finish();
        ByteArrayOutputStream o = new ByteArrayOutputStream(data.length / 2 + 64);
        byte[] buf = new byte[16384];
        while (!d.finished()) { int n = d.deflate(buf); o.write(buf, 0, n); }
        d.end();
        return o.toByteArray();
    }

    static byte[] inflate(byte[] data, int max) {
        Inflater inf = new Inflater(true);
        try {
            inf.setInput(data);
            ByteArrayOutputStream o = new ByteArrayOutputStream(data.length * 3);
            byte[] buf = new byte[16384];
            while (!inf.finished()) {
                int n = inf.inflate(buf);
                if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break;
                o.write(buf, 0, n);
                if (o.size() > max) throw new IllegalStateException("大きすぎる");
            }
            return o.toByteArray();
        } catch (Exception e) { throw new RuntimeException("圧縮をほどけない: " + e.getMessage()); }
        finally { inf.end(); }
    }

    static Map<String, Object> jwtPart(String jwt, int part) {
        String[] parts = jwt.split("\\.");
        byte[] b = Base64.getUrlDecoder().decode(parts[part].replace('+', '-').replace('/', '_').replace("=", ""));
        return Json.obj(Json.parse(new String(b, StandardCharsets.UTF_8)));
    }

    static String b64url(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    static String str(Object v, String def) { return v == null || String.valueOf(v).isEmpty() ? def : String.valueOf(v); }

    /** ES384 の署名(r と s を 48 バイトずつ並べた形)。Android には P1363 の形が無いので、DER で作って直す */
    static byte[] signEs384(java.security.PrivateKey key, byte[] data) throws Exception {
        try {
            Signature sig = Signature.getInstance("SHA384withECDSAinP1363Format");
            sig.initSign(key); sig.update(data);
            return sig.sign();
        } catch (java.security.NoSuchAlgorithmException e) {
            Signature sig = Signature.getInstance("SHA384withECDSA");
            sig.initSign(key); sig.update(data);
            return derToP1363(sig.sign(), 48);
        }
    }

    static byte[] derToP1363(byte[] der, int n) {
        int i = 2;
        if ((der[1] & 0x80) != 0) i = 2 + (der[1] & 0x7f);
        byte[] out = new byte[n * 2];
        for (int k = 0; k < 2; k++) {
            if (der[i] != 0x02) throw new IllegalArgumentException("署名の形がおかしい");
            int len = der[i + 1] & 0xff;
            int start = i + 2;
            int s = start, l = len;
            while (l > n && der[s] == 0) { s++; l--; }
            System.arraycopy(der, s, out, k * n + (n - l), l);
            i = start + len;
        }
        return out;
    }
}
