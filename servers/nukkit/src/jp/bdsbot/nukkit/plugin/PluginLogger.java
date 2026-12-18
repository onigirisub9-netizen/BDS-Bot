package jp.bdsbot.nukkit.plugin;

/** プラグインの記録(サーバーの画面に [名前] を付けて出す) */
public class PluginLogger {
    private final String prefix;
    public PluginLogger(String name) { prefix = "[" + name + "] "; }
    public void info(String m) { System.out.println(prefix + m); }
    public void warning(String m) { System.out.println("⚠️ " + prefix + m); }
    public void error(String m) { System.out.println("❌ " + prefix + m); }
    public void debug(String m) { if (System.getProperty("debug") != null) System.out.println(prefix + m); }
}
