package jp.bdsbot.nukkit.plugin;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** plugin.yml を読むための小さな YAML(「キー: 値」・字下げの入れ子・「- 値」の並び) */
public final class Yaml {
    private Yaml() {}

    public static Map<String, Object> parse(String text) {
        List<String[]> lines = new ArrayList<>();
        for (String raw : text.replace("\t", "  ").split("\r?\n")) {
            String l = raw.replaceFirst("\\s+#.*$", "");
            if (l.trim().isEmpty() || l.trim().startsWith("#")) continue;
            int indent = 0; while (indent < l.length() && l.charAt(indent) == ' ') indent++;
            lines.add(new String[] { String.valueOf(indent), l.trim() });
        }
        int[] pos = { 0 };
        return block(lines, pos, 0);
    }

    private static Map<String, Object> block(List<String[]> lines, int[] pos, int indent) {
        Map<String, Object> m = new LinkedHashMap<>();
        while (pos[0] < lines.size()) {
            int ind = Integer.parseInt(lines.get(pos[0])[0]);
            String l = lines.get(pos[0])[1];
            if (ind < indent) break;
            pos[0]++;
            int c = l.indexOf(':');
            if (c < 0) continue;
            String key = unq(l.substring(0, c).trim());
            String val = l.substring(c + 1).trim();
            if (!val.isEmpty()) { m.put(key, scalar(val)); continue; }
            // 子: 並び(- …)か、入れ子
            if (pos[0] < lines.size() && Integer.parseInt(lines.get(pos[0])[0]) > ind) {
                int childIndent = Integer.parseInt(lines.get(pos[0])[0]);
                if (lines.get(pos[0])[1].startsWith("- ")) {
                    List<Object> list = new ArrayList<>();
                    while (pos[0] < lines.size() && Integer.parseInt(lines.get(pos[0])[0]) == childIndent && lines.get(pos[0])[1].startsWith("- ")) { list.add(scalar(lines.get(pos[0])[1].substring(2).trim())); pos[0]++; }
                    m.put(key, list);
                } else m.put(key, block(lines, pos, childIndent));
            } else m.put(key, new LinkedHashMap<String, Object>());
        }
        return m;
    }

    private static Object scalar(String v) {
        if (v.startsWith("[") && v.endsWith("]")) { List<Object> l = new ArrayList<>(); for (String p : v.substring(1, v.length() - 1).split(",")) if (!p.trim().isEmpty()) l.add(unq(p.trim())); return l; }
        return unq(v);
    }

    private static String unq(String s) { if (s.length() >= 2 && (s.startsWith("\"") && s.endsWith("\"") || s.startsWith("'") && s.endsWith("'"))) return s.substring(1, s.length() - 1); return s; }
}
