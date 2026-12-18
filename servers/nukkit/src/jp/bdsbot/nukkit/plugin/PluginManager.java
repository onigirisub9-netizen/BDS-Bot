package jp.bdsbot.nukkit.plugin;

import jp.bdsbot.nukkit.game.ServerApi;

import java.io.File;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.jar.JarFile;

/**
 * プラグインを読む・できごとを配る・コマンドを渡す
 *   plugins/*.jar の中の plugin.yml(name・main・version・commands)を読み、main のクラスを作る
 */
public final class PluginManager {
    final ServerApi server;
    final File dir;
    final List<PluginBase> plugins = new ArrayList<>();
    final Map<String, Object[]> commands = new LinkedHashMap<>(); // 名前 -> { プラグイン, Command }
    private final List<Object[]> handlers = new ArrayList<>(); // { プラグイン, リスナー, メソッド, 受け取る型, 印 }

    public PluginManager(ServerApi server, File dir) { this.server = server; this.dir = dir; }

    public void loadAll() {
        dir.mkdirs();
        File[] jars = dir.listFiles((d, n) -> n.endsWith(".jar") && !n.startsWith("_"));
        if (jars == null) return;
        java.util.Arrays.sort(jars);
        for (File jar : jars) load(jar);
        for (PluginBase p : plugins) enable(p);
        if (!plugins.isEmpty()) System.out.println("🧩 プラグイン " + plugins.size() + " 個: " + String.join(", ", plugins.stream().map(PluginBase::getName).collect(java.util.stream.Collectors.toList())));
    }

    void load(File jar) {
        try (JarFile jf = new JarFile(jar)) {
            var entry = jf.getEntry("plugin.yml");
            if (entry == null) entry = jf.getEntry("nukkit.yml");
            if (entry == null) throw new IllegalStateException("plugin.yml がありません");
            Map<String, Object> desc = Yaml.parse(new String(jp.bdsbot.nukkit.util.Compat.readAll(jf.getInputStream(entry)), StandardCharsets.UTF_8));
            String name = String.valueOf(desc.get("name"));
            String main = String.valueOf(desc.get("main"));
            ClassLoader cl;
            if (System.getProperty("java.vm.name", "").toLowerCase().contains("dalvik")) {
                // Android: jar の中に classes.dex が要る(d8 で作る)。Android は書き込める dex を読まないので、読み取り専用の写しを使う
                if (jf.getEntry("classes.dex") == null) throw new IllegalStateException("Android では、classes.dex の入った jar が要ります(d8 --output 名前.jar classes.jar で作る)");
                File ro = new File(System.getProperty("java.io.tmpdir", dir.getPath()), "plugin-" + jar.getName());
                ro.delete();
                java.nio.file.Files.copy(jar.toPath(), ro.toPath());
                ro.setWritable(false, false);
                cl = (ClassLoader) Class.forName("dalvik.system.DexClassLoader").getConstructor(String.class, String.class, String.class, ClassLoader.class)
                    .newInstance(ro.getPath(), null, null, PluginManager.class.getClassLoader());
            } else cl = new URLClassLoader(new URL[] { jar.toURI().toURL() }, PluginManager.class.getClassLoader());
            Class<?> cls = Class.forName(main, true, cl);
            if (!PluginBase.class.isAssignableFrom(cls)) throw new IllegalStateException(main + " は PluginBase を継いでいません");
            PluginBase p = (PluginBase) cls.getDeclaredConstructor().newInstance();
            p.init(server, name, new File(dir, name), desc);
            Object cmds = desc.get("commands");
            if (cmds instanceof Map) {
                for (Map.Entry<String, Object> e : ((Map<String, Object>) cmds).entrySet()) {
                    Map<String, Object> c = e.getValue() instanceof Map ? (Map<String, Object>) e.getValue() : jp.bdsbot.nukkit.util.Compat.mapOf();
                    String perm = String.valueOf(c.getOrDefault("permission", ""));
                    boolean op = "op".equals(String.valueOf(c.getOrDefault("default", ""))) || perm.endsWith(".op") || "true".equals(String.valueOf(c.get("op")));
                    commands.put(e.getKey().toLowerCase(), new Object[] { p, new Command(e.getKey(), String.valueOf(c.getOrDefault("description", "")), String.valueOf(c.getOrDefault("usage", "/" + e.getKey())), op) });
                }
            }
            p.onLoad();
            plugins.add(p);
        } catch (Throwable e) {
            System.out.println("⚠️ プラグイン " + jar.getName() + " を読めませんでした: " + e);
        }
    }

    void enable(PluginBase p) {
        try { p.onEnable(); p.enabled = true; } catch (Throwable e) { System.out.println("⚠️ プラグイン " + p.getName() + " を始められませんでした: " + e); e.printStackTrace(); }
    }

    public void disableAll() {
        for (PluginBase p : plugins) { try { if (p.enabled) p.onDisable(); } catch (Throwable e) { System.out.println("⚠️ " + p.getName() + " を止めるときのエラー: " + e); } p.enabled = false; }
        plugins.clear(); handlers.clear(); commands.clear();
    }

    public List<PluginBase> getPlugins() { return plugins; }

    /** できごとを受け取るクラスを登録(@EventHandler の付いたメソッド) */
    public void registerEvents(Listener listener, PluginBase plugin) {
        for (Method m : listener.getClass().getMethods()) {
            EventHandler h = m.getAnnotation(EventHandler.class);
            if (h == null || m.getParameterCount() != 1 || !Event.class.isAssignableFrom(m.getParameterTypes()[0])) continue;
            m.setAccessible(true);
            handlers.add(new Object[] { plugin, listener, m, m.getParameterTypes()[0], h });
        }
        handlers.sort(Comparator.comparingInt(o -> ((EventHandler) o[4]).priority()));
    }

    /** できごとを配る。止められたら true */
    public <T extends Event> T callEvent(T ev) {
        for (Object[] h : handlers) {
            if (!((Class<?>) h[3]).isInstance(ev)) continue;
            PluginBase p = (PluginBase) h[0];
            if (!p.enabled) continue;
            if (ev.isCancelled() && ((EventHandler) h[4]).ignoreCancelled()) continue;
            try { ((Method) h[2]).invoke(h[1], ev); } catch (Throwable e) { System.out.println("⚠️ プラグイン " + p.getName() + " の " + ev.getEventName() + " でエラー: " + (e.getCause() != null ? e.getCause() : e)); }
        }
        return ev;
    }

    /** プラグインのコマンドなら動かして true */
    public boolean dispatch(CommandSender sender, String label, String[] args) {
        Object[] c = commands.get(label.toLowerCase());
        if (c == null) return false;
        PluginBase p = (PluginBase) c[0];
        Command cmd = (Command) c[1];
        if (cmd.isOpOnly() && !sender.isOp()) { sender.sendMessage("§cこのコマンドは OP だけが使えます"); return true; }
        try { if (!p.onCommand(sender, cmd, label, args)) sender.sendMessage("§c使い方: " + cmd.getUsage()); }
        catch (Throwable e) { sender.sendMessage("§cコマンドのエラー: " + e); System.out.println("⚠️ プラグイン " + p.getName() + " の /" + label + " でエラー: " + e); }
        return true;
    }

    public Map<String, Object[]> getCommands() { return commands; }
}
