<?php
// 統合版の通信の層(一から書いたもの): まとめ・圧縮(deflate)・暗号(ECDH P-384 → AES-256-CTR)・ログインの読み取り
declare(strict_types=1);

interface ConnectionListener {
    public function onLogin(Connection $c): void;
    public function onPacket(Connection $c, string $name, array $params): void;
    public function onClose(Connection $c): void;
}

/** AES-256-CTR を、流れの続きの位置を自分で数えて使う(PHP の openssl は1回ずつで、続きを覚えないため) */
final class CtrStream {
    private int $offset = 0;
    public function __construct(private string $key, private string $iv) {}
    public function update(string $data): string {
        $block = intdiv($this->offset, 16);
        $pad = $this->offset % 16;
        $ctr = (unpack('N', substr($this->iv, 12, 4))[1] + $block) & 0xffffffff;
        $iv = substr($this->iv, 0, 12) . pack('N', $ctr);
        $out = openssl_encrypt(str_repeat("\0", $pad) . $data, 'aes-256-ctr', $this->key, OPENSSL_RAW_DATA, $iv);
        $this->offset += strlen($data);
        return substr($out, $pad);
    }
}

final class Connection {
    const PROTOCOL = 2225;
    private bool $compression = false;
    private bool $loginDone = false;
    private bool $batchEncrypted = false;
    private ?CtrStream $enc = null;
    private ?CtrStream $dec = null;
    private string $key = '';
    private int $sendCounter = 0;
    private int $recvCounter = 0;
    private array $out = [];
    public bool $closed = false;
    public string $name = 'Player';
    public ?string $uuid = null;
    public string $xuid = '';
    public ?string $clientPublicKey = null;
    public array $clientData = [];
    public int $protocolVersion = 0;

    public function __construct(public RakSession $rak, public Protocol $proto, public ConnectionListener $listener) {
        $rak->onPacket = fn(string $b) => $this->onRaw($b);
        $rak->onClose = function () { $this->closed = true; $this->listener->onClose($this); };
    }

    private function onRaw(string $data): void {
        $this->batchEncrypted = $this->dec !== null; // (このまとめが暗号で届いたか)
        if (strlen($data) > ($this->loginDone ? 16 : 4) * 1024 * 1024) { $this->disconnect('大きすぎる'); return; }
        if ($this->dec !== null) {
            $data = $this->dec->update($data);
            if (strlen($data) < 9) return;
            $body = substr($data, 0, -8);
            $sum = $this->checksum($body, $this->recvCounter++);
            if ($sum !== substr($data, -8)) { $this->disconnect('disconnectionScreen.badPacket'); return; }
            $data = $body;
        }
        if ($this->compression) {
            $hdr = ord($data[0]);
            $body = substr($data, 1);
            if ($hdr === 0) { $data = @gzinflate($body, $this->loginDone ? 16 * 1024 * 1024 : 4 * 1024 * 1024); if ($data === false) { $this->disconnect('圧縮をほどけない'); return; } }
            elseif ($hdr === 0xff) $data = $body;
            else { $this->disconnect("知らない圧縮の方式: $hdr"); return; }
        }
        $r = new Reader($data);
        $count = 0;
        while ($r->remaining() > 0) {
            if (++$count > 1024) { $this->disconnect('一度に送るパケットが多すぎる'); return; }
            $len = $r->varint();
            $pk = $r->bytes($len);
            try { $p = $this->proto->readPacket($pk); }
            catch (Throwable $e) { $id = (new Reader($pk))->varint() & 0x3ff; echo "⚠️ 読めないパケット(番号 $id): {$e->getMessage()}\n"; continue; }
            try { $this->handle((string)$p['name'], is_array($p['params']) ? $p['params'] : []); }
            catch (Throwable $e) { echo "⚠️ {$p['name']} の処理でエラー: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n"; }
        }
    }

    private function handle(string $name, array $p): void {
        if (!$this->loginDone) {
            switch ($name) {
                case 'request_network_settings':
                    $this->protocolVersion = to_int($p['client_protocol'] ?? 0);
                    if ($this->protocolVersion !== self::PROTOCOL) {
                        $this->send('play_status', ['status' => $this->protocolVersion < self::PROTOCOL ? 'failed_client' : 'failed_spawn']);
                        $this->flush();
                        $this->rak->disconnect();
                        return;
                    }
                    $this->send('network_settings', ['compression_threshold' => 256, 'compression_algorithm' => 'deflate', 'client_throttle' => false, 'client_throttle_threshold' => 0, 'client_throttle_scalar' => 0.0]);
                    $this->flush();
                    $this->compression = true;
                    return;
                case 'login': $this->onLogin($p); return;
                case 'client_to_server_handshake': if ($this->enc === null || !$this->batchEncrypted) { $this->disconnect('ログインの手順がおかしい'); return; } $this->loginDone = true; $this->listener->onLogin($this); return;
            }
            return;
        }
        $this->listener->onPacket($this, $name, $p);
    }

    private function onLogin(array $p): void {
        $tokens = $p['tokens'];
        $env = json_decode((string)$tokens['identity'], true);
        $token = preg_replace('/^MCToken\s+/i', '', (string)($env['Token'] ?? ''));
        if ($token !== '') {
            [$header, $claims] = [self::jwt($token, 0), self::jwt($token, 1)];
            $this->clientPublicKey = $claims['cpk'] ?? $claims['clientPublicKey'] ?? $header['x5u'] ?? null;
            $this->name = (string)($claims['xname'] ?? $claims['displayName'] ?? 'Player');
            $this->xuid = (string)($claims['xid'] ?? $claims['XUID'] ?? '');
            $this->uuid = $claims['leguuid'] ?? $claims['identity'] ?? null;
        } else {
            $chain = isset($env['Certificate']) ? (json_decode((string)$env['Certificate'], true)['chain'] ?? []) : ($env['chain'] ?? []);
            foreach ($chain as $t) {
                $c = self::jwt((string)$t, 1);
                if (isset($c['identityPublicKey'])) $this->clientPublicKey = $c['identityPublicKey'];
                if (isset($c['extraData'])) { $this->name = (string)($c['extraData']['displayName'] ?? $this->name); $this->uuid = $c['extraData']['identity'] ?? $this->uuid; $this->xuid = (string)($c['extraData']['XUID'] ?? ''); }
            }
        }
        if ($this->clientPublicKey === null) { $this->disconnect('ログインの鍵がありません'); return; }
        if ($this->uuid === null) { $h = md5('offline:' . $this->name); $this->uuid = substr($h, 0, 8) . '-' . substr($h, 8, 4) . '-3' . substr($h, 13, 3) . '-' . substr($h, 16, 4) . '-' . substr($h, 20, 12); }
        try { $this->clientData = self::jwt((string)$tokens['client'], 1); } catch (Throwable $e) { $this->clientData = []; }
        $this->startEncryption();
    }

    private function startEncryption(): void {
        $priv = openssl_pkey_new(['curve_name' => 'secp384r1', 'private_key_type' => OPENSSL_KEYTYPE_EC])
            ?: openssl_pkey_new(['curve_name' => 'secp384r1', 'private_key_type' => OPENSSL_KEYTYPE_EC, 'config' => __DIR__ . '/openssl.cnf']); // (ふつうの設定ファイルが読めないとき)
        if ($priv === false) throw new RuntimeException('暗号の鍵を作れません: ' . openssl_error_string());
        $pubPem = openssl_pkey_get_details($priv)['key'];
        $pubB64 = preg_replace('/-----[A-Z ]+-----|\s/', '', $pubPem);
        $remote = openssl_pkey_get_public("-----BEGIN PUBLIC KEY-----\n" . chunk_split($this->clientPublicKey, 64, "\n") . "-----END PUBLIC KEY-----\n");
        $secret = openssl_pkey_derive($remote, $priv);
        $salt = random_bytes(16);
        $this->key = hash('sha256', $salt . $secret, true);
        $header = json_encode(['alg' => 'ES384', 'x5u' => $pubB64]);
        $claims = json_encode(['salt' => base64_encode($salt), 'signedToken' => $pubB64]);
        $unsigned = self::b64url($header) . '.' . self::b64url($claims);
        openssl_sign($unsigned, $der, $priv, OPENSSL_ALGO_SHA384);
        $jwt = $unsigned . '.' . self::b64url(self::derToRaw($der, 48));
        $this->send('server_to_client_handshake', ['token' => $jwt]);
        $this->flush();
        $iv = substr($this->key, 0, 12) . "\x00\x00\x00\x02";
        $this->enc = new CtrStream($this->key, $iv);
        $this->dec = new CtrStream($this->key, $iv);
    }

    public function send(string $name, array $params): void {
        if ($this->closed) return;
        try { $this->out[] = $this->proto->writePacket($name, $params); }
        catch (Throwable $e) { echo "⚠️ $name を作れない: {$e->getMessage()}\n"; }
    }

    public function sendRaw(?string $packet): void { if (!$this->closed && $packet !== null) $this->out[] = $packet; }

    public function flush(): void {
        if (!$this->out || $this->closed) return;
        $w = new Writer();
        foreach ($this->out as $p) { $w->varint32(strlen($p)); $w->bytes($p); }
        $this->out = [];
        $data = $w->buf;
        if ($this->compression) $data = strlen($data) >= 256 ? "\x00" . gzdeflate($data, 7) : "\xff" . $data;
        if ($this->enc !== null) {
            $data .= $this->checksum($data, $this->sendCounter++);
            $data = $this->enc->update($data);
        }
        $this->rak->sendGame($data);
    }

    private bool $disconnecting = false;
    public function disconnect(string $reason): void {
        if ($this->disconnecting) return;
        $this->disconnecting = true;
        $this->send('disconnect', ['reason' => 0, 'hide_disconnect_reason' => false, 'message' => $reason, 'filtered_message' => '']);
        $this->flush();
        $this->rak->disconnect();
    }

    private function checksum(string $body, int $counter): string { return substr(hash('sha256', pack('P', $counter) . $body . $this->key, true), 0, 8); }

    static function jwt(string $jwt, int $part): array {
        $p = explode('.', $jwt)[$part] ?? '';
        $j = json_decode(base64_decode(strtr($p, '-_', '+/')), true);
        return is_array($j) ? $j : [];
    }
    static function b64url(string $s): string { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }

    /** DER の署名 -> JWT の形(r と s をそれぞれ 48 バイト) */
    static function derToRaw(string $der, int $len): string {
        $o = 2;
        if (ord($der[1]) & 0x80) $o += ord($der[1]) & 0x7f;
        $parts = [];
        for ($i = 0; $i < 2; $i++) {
            $o++; // 0x02
            $n = ord($der[$o++]);
            $v = ltrim(substr($der, $o, $n), "\0");
            $o += $n;
            $parts[] = str_pad($v, $len, "\0", STR_PAD_LEFT);
        }
        return $parts[0] . $parts[1];
    }
}
