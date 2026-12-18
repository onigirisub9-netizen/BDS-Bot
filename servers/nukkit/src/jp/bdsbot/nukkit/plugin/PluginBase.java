package jp.bdsbot.nukkit.plugin;

import jp.bdsbot.nukkit.game.ServerApi;

import java.io.File;
import java.nio.file.Files;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * プラグインの元(Nukkit と同じ書き方: onLoad / onEnable / onDisable / onCommand)
 *   plugin.yml の main に、これを継いだクラスを書く
 */
public abstract class PluginBase {
    private ServerApi server;
    private String name;
    private File dataFolder;
    private PluginLogger logger;
    private Map<String, String> config;
    Map<String, Object> description;
    boolean enabled = false;

    final void init(ServerApi server, String name, File dataFolder, Map<String, Object> description) {
        this.server = server;
        this.name = name;
        this.dataFolder = dataFolder;
        this.description = description;
        this.logger = new PluginLogger(name);
    }

    public void onLoad() {}
    public void onEnable() {}
    public void onDisable() {}

    /** plugin.yml の commands に書いたコマンドが打たれた。true で「使い方どおり」 */
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) { return false; }

    public ServerApi getServer() { return server; }
    public String getName() { return name; }
    public PluginLogger getLogger() { return logger; }
    public File getDataFolder() { return dataFolder; }
    public boolean isEnabled() { return enabled; }
    public Map<String, Object> getDescription() { return description; }

    /** config.yml(「キー: 値」の形だけ)を読む */
    public Map<String, String> getConfig() {
        if (config == null) {
            config = new LinkedHashMap<>();
            File f = new File(dataFolder, "config.yml");
            try {
                if (f.exists()) for (String line : Files.readAllLines(f.toPath())) {
                    String l = line.replaceFirst("#.*$", "");
                    int i = l.indexOf(':');
                    if (i > 0) config.put(l.substring(0, i).trim(), l.substring(i + 1).trim().replaceAll("^[\"']|[\"']$", ""));
                }
            } catch (Exception e) { logger.warning("config.yml が読めない: " + e.getMessage()); }
        }
        return config;
    }

    public void saveConfig() {
        try {
            dataFolder.mkdirs();
            StringBuilder b = new StringBuilder();
            for (Map.Entry<String, String> e : getConfig().entrySet()) b.append(e.getKey()).append(": ").append(e.getValue()).append('\n');
            Files.write(new File(dataFolder, "config.yml").toPath(), b.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (Exception e) { logger.warning("config.yml を書けない: " + e.getMessage()); }
    }

    /** jar の中の config.yml を、まだなければデータのフォルダに書き出す */
    public void saveDefaultConfig() {
        File f = new File(dataFolder, "config.yml");
        if (f.exists()) return;
        try (var in = getClass().getClassLoader().getResourceAsStream("config.yml")) {
            if (in == null) return;
            dataFolder.mkdirs();
            Files.write(f.toPath(), jp.bdsbot.nukkit.util.Compat.readAll(in));
            config = null;
        } catch (Exception e) { logger.warning("config.yml を書き出せない: " + e.getMessage()); }
    }
}
