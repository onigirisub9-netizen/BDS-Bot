import jp.bdsbot.nukkit.proto.Protocol;
import jp.bdsbot.nukkit.util.Bin;
import jp.bdsbot.nukkit.util.Json;
import java.nio.file.*;
import java.util.zip.GZIPInputStream;
public class AuthCheck {
    public static void main(String[] a) throws Exception {
        Protocol p = new Protocol(Json.obj(Json.parse(new String(new GZIPInputStream(Files.newInputStream(Path.of(a[0]))).readAllBytes(), "UTF-8"))));
        var m = p.readPacket(Bin.unhex(a[1]));
        var params = Json.obj(m.get("params"));
        System.out.println("keys: " + params.keySet());
        System.out.println("block_action: " + Json.stringify(params.get("block_action")));
    }
}
