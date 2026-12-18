package jp.bdsbot.nukkit;

/**
 * 自作 Nukkit-MOT: 自作 Nukkit に「いくつもの版の統合版から入れる」を足したもの
 *   java -jar bds-nukkit-mot.jar [データのフォルダ]
 */
public final class MotMain {
    public static void main(String[] args) throws Exception {
        // (Android の app_process では、落ちた理由が画面に出ないので、ここで出す)
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> { System.out.println("❌ 止まりました(" + t.getName() + "): " + e); e.printStackTrace(System.out); System.out.flush(); System.exit(1); });
        jp.bdsbot.nukkit.game.Server.MOT = true;
        Main.main(args);
    }
}
