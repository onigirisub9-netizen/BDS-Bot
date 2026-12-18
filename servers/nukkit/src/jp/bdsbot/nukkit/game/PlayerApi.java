package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.plugin.CommandSender;

/** プラグインから見えるプレイヤー */
public interface PlayerApi extends CommandSender {
    String getUniqueId();
    String getXuid();
    double getX(); double getY(); double getZ();
    float getYaw(); float getPitch();
    int getGamemode();
    void setGamemode(int mode);
    float getHealth();
    void setHealth(float health);
    void teleport(double x, double y, double z);
    void kick(String reason);
    /** アイテムを渡す。渡した数を返す */
    int giveItem(String name, int count);
    String getAddress();
    boolean isOnline();
}
