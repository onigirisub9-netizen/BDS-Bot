import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;
import java.nio.file.*;
import java.util.*;
import java.util.zip.GZIPInputStream;
public class TextCheck {
    public static void main(String[] a) throws Exception {
        Protocol p = new Protocol(Json.obj(Json.parse(new String(new GZIPInputStream(Files.newInputStream(Path.of(a[0]))).readAllBytes(), "UTF-8"))));
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("needs_translation", false); m.put("category", "authored"); m.put("type", "chat"); m.put("source_name", "TestA"); m.put("message", "こんにちは");
        m.put("xuid", ""); m.put("platform_chat_id", ""); m.put("has_filtered_message", false);
        System.out.println(Bin.hex(p.writePacket("text", m)));
    }
}
