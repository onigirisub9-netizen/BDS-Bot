import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;
import java.nio.file.*;
import java.util.*;
import java.util.zip.GZIPInputStream;
public class Diff {
    static String gz(String f) throws Exception { return new String(new GZIPInputStream(Files.newInputStream(Path.of(f))).readAllBytes(), "UTF-8"); }
    public static void main(String[] a) throws Exception {
        String dir = a[0];
        Protocol p = new Protocol(Json.obj(Json.parse(gz(dir + "/protocol.json.gz"))));
        for (String line : Files.readAllLines(Path.of(a[1]))) {
            String[] parts = line.split(" ");
            if (!parts[0].equals(a[2])) continue;
            byte[] want = Bin.unhex(parts[1]);
            byte[] got = p.writePacket(parts[0], Json.obj(Json.parse(gz(dir + "/" + parts[0] + ".json.gz"))));
            int i = 0; while (want[i] == got[i]) i++;
            System.out.println("at " + i + " want " + Bin.hex(Arrays.copyOfRange(want, i - 20, i + 20)));
            System.out.println("at " + i + " got  " + Bin.hex(Arrays.copyOfRange(got, i - 20, i + 20)));
            // どの項目か: 正解を読んで、JSON と比べる
            Map<String, Object> rd = Json.obj(p.readPacket(want).get("params"));
            Map<String, Object> js = Json.obj(Json.parse(gz(dir + "/" + parts[0] + ".json.gz")));
            String sa = Json.stringify(rd), sb = Json.stringify(js);
            int k = 0; while (k < Math.min(sa.length(), sb.length()) && sa.charAt(k) == sb.charAt(k)) k++;
            System.out.println("read : " + sa.substring(Math.max(0, k - 150), Math.min(sa.length(), k + 150)));
            System.out.println("json : " + sb.substring(Math.max(0, k - 150), Math.min(sb.length(), k + 150)));
        }
    }
}
