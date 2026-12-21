package jp.bdsbot.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.wifi.WifiManager;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Map;

// 管理画面(node web.js)を裏で動かし続ける。bot は管理画面が起動する
public class BotService extends Service {
    static final String ACTION_STOP = "jp.bdsbot.app.STOP";
    static final int WEB_PORT = 8080;
    static volatile String status = "準備中…";

    private static final String CHANNEL = "bot";
    private Thread runner;
    private Thread monitor; // 熱・電池の見張り
    private boolean heatWarned, batteryWarned;
    private volatile boolean wanted;
    private volatile Process proc;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private WifiManager.MulticastLock multicastLock;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            return START_NOT_STICKY;
        }
        // (Android 14 からは、裏で動く理由の種類も渡す)
        if (android.os.Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notification("bot の管理画面を動かしています"), android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(1, notification("bot の管理画面を動かしています"));
        }
        if (runner == null) {
            wanted = true;
            acquireLocks();
            runner = new Thread(this::run, "web.js");
            runner.start();
            monitor = new Thread(this::watchDevice, "device");
            monitor.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        wanted = false;
        if (monitor != null) monitor.interrupt();
        killNode();
        releaseLocks();
        super.onDestroy();
    }

    // 1分ごとに本体の温度と電池を見て、bot かサーバーが動いているときだけ、1回ずつ知らせる
    // (下がったら、また知らせられるように戻す)
    private void watchDevice() {
        try {
            while (wanted) {
                Thread.sleep(60000);
                try {
                    checkDevice();
                } catch (Exception ignored) {
                }
            }
        } catch (InterruptedException ignored) {
        }
    }

    private void checkDevice() {
        File mark = new File(new File(getFilesDir(), "bot"), "working"); // (管理画面が、動いている間だけ書きかえる)
        if (System.currentTimeMillis() - mark.lastModified() > 3 * 60000) return;
        Intent b = registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b == null) return;
        int temp = b.getIntExtra(android.os.BatteryManager.EXTRA_TEMPERATURE, 0) / 10;
        int scale = b.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, 100);
        int level = b.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1) * 100 / Math.max(1, scale);
        boolean charging = b.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0) != 0;
        if (temp >= 45 && !heatWarned) {
            heatWarned = true;
            warn(2, "本体が熱くなっています(" + temp + "℃)", "このまま続けると遅くなることがあります。bot の数を減らすか、充電を外すと下がりやすいです。");
        } else if (temp < 42) heatWarned = false;
        if (level >= 0 && level <= 20 && !charging && !batteryWarned) {
            batteryWarned = true;
            warn(3, "電池が残り " + level + "% です", "電池が切れると、bot と自作サーバーも止まります。充電してください。");
        } else if (charging || level > 25) batteryWarned = false;
    }

    private void warn(int id, String title, String body) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel("warn", "熱と電池の注意", NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        nm.notify(id, new Notification.Builder(this, "warn")
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open)
                .setAutoCancel(true)
                .build());
    }

    private void shutdown() {
        wanted = false;
        if (monitor != null) monitor.interrupt();
        killNode();
        releaseLocks();
        stopForeground(true);
        stopSelf();
        status = "止めました";
    }

    private void run() {
        try {
            File dir = prepare();
            File log = new File(dir, "web.log");
            String libDir = getApplicationInfo().nativeLibraryDir;
            while (wanted) {
                ProcessBuilder pb = new ProcessBuilder(libDir + "/libnode.so", "web.js");
                pb.directory(dir);
                pb.redirectErrorStream(true);
                pb.redirectOutput(ProcessBuilder.Redirect.appendTo(log));
                Map<String, String> env = pb.environment();
                env.put("LD_LIBRARY_PATH", libDir);
                env.put("HOME", getFilesDir().getAbsolutePath());
                env.put("TMPDIR", getCacheDir().getAbsolutePath());
                env.put("WEB_PORT", String.valueOf(WEB_PORT));
                env.put("STOP_BOTS_ON_EXIT", "1");
                env.put("BOT_APP", "1");
                // 本物の RakNet(公開サーバーに入るのに使う。lib の下に入れてある)
                env.put("RAKNET_NATIVE_PATH", libDir + "/libnoderaknet.so");
                // 管理画面の効果音は、入っている Minecraft の本体(APK)から読む
                try {
                    env.put("MINECRAFT_APK", getPackageManager().getApplicationInfo("com.mojang.minecraftpe", 0).sourceDir);
                } catch (Exception e) {
                    // (入っていなければ、画面が自分で作った音を鳴らす)
                }
                // Termux の node は Termux の証明書と OpenSSL の設定を見に行く(ほかのアプリからは読めないので起動できない)。
                // node に入っている証明書と、アプリの中の設定を使う
                env.put("NODE_OPTIONS", "--use-bundled-ca");
                env.put("OPENSSL_CONF", new File(getFilesDir(), "openssl.cnf").getAbsolutePath());
                status = "起動中…";
                try (FileOutputStream out = new FileOutputStream(log, true)) {
                    out.write(("\n===== アプリから起動 " + new java.util.Date() + " (" + libDir + ") =====\n").getBytes("UTF-8"));
                }
                proc = pb.start();
                report(log);
                int code = proc.waitFor();
                if (!wanted) break;
                status = "管理画面が終わりました(終了コード " + code + ")。5秒後に起動し直します\n\n--- web.log の最後 ---\n" + tail(log, 25);
                report(log);
                Thread.sleep(5000);
            }
        } catch (Exception e) {
            status = "起動できませんでした: " + android.util.Log.getStackTraceString(e);
            report(new File(new File(getFilesDir(), "bot"), "web.log"));
        }
    }

    // 状態とログの最後を、ほかのアプリ(Termux など)からも読める Android/media/jp.bdsbot.app/report.txt に書く
    private void report(File log) {
        try {
            File[] dirs = getExternalMediaDirs();
            if (dirs.length == 0 || dirs[0] == null) return;
            dirs[0].mkdirs();
            writeText(new File(dirs[0], "report.txt"), new java.util.Date() + "\n" + status + "\n\n--- web.log ---\n" + tail(log, 200));
        } catch (Exception ignored) {
        }
    }

    // ログの最後の n 行(止まった理由を画面に出す)
    private static String tail(File f, int n) {
        String text = readText(f);
        String[] lines = text.split("\n");
        StringBuilder sb = new StringBuilder();
        for (int i = Math.max(0, lines.length - n); i < lines.length; i++) sb.append(lines[i]).append('\n');
        return sb.toString();
    }

    private void killNode() {
        Process p = proc;
        if (p == null) return;
        // SIGTERM で web.js が bot を止めてから終わる
        try {
            int pid = pidOf(p);
            if (pid > 0) android.os.Process.sendSignal(pid, 15);
            else p.destroy();
            for (int i = 0; i < 30 && p.isAlive(); i++) Thread.sleep(100);
        } catch (Exception ignored) {
        }
        if (p.isAlive()) p.destroyForcibly();
    }

    private static int pidOf(Process p) {
        try {
            java.lang.reflect.Field f = p.getClass().getDeclaredField("pid");
            f.setAccessible(true);
            return f.getInt(p);
        } catch (Exception e) {
            return -1;
        }
    }

    // assets/bot/ のファイル(一覧は assets/bot/files.txt)を files/bot に写す(アプリを入れ直した・更新したときだけ)
    // bot.conf・bots.json・ログ・記録(team/ auth/ state-*.json)は残す
    private File prepare() throws Exception {
        File dir = new File(getFilesDir(), "bot");
        PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
        String stamp = pi.versionCode + "-" + pi.lastUpdateTime;
        File stampFile = new File(dir, ".apk-version");
        if (!stamp.equals(readText(stampFile))) {
            status = "はじめての準備をしています(1分ほどかかります)…";
            deleteTree(new File(dir, "node_modules"));
            copyAssets(dir);
            writeText(stampFile, stamp);
        }
        writeText(new File(getFilesDir(), "openssl.cnf"), "openssl_conf = openssl_init\n[openssl_init]\n");
        File conf = new File(dir, "bot.conf");
        if (!conf.exists()) copy(new FileInputStream(new File(dir, "bot.conf.example")), new FileOutputStream(conf));
        return dir;
    }

    private void copyAssets(File dir) throws Exception {
        String root = dir.getCanonicalPath() + File.separator;
        java.io.BufferedReader list = new java.io.BufferedReader(new java.io.InputStreamReader(getAssets().open("bot/files.txt"), "UTF-8"));
        String path;
        int n = 0;
        while ((path = list.readLine()) != null) {
            if (path.isEmpty()) continue;
            File f = new File(dir, path);
            if (!f.getCanonicalPath().startsWith(root)) continue;
            f.getParentFile().mkdirs();
            copy(getAssets().open("bot/" + path), new FileOutputStream(f));
            if (++n % 500 == 0) status = "はじめての準備をしています(" + n + " ファイル)…";
        }
        list.close();
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[65536];
        try (InputStream i = in; OutputStream o = out) {
            int n;
            while ((n = i.read(buf)) > 0) o.write(buf, 0, n);
        }
    }

    private static String readText(File f) {
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int n = in.read(b);
            return new String(b, 0, Math.max(n, 0), "UTF-8").trim();
        } catch (Exception e) {
            return "";
        }
    }

    private static void writeText(File f, String s) throws Exception {
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(s.getBytes("UTF-8"));
        }
    }

    private static void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private void acquireLocks() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bdsbot:run");
        wakeLock.acquire();
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "bdsbot:wifi");
            wifiLock.acquire();
            multicastLock = wm.createMulticastLock("bdsbot:lan");
            multicastLock.acquire();
        }
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
    }

    private Notification notification(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "bot", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1,
                new Intent(this, BotService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle("BDS Bot")
                .setContentText(text)
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "全部止める", stop).build())
                .build();
    }
}
