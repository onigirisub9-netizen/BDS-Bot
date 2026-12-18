package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.plugin.CommandSender;
import jp.bdsbot.nukkit.plugin.Events;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** コマンド(/help など)。プラグインのコマンドも、ここから渡す */
public final class Commands {
    private Commands() {}

    /** { 名前, 説明, 使い方, OP だけか } */
    static final String[][] LIST = {
        { "help", "コマンドの一覧", "", "" }, { "list", "入っている人", "", "" }, { "me", "動作を言う", "<文>", "" }, { "tell", "1人だけに話す", "<名前> <文>", "" },
        { "seed", "ワールドのシード", "", "" }, { "spawn", "出現地点に戻る", "", "" }, { "pos", "今の場所", "", "" }, { "plugins", "プラグインの一覧", "", "" },
        { "gamemode", "ゲームモードを変える", "<survival|creative|adventure|spectator> [名前]", "op" }, { "tp", "移動する", "<x> <y> <z> | <名前> | <名前> <名前>", "op" },
        { "time", "時刻を変える", "set <day|night|数> | add <数>", "op" }, { "give", "アイテムを渡す", "<名前> <アイテム> [数]", "op" }, { "clear", "持ち物を空にする", "[名前]", "op" },
        { "kill", "倒す", "[名前]", "op" }, { "setworldspawn", "出現地点を今の場所にする", "", "op" }, { "say", "全員に知らせる", "<文>", "op" }, { "kick", "追い出す", "<名前> [理由]", "op" },
        { "op", "OP にする", "<名前>", "op" }, { "deop", "OP を外す", "<名前>", "op" }, { "setblock", "ブロックを置く", "<x> <y> <z> <ブロック>", "op" }, { "save", "すぐ保存する", "", "op" }, { "stop", "サーバーを止める", "", "op" }
    };

    /** サーバーの画面から打つときの「人」 */
    public static CommandSender console(Server s) {
        return new CommandSender() {
            public String getName() { return "サーバー"; }
            public void sendMessage(String m) { s.log("  " + m.replaceAll("§.", "")); }
            public boolean isOp() { return true; }
            public boolean isPlayer() { return false; }
        };
    }

    static List<String> tokens(String line) {
        List<String> out = new ArrayList<>();
        Matcher m = Pattern.compile("\"([^\"]*)\"|(\\S+)").matcher(line.trim());
        while (m.find()) out.add(m.group(1) != null ? m.group(1) : m.group(2));
        return out;
    }

    public static void run(Server s, CommandSender who, String line) {
        List<String> t = tokens(line);
        if (t.isEmpty()) return;
        String name = t.get(0).toLowerCase();
        String[] args = t.subList(1, t.size()).toArray(new String[0]);
        s.log("⌨️ " + who.getName() + ": /" + line);
        if (who instanceof Player && s.plugins.callEvent(new Events.PlayerCommandPreprocessEvent((Player) who, "/" + line)).isCancelled()) return;
        if (s.plugins.dispatch(who, name, args)) return;
        String[] def = null;
        for (String[] d : LIST) if (d[0].equals(name)) def = d;
        if (name.equals("teleport")) { def = LIST[9]; name = "tp"; }
        if (def == null) { who.sendMessage("§c知らないコマンドです: /" + name + "(/help で一覧)"); return; }
        if (def[3].equals("op") && !who.isOp()) { who.sendMessage("§cこのコマンドは OP だけが使えます"); return; }
        try { exec(s, who, name, args); } catch (Exception e) { who.sendMessage("§cコマンドのエラー: " + e.getMessage()); }
    }

    static Player self(CommandSender who) { return who instanceof Player ? (Player) who : null; }

    static void exec(Server s, CommandSender who, String name, String[] a) {
        Player me = self(who);
        switch (name) {
            case "help":
                for (String[] d : LIST) if (d[3].isEmpty() || who.isOp()) who.sendMessage("§e/" + d[0] + (d[2].isEmpty() ? "" : " " + d[2]) + "§7 - " + d[1]);
                for (Map.Entry<String, Object[]> e : s.plugins.getCommands().entrySet()) who.sendMessage("§b/" + e.getKey() + "§7 - " + ((jp.bdsbot.nukkit.plugin.Command) e.getValue()[1]).getDescription());
                return;
            case "list": { List<String> n = new ArrayList<>(); for (Player p : s.players.values()) n.add(p.name); who.sendMessage("§a" + n.size() + "/" + s.propInt("max-players", 20) + " 人: §f" + String.join(", ", n)); return; }
            case "me": s.message("* " + who.getName() + " " + String.join(" ", a)); return;
            case "tell": { Player t = a.length > 0 ? s.findPlayer(a[0]) : null; if (t == null) { who.sendMessage("§cその人はいません"); return; } String msg = String.join(" ", java.util.Arrays.copyOfRange(a, 1, a.length)); t.sendMessage("§7" + who.getName() + " からのささやき: " + msg); who.sendMessage("§7" + t.name + " へ: " + msg); return; }
            case "seed": who.sendMessage("シード: §a" + s.world.seed); return;
            case "pos": if (me != null) who.sendMessage("今の場所: §a" + (int) Math.floor(me.x) + ", " + (int) Math.floor(me.y) + ", " + (int) Math.floor(me.z)); return;
            case "plugins": { var ps = s.plugins.getPlugins(); if (ps.isEmpty()) who.sendMessage("プラグインはありません(plugins フォルダに .jar を置く)"); for (var p : ps) who.sendMessage((p.isEnabled() ? "§a✓ " : "§c✗ ") + p.getName() + " " + p.getDescription().getOrDefault("version", "")); return; }
            case "spawn": {
                Player t = a.length > 0 && who.isOp() ? s.findPlayer(a[0]) : me;
                if (t == null) { who.sendMessage("§cその人はいません"); return; }
                t.teleport(s.world.spawnX + 0.5, s.world.spawnY, s.world.spawnZ + 0.5);
                t.sendMessage("§a出現地点に戻りました");
                return;
            }
            case "gamemode": {
                if (a.length == 0) { who.sendMessage("§c使い方: /gamemode <survival|creative|adventure|spectator> [名前]"); return; }
                int m = Player.gamemodeOf(a[0]);
                Player t = a.length > 1 ? s.findPlayer(a[1]) : me;
                if (t == null) { who.sendMessage("§cその人はいません"); return; }
                t.setGamemode(m);
                t.sendMessage("§aゲームモードを " + Player.GM[m] + " にしました");
                if (t != me) who.sendMessage("§a" + t.name + " を " + Player.GM[m] + " にしました");
                return;
            }
            case "tp": {
                if (a.length >= 3 && a.length <= 4) {
                    Player t = a.length == 4 ? s.findPlayer(a[0]) : me;
                    if (t == null) { who.sendMessage("§cその人はいません"); return; }
                    int o = a.length - 3;
                    double x = num(a[o], t.x), y = num(a[o + 1], t.y), z = num(a[o + 2], t.z);
                    if (!Double.isFinite(x + y + z) || Math.abs(x) > 3e7 || Math.abs(z) > 3e7 || y < -64 || y > 1000) { who.sendMessage("§c座標が読めません"); return; }
                    t.teleport(x, y, z);
                    who.sendMessage("§a" + t.name + " を " + String.format("%.1f, %.1f, %.1f", x, y, z) + " に移しました");
                    return;
                }
                if (a.length == 1 || a.length == 2) {
                    Player from = a.length == 2 ? s.findPlayer(a[0]) : me, to = s.findPlayer(a[a.length - 1]);
                    if (from == null || to == null) { who.sendMessage("§cその人はいません"); return; }
                    from.teleport(to.x, to.y, to.z);
                    who.sendMessage("§a" + from.name + " を " + to.name + " の所に移しました");
                    return;
                }
                who.sendMessage("§c使い方: /tp <x> <y> <z> か /tp <名前>");
                return;
            }
            case "time": {
                Map<String, Long> named = jp.bdsbot.nukkit.util.Compat.mapOf("day", 1000L, "noon", 6000L, "sunset", 12000L, "night", 13000L, "midnight", 18000L, "sunrise", 23000L);
                if (a.length < 2) { who.sendMessage("§c使い方: /time set day"); return; }
                long v = named.containsKey(a[1]) ? named.get(a[1]) : Long.parseLong(a[1]);
                if (a[0].equals("add")) s.world.time += v; else s.world.time = (s.world.time / 24000) * 24000 + v;
                Map<String, Object> st = new LinkedHashMap<>(); st.put("time", s.world.time & 0x7fffffffL);
                s.broadcast("set_time", st, null);
                who.sendMessage("§a時刻を " + (s.world.time % 24000) + " にしました");
                return;
            }
            case "give": {
                Player t = a.length > 0 ? s.findPlayer(a[0]) : null;
                if (t == null || a.length < 2) { who.sendMessage("§c使い方: /give <名前> <アイテム> [数]"); return; }
                int n = a.length > 2 ? Math.max(1, Math.min(64 * 36, Integer.parseInt(a[2]))) : 1;
                int given = t.giveItem(a[1], n);
                if (given == 0 && Item.of(s.registry, a[1], 1) == null) { who.sendMessage("§cアイテム " + a[1] + " はありません"); return; }
                who.sendMessage("§a" + t.name + " に " + a[1] + " を " + given + " 個渡しました");
                return;
            }
            case "clear": { Player t = a.length > 0 ? s.findPlayer(a[0]) : me; if (t == null) { who.sendMessage("§cその人はいません"); return; } java.util.Arrays.fill(t.inv.inv, null); java.util.Arrays.fill(t.inv.armor, null); t.inv.offhand[0] = null; t.sendInventory(); who.sendMessage("§a" + t.name + " の持ち物を空にしました"); return; }
            case "kill": { Player t = a.length > 0 ? s.findPlayer(a[0]) : me; if (t == null) { who.sendMessage("§cその人はいません"); return; } int g = t.gamemode; t.gamemode = 0; t.damage(1000, "は倒された"); t.gamemode = g; return; }
            case "setworldspawn": if (me != null) { s.world.spawnX = (int) Math.floor(me.x); s.world.spawnY = (int) Math.floor(me.y); s.world.spawnZ = (int) Math.floor(me.z); who.sendMessage("§a出現地点を変えました"); } return;
            case "say": s.message("§d[" + who.getName() + "] " + String.join(" ", a)); return;
            case "kick": { Player t = a.length > 0 ? s.findPlayer(a[0]) : null; if (t == null) { who.sendMessage("§cその人はいません(使い方: /kick <名前> [理由])"); return; } t.kick(a.length > 1 ? String.join(" ", java.util.Arrays.copyOfRange(a, 1, a.length)) : "追い出されました"); who.sendMessage("§a" + t.name + " を追い出しました"); return; }
            case "op": case "deop": {
                if (a.length == 0) { who.sendMessage("§c使い方: /" + name + " <名前>"); return; }
                Player t = s.findPlayer(a[0]);
                String n = t != null && t.name.equalsIgnoreCase(a[0]) ? t.name : a[0];
                if (name.equals("op")) s.ops.add(n.toLowerCase()); else s.ops.remove(n.toLowerCase());
                s.saveOps();
                if (t != null && t.name.equalsIgnoreCase(n)) { t.op = name.equals("op"); t.sendAbilities(); t.send("available_commands", list(s, t)); }
                who.sendMessage("§a" + n + (name.equals("op") ? " を OP にしました" : " の OP を外しました"));
                return;
            }
            case "setblock": {
                if (a.length < 4) { who.sendMessage("§c使い方: /setblock <x> <y> <z> <ブロック>"); return; }
                int x = (int) Math.floor(num(a[0], me == null ? 0 : me.x)), y = (int) Math.floor(num(a[1], me == null ? 0 : me.y)), z = (int) Math.floor(num(a[2], me == null ? 0 : me.z));
                Integer h = s.registry.block(a[3]);
                if (h == null || Math.abs(x) > 3e7 || Math.abs(z) > 3e7 || y < -64 || y > 319) { who.sendMessage("§c使い方: /setblock ~ ~ ~ stone(座標はワールドの中)"); return; }
                s.setBlockAndSend(x, y, z, h);
                who.sendMessage("§aブロックを置きました");
                return;
            }
            case "save": who.sendMessage(s.save() ? "§a保存しました" : "§c保存できなかった所があります"); return;
            case "stop": new Thread(s::stop).start(); return;
            default: who.sendMessage("§c知らないコマンドです");
        }
    }

    static double num(String v, double base) {
        if (v.startsWith("~")) { String r = v.substring(1); return r.isEmpty() ? base : base + Double.parseDouble(r); }
        return Double.parseDouble(v);
    }

    /** コマンドの一覧(入力欄の候補)。引数は自由な文1つ */
    public static Map<String, Object> list(Server s, Player p) {
        Map<String, Object> flags = Player.m("unused", 0L, "collapse_enum", 0L, "has_semantic_constraint", 0L, "as_chained_command", 0L, "unknown2", 0L);
        List<Object> data = new ArrayList<>();
        List<String[]> all = new ArrayList<>(jp.bdsbot.nukkit.util.Compat.listOf(LIST));
        for (Map.Entry<String, Object[]> e : s.plugins.getCommands().entrySet()) { var c = (jp.bdsbot.nukkit.plugin.Command) e.getValue()[1]; all.add(new String[] { e.getKey(), c.getDescription(), "args", c.isOpOnly() ? "op" : "" }); }
        for (String[] d : all) {
            List<Object> params = new ArrayList<>();
            if (!d[2].isEmpty()) params.add(Player.m("parameter_name", "args", "value_type", 68L, "enum_type", "valid", "optional", true, "options", flags));
            data.add(Player.m("name", d[0], "description", d[1], "flags", 0L, "permission_level", d[3].isEmpty() ? "any" : "gamedirectors", "alias", -1L, "chained_subcommand_offsets", new ArrayList<>(),
                "overloads", jp.bdsbot.nukkit.util.Compat.listOf(Player.m("chaining", false, "parameters", params))));
        }
        return Player.m("values_len", 0L, "enum_values", new ArrayList<>(), "chained_subcommand_values", new ArrayList<>(), "suffixes", new ArrayList<>(), "enums", new ArrayList<>(),
            "chained_subcommands", new ArrayList<>(), "command_data", data, "dynamic_enums", new ArrayList<>(), "enum_constraints", new ArrayList<>());
    }
}
