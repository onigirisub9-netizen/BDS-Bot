package jp.bdsbot.nukkit.plugin;

import jp.bdsbot.nukkit.game.PlayerApi;

/** できごとの種類 */
public final class Events {
    private Events() {}

    public abstract static class PlayerEvent extends Event {
        protected final PlayerApi player;
        protected PlayerEvent(PlayerApi p) { player = p; }
        public PlayerApi getPlayer() { return player; }
    }

    /** 入った */
    public static class PlayerJoinEvent extends PlayerEvent {
        private String joinMessage;
        public PlayerJoinEvent(PlayerApi p, String msg) { super(p); joinMessage = msg; }
        public String getJoinMessage() { return joinMessage; }
        public void setJoinMessage(String m) { joinMessage = m; }
    }

    /** 抜けた */
    public static class PlayerQuitEvent extends PlayerEvent {
        private String quitMessage;
        public PlayerQuitEvent(PlayerApi p, String msg) { super(p); quitMessage = msg; }
        public String getQuitMessage() { return quitMessage; }
        public void setQuitMessage(String m) { quitMessage = m; }
    }

    /** チャット(止められる・文を変えられる) */
    public static class PlayerChatEvent extends PlayerEvent implements Cancellable {
        private String message;
        public PlayerChatEvent(PlayerApi p, String msg) { super(p); message = msg; }
        public String getMessage() { return message; }
        public void setMessage(String m) { message = m; }
    }

    /** コマンドを打った(止められる) */
    public static class PlayerCommandPreprocessEvent extends PlayerEvent implements Cancellable {
        private String message;
        public PlayerCommandPreprocessEvent(PlayerApi p, String msg) { super(p); message = msg; }
        public String getMessage() { return message; }
        public void setMessage(String m) { message = m; }
    }

    /** ブロックを壊す(止められる) */
    public static class BlockBreakEvent extends PlayerEvent implements Cancellable {
        private final Block block;
        public BlockBreakEvent(PlayerApi p, Block b) { super(p); block = b; }
        public Block getBlock() { return block; }
    }

    /** ブロックを置く(止められる) */
    public static class BlockPlaceEvent extends PlayerEvent implements Cancellable {
        private final Block block;
        public BlockPlaceEvent(PlayerApi p, Block b) { super(p); block = b; }
        public Block getBlock() { return block; }
    }

    /** 倒された */
    public static class PlayerDeathEvent extends PlayerEvent {
        private String deathMessage;
        public PlayerDeathEvent(PlayerApi p, String msg) { super(p); deathMessage = msg; }
        public String getDeathMessage() { return deathMessage; }
        public void setDeathMessage(String m) { deathMessage = m; }
    }

    /** ブロック(名前と場所) */
    public static class Block {
        public final String name; public final int x, y, z;
        public Block(String name, int x, int y, int z) { this.name = name; this.x = x; this.y = y; this.z = z; }
        public String getName() { return name; }
        public int getX() { return x; } public int getY() { return y; } public int getZ() { return z; }
        @Override public String toString() { return name + "(" + x + "," + y + "," + z + ")"; }
    }
}
