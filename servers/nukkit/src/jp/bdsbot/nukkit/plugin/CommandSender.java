package jp.bdsbot.nukkit.plugin;

/** コマンドを打った人(プレイヤーかサーバーの画面) */
public interface CommandSender {
    String getName();
    void sendMessage(String message);
    boolean isOp();
    boolean isPlayer();
}
