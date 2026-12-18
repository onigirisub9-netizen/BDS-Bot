package jp.bdsbot.nukkit;

import jp.bdsbot.nukkit.game.Commands;
import jp.bdsbot.nukkit.game.Server;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

/**
 * 自作 Nukkit(Java で一から書いた統合版のサーバー。26.60〜26.66 / プロトコル 2225)
 *   java -jar bds-nukkit.jar [データのフォルダ]
 *   設定: server.properties、OP: ops.txt、プラグイン: plugins/*.jar
 */
public final class Main {
    public static void main(String[] args) throws Exception {
        // (Android の app_process では、落ちた理由が画面に出ないので、ここで出す)
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> { System.out.println("❌ 止まりました(" + t.getName() + "): " + e); e.printStackTrace(System.out); System.out.flush(); System.exit(1); });
        System.setOut(new java.io.PrintStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), true, "UTF-8"));
        Path root = java.nio.file.Paths.get(args.length > 0 ? args[0] : ".").toAbsolutePath().normalize();
        System.out.println("☕ " + (Server.MOT ? "BDS Bot Nukkit-MOT(1.21.90〜1.26.66)" : Server.NAME + "(" + Server.VERSION + ")") + " データ: " + root);
        Server s = new Server(root);
        s.start();
        Runtime.getRuntime().addShutdownHook(new Thread(s::stop));
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            String l = line.trim().replaceFirst("^/", "");
            if (l.isEmpty()) continue;
            if (l.equals("stop")) { s.stop(); System.exit(0); }
            final String cmd = l;
            s.run(() -> Commands.run(s, Commands.console(s), cmd));
        }
    }
}
