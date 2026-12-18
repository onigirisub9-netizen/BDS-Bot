import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;
import java.nio.file.*;
import java.util.*;
import java.util.zip.GZIPInputStream;

public class ProtoCheck {
    static String gz(String f) throws Exception { return new String(new GZIPInputStream(Files.newInputStream(Path.of(f))).readAllBytes(), "UTF-8"); }
    public static void main(String[] a) throws Exception {
        String dir = a[0];
        Protocol p = new Protocol(Json.obj(Json.parse(gz(dir + "/protocol.json.gz"))));
        int bad = 0;
        for (String line : Files.readAllLines(Path.of(a[1]))) {
            String[] parts = line.split(" ");
            String name = parts[0];
            byte[] want = Bin.unhex(parts[1]);
            // 1) 読んで書き戻す
            Map<String, Object> pk = p.readPacket(want);
            byte[] again = p.writePacket((String) pk.get("name"), Json.obj(pk.get("params")));
            boolean ok1 = Arrays.equals(want, again);
            // 2) JSON から書く(sync_entity_property は配列なので 1 は省略)
            boolean ok2 = true;
            if (!name.equals("sync_entity_property")) {
                Object params = Json.parse(gz(dir + "/" + name + ".json.gz"));
                byte[] fromJson = p.writePacket(name, Json.obj(params));
                ok2 = Arrays.equals(want, fromJson);
                if (!ok2) { int i = 0; while (i < Math.min(want.length, fromJson.length) && want[i] == fromJson[i]) i++; System.out.println("  JSON から: 長さ " + fromJson.length + " / " + want.length + " 最初の違い " + i); }
            }
            if (!ok1) { int i = 0; while (i < Math.min(want.length, again.length) && want[i] == again[i]) i++; System.out.println("  往復: 長さ " + again.length + " / " + want.length + " 最初の違い " + i); }
            System.out.println((ok1 && ok2 ? "✅ " : "❌ ") + name + " " + want.length + " バイト");
            if (!(ok1 && ok2)) bad++;
        }
        System.out.println(bad == 0 ? "全部OK" : bad + " 件おかしい");
    }
}
