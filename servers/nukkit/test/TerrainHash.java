import jp.bdsbot.nukkit.game.*;
public class TerrainHash {
    public static void main(String[] a) throws Exception {
        Registry r = new Registry();
        for (String type : new String[] { "normal", "flat" }) {
            Generator g = new Generator(r, 12345, type);
            Chunk c = g.generate(3, -2);
            int[] n = new int[1];
            byte[] p = c.encode(n);
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            System.out.println(type + " " + n[0] + " " + jp.bdsbot.nukkit.util.Bin.hex(md.digest(p)).substring(0, 16));
        }
    }
}
