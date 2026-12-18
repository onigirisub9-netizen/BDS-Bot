<?php
// RakNet(統合版の UDP の通信)。一から書いたもの。1本の流れのループで、受け取り・返事・送り直しをする
declare(strict_types=1);

final class RakServer {
    const MAGIC = "\x00\xff\xff\x00\xfe\xfe\xfe\xfe\xfd\xfd\xfd\xfd\x12\x34\x56\x78";
    public \Socket $socket;
    public int $guid;
    /** @var array<string, RakSession> */
    public array $sessions = [];
    public int $maxMtu = 1400;
    public $motd;
    public $onConnect;

    public function __construct(int $port, callable $motd, callable $onConnect) {
        $this->socket = socket_create(AF_INET, SOCK_DGRAM, SOL_UDP);
        socket_set_option($this->socket, SOL_SOCKET, SO_REUSEADDR, 1);
        socket_set_option($this->socket, SOL_SOCKET, SO_RCVBUF, 1 << 20);
        socket_set_option($this->socket, SOL_SOCKET, SO_SNDBUF, 1 << 20);
        if (!@socket_bind($this->socket, '0.0.0.0', $port)) throw new RuntimeException("ポート $port を開けません(ほかのサーバーが使っていませんか?)");
        socket_set_nonblock($this->socket);
        $this->guid = random_int(1, PHP_INT_MAX);
        $this->motd = $motd;
        $this->onConnect = $onConnect;
    }

    public function send(string $data, string $ip, int $port): void { @socket_sendto($this->socket, $data, strlen($data), 0, $ip, $port); }

    /** 届いた物を全部読む(最長 $ms ミリ秒待つ) */
    public function poll(int $ms): void {
        $r = [$this->socket]; $w = null; $e = null;
        if (@socket_select($r, $w, $e, 0, $ms * 1000) <= 0) return;
        for ($i = 0; $i < 2000; $i++) {
            $buf = ''; $ip = ''; $port = 0;
            $n = @socket_recvfrom($this->socket, $buf, 2048, 0, $ip, $port);
            if ($n === false || $n <= 0) return;
            try { $this->handle($buf, $ip, $port); } catch (Throwable $ex) { echo "⚠️ RakNet の受け取りのエラー: {$ex->getMessage()}\n"; }
        }
    }

    public function tick(): void {
        $now = microtime(true) * 1000;
        foreach ($this->sessions as $k => $s) {
            try { $s->tick($now); } catch (Throwable $ex) { echo "⚠️ RakNet のエラー: {$ex->getMessage()}\n"; }
            if ($s->closed) unset($this->sessions[$k]);
        }
    }

    private function handle(string $data, string $ip, int $port): void {
        $key = "$ip:$port";
        $s = $this->sessions[$key] ?? null;
        $id = ord($data[0]);
        if ($s !== null && ($id & 0x80)) { $s->receive($data); return; }
        $r = new Reader($data); $r->u8();
        switch ($id) {
            case 0x01: case 0x02: {
                $time = $r->i64be();
                $name = ($this->motd)();
                $w = new Writer();
                $w->u8(0x1c)->i64be($time)->i64be($this->guid)->bytes(self::MAGIC)->u16be(strlen($name))->bytes($name);
                $this->send($w->buf, $ip, $port);
                return;
            }
            case 0x05: {
                $r->bytes(16);
                $protocol = $r->u8();
                if ($protocol !== 11 && $protocol !== 10) { $w = new Writer(); $w->u8(0x19)->u8(11)->bytes(self::MAGIC)->i64be($this->guid); $this->send($w->buf, $ip, $port); return; }
                $mtu = min(strlen($data) + 28, $this->maxMtu);
                $w = new Writer(); $w->u8(0x06)->bytes(self::MAGIC)->i64be($this->guid)->u8(0)->u16be($mtu);
                $this->send($w->buf, $ip, $port);
                return;
            }
            case 0x07: {
                if ($r->bytes(16) !== self::MAGIC) return;
                self::readAddress($r);
                $mtu = min($r->u16be(), $this->maxMtu);
                if ($mtu < 400) return; // (小さすぎる MTU は受け付けない)
                if ($s === null) {
                    // つながりの数を限る(全体と、同じ IP から)
                    if (count($this->sessions) >= 256) return;
                    $same = 0; foreach ($this->sessions as $o) if ($o->ip === $ip) $same++;
                    if ($same >= 16) return;
                    $s = new RakSession($this, $ip, $port, $mtu); $this->sessions[$key] = $s;
                }
                $mtu = $s->mtu;
                $w = new Writer(); $w->u8(0x08)->bytes(self::MAGIC)->i64be($this->guid);
                self::writeAddress($w, $ip, $port);
                $w->u16be($mtu)->u8(0);
                $this->send($w->buf, $ip, $port);
                return;
            }
            default: if ($s !== null) $s->receive($data);
        }
    }

    static function readAddress(Reader $r): void { $v = $r->u8(); if ($v === 4) { $r->bytes(4); $r->u16be(); } else { $r->u16le(); $r->u16be(); $r->bytes(4); $r->bytes(16); $r->bytes(4); } }
    static function writeAddress(Writer $w, string $ip, int $port): void {
        $w->u8(4);
        foreach (explode('.', $ip) as $b) $w->u8(~(int)$b & 0xff);
        $w->u16be($port);
    }
}

final class RakSession {
    public bool $closed = false;
    public bool $connected = false;
    public float $lastReceive;
    public float $born;
    /** 届いたゲームのパケット(0xFE の後ろ) */
    public $onPacket;
    public $onClose;
    private array $ackQueue = [];
    private array $nackQueue = [];
    private int $highestSeq = -1;
    private array $receivedReliable = [];
    private int $reliableBase = 0;
    private int $expectedOrder = 0;
    private array $orderWait = [];
    private array $splits = [];
    private int $sendSeq = 0;
    private int $sendReliable = 0;
    private int $sendOrder = 0;
    private int $splitId = 0;
    private array $outFrames = [];
    private array $recovery = []; // seq -> [時刻, frames]

    public function __construct(public RakServer $server, public string $ip, public int $port, public int $mtu) {
        $this->lastReceive = $this->born = microtime(true) * 1000;
        $this->onPacket = fn($b) => null;
        $this->onClose = fn() => null;
    }

    private int $splitBytes = 0;
    public function receive(string $data): void {
        $this->lastReceive = microtime(true) * 1000;
        if (strlen($data) > $this->mtu + 100) return; // (MTU より大きいものは捨てる)
        $flags = ord($data[0]);
        $r = new Reader($data); $r->u8();
        if ($flags & 0x40) { foreach ($this->ranges($r) as $seq) unset($this->recovery[$seq]); return; }
        if ($flags & 0x20) { foreach ($this->ranges($r) as $seq) { if (isset($this->recovery[$seq])) { foreach (array_reverse($this->recovery[$seq][1]) as $f) array_unshift($this->outFrames, $f); unset($this->recovery[$seq]); } } return; }
        if (!($flags & 0x80)) return;
        $seq = $r->u24le();
        if (count($this->ackQueue) < 4096) $this->ackQueue[$seq] = true;
        $gap = $this->highestSeq < 0 ? 0 : self::diff24($seq, $this->highestSeq);
        if ($gap > 1) for ($k = 1; $k < $gap && count($this->nackQueue) < 512; $k++) $this->nackQueue[($this->highestSeq + $k) & 0xffffff] = true;
        unset($this->nackQueue[$seq]);
        if ($this->highestSeq < 0 || $gap > 0) $this->highestSeq = $seq;
        while ($r->remaining() > 0) $this->readFrame($r);
    }

    private function ranges(Reader $r): array {
        $out = [];
        $n = $r->u16be();
        for ($i = 0; $i < $n; $i++) { $single = $r->u8() !== 0; $start = $r->u24le(); $end = $single ? $start : $r->u24le(); for ($s = $start; $s <= $end && count($out) < 8192; $s++) $out[] = $s; }
        return $out;
    }

    private function readFrame(Reader $r): void {
        $flags = $r->u8();
        $rel = ($flags >> 5) & 7;
        $split = ($flags & 0x10) !== 0;
        $len = intdiv($r->u16be() + 7, 8);
        $ri = -1;
        if (in_array($rel, [2, 3, 4, 6, 7], true)) $ri = $r->u24le();
        if ($rel === 1 || $rel === 4) $r->u24le();
        $oi = -1;
        if (in_array($rel, [1, 3, 4, 7], true)) { $oi = $r->u24le(); $r->u8(); }
        $sc = 0; $sid = 0; $sidx = 0;
        if ($split) { $sc = $r->i32be(); $sid = $r->u16be(); $sidx = $r->i32be(); }
        $body = $r->bytes($len);
        if ($ri >= 0) {
            $off = self::diff24($ri, $this->reliableBase);
            if ($off < 0 || $off > 65536 || isset($this->receivedReliable[$ri])) return; // (古い・先すぎる番号)
            if (count($this->receivedReliable) > 8192) { $this->close(); return; }
            $this->receivedReliable[$ri] = true;
            while (isset($this->receivedReliable[$this->reliableBase])) { unset($this->receivedReliable[$this->reliableBase]); $this->reliableBase = ($this->reliableBase + 1) & 0xffffff; }
        }
        if ($split) {
            if ($sc <= 0 || $sc > 4096 || $sidx < 0 || $sidx >= $sc) return;
            if (!isset($this->splits[$sid]) && count($this->splits) >= 64) { $this->close(); return; } // (組み立て途中が多すぎる)
            $this->splits[$sid] ??= ['count' => $sc, 'parts' => []];
            if ($this->splits[$sid]['count'] !== $sc) return;
            if (!isset($this->splits[$sid]['parts'][$sidx])) $this->splitBytes += strlen($body);
            if ($this->splitBytes > 8 * 1024 * 1024) { $this->close(); return; } // (組み立て途中の合計が大きすぎる)
            $this->splits[$sid]['parts'][$sidx] = $body;
            if (count($this->splits[$sid]['parts']) < $sc) return;
            $parts = $this->splits[$sid]['parts'];
            $this->splitBytes -= strlen(implode('', $parts));
            ksort($parts);
            $body = implode('', $parts);
            unset($this->splits[$sid]);
        }
        if ($rel === 3 || $rel === 7) {
            $d = self::diff24($oi, $this->expectedOrder);
            if ($d < 0) return;
            if ($d > 0 && ($d > 4096 || count($this->orderWait) >= 4096)) { $this->close(); return; }
            $this->orderWait[$oi] = $body;
            while (isset($this->orderWait[$this->expectedOrder])) { $b = $this->orderWait[$this->expectedOrder]; unset($this->orderWait[$this->expectedOrder]); $this->expectedOrder = ($this->expectedOrder + 1) & 0xffffff; $this->handlePacket($b); }
        } else $this->handlePacket($body);
    }

    private function handlePacket(string $body): void {
        if ($body === '') return;
        $id = ord($body[0]);
        $r = new Reader($body); $r->u8();
        switch ($id) {
            case 0x09: {
                $r->i64be(); $time = $r->i64be();
                $w = new Writer(); $w->u8(0x10);
                RakServer::writeAddress($w, $this->ip, $this->port);
                $w->u16be(0);
                for ($i = 0; $i < 20; $i++) RakServer::writeAddress($w, '0.0.0.0', 0);
                $w->i64be($time)->i64be((int)(microtime(true) * 1000));
                $this->queueFrame($w->buf, false);
                return;
            }
            case 0x13: if (!$this->connected) { $this->connected = true; ($this->server->onConnect)($this); } return;
            case 0x00: { $time = $r->i64be(); $w = new Writer(); $w->u8(0x03)->i64be($time)->i64be((int)(microtime(true) * 1000)); $this->queueFrame($w->buf, false); return; }
            case 0x15: $this->close(); return;
            case 0xfe: if ($this->connected) { try { ($this->onPacket)($r->rest()); } catch (Throwable $ex) { echo "⚠️ パケットの処理でエラー: {$ex->getMessage()} ({$ex->getFile()}:{$ex->getLine()})\n"; } } return;
        }
    }

    /** ゲームのパケットを(0xFE を付けて)届くことと順番を守って送る */
    public function sendGame(string $payload): void { $this->queueFrame("\xfe" . $payload, true); }

    private function queueFrame(string $body, bool $ordered): void {
        $max = $this->mtu - 60;
        if (strlen($body) <= $max) { $this->outFrames[] = $this->frame($body, $ordered ? $this->sendOrder++ : -1, false, 0, 0, 0); return; }
        $count = intdiv(strlen($body) + $max - 1, $max);
        $id = $this->splitId++ & 0xffff;
        $order = $ordered ? $this->sendOrder++ : -1;
        for ($i = 0; $i < $count; $i++) $this->outFrames[] = $this->frame(substr($body, $i * $max, $max), $order, true, $count, $id, $i);
    }

    private function frame(string $body, int $order, bool $split, int $count, int $id, int $index): string {
        $w = new Writer();
        $rel = $order >= 0 ? 3 : 2;
        $w->u8(($rel << 5) | ($split ? 0x10 : 0))->u16be(strlen($body) * 8)->u24le($this->sendReliable++);
        if ($order >= 0) $w->u24le($order)->u8(0);
        if ($split) $w->i32be($count)->u16be($id)->i32be($index);
        $w->bytes($body);
        return $w->buf;
    }

    public function tick(float $now): void {
        if ($this->closed) return;
        if ($now - $this->lastReceive > 15000) { $this->close(); return; }
        if (!$this->connected && $now - $this->born > 10000) { $this->close(); return; } // (つなぐ手順が10秒で終わらない)
        // (返事は MTU に収まるように分けて送る)
        $per = intdiv($this->mtu - 40, 7);
        foreach ([[0xc0, 'ackQueue'], [0xa0, 'nackQueue']] as [$pid, $q]) {
            if (!$this->$q) continue;
            $seqs = array_keys($this->$q); sort($seqs); $this->$q = [];
            foreach (array_chunk($seqs, $per) as $part) $this->server->send(self::rangesPacket($pid, $part), $this->ip, $this->port);
        }
        // 返事(ACK)が来ないまま溜まりすぎた相手は切る
        if (count($this->outFrames) > 32768 || count($this->recovery) > 8192) { $this->close(); return; }
        $resend = [];
        foreach ($this->recovery as $seq => $s) if ($now - $s[0] > 800) { foreach ($s[1] as $f) $resend[] = $f; unset($this->recovery[$seq]); }
        if ($resend) $this->outFrames = array_merge($resend, $this->outFrames);
        $sent = 0;
        while ($this->outFrames && $sent < 64) {
            $seq = $this->sendSeq++ & 0xffffff;
            $w = new Writer(); $w->u8(0x84)->u24le($seq);
            $frames = [];
            while ($this->outFrames && $w->size() + strlen($this->outFrames[0]) <= $this->mtu - 28) { $f = array_shift($this->outFrames); $w->bytes($f); $frames[] = $f; }
            if (!$frames) { $f = array_shift($this->outFrames); $w->bytes($f); $frames[] = $f; }
            $this->recovery[$seq] = [$now, $frames];
            $this->server->send($w->buf, $this->ip, $this->port);
            $sent++;
        }
    }

    /** 24bit の番号の差(一周しても正しく比べる) */
    static function diff24(int $a, int $b): int { $d = ($a - $b) & 0xffffff; return $d >= 0x800000 ? $d - 0x1000000 : $d; }

    static function rangesPacket(int $id, array $seqs): string {
        sort($seqs);
        $rs = []; $start = -1; $prev = -1;
        foreach ($seqs as $s) { if ($start < 0) { $start = $prev = $s; continue; } if ($s === $prev + 1) { $prev = $s; continue; } $rs[] = [$start, $prev]; $start = $prev = $s; }
        if ($start >= 0) $rs[] = [$start, $prev];
        $w = new Writer(); $w->u8($id)->u16be(count($rs));
        foreach ($rs as [$a, $b]) { if ($a === $b) $w->u8(1)->u24le($a); else $w->u8(0)->u24le($a)->u24le($b); }
        return $w->buf;
    }

    public function disconnect(): void { if ($this->closed) return; $this->queueFrame("\x15", false); $this->tick(microtime(true) * 1000); $this->close(); }
    public function close(): void { if ($this->closed) return; $this->closed = true; if (($this->server->sessions["{$this->ip}:{$this->port}"] ?? null) === $this) unset($this->server->sessions["{$this->ip}:{$this->port}"]); try { ($this->onClose)(); } catch (Throwable $e) {} }
}
