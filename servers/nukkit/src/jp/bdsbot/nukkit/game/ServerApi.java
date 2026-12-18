package jp.bdsbot.nukkit.game;

import jp.bdsbot.nukkit.plugin.PluginManager;

import java.util.Collection;

/** プラグインから見えるサーバー */
public interface ServerApi {
    String getName();
    String getVersion();
    Collection<? extends PlayerApi> getOnlinePlayers();
    PlayerApi getPlayer(String name);
    void broadcastMessage(String message);
    PluginManager getPluginManager();
    Scheduler getScheduler();
    /** ブロックの名前("air" など) */
    String getBlock(int x, int y, int z);
    /** ブロックを置く(名前。"minecraft:" は付けても付けなくてもよい) */
    boolean setBlock(int x, int y, int z, String name);
    long getTime();
    void setTime(long time);
    /** サーバーの画面のコマンドとして打つ */
    void dispatchCommand(String line);

    /** あとで・くり返し動かす(tick = 1/20 秒) */
    interface Scheduler {
        int scheduleDelayedTask(Object plugin, Runnable task, int delayTicks);
        int scheduleRepeatingTask(Object plugin, Runnable task, int periodTicks);
        void cancelTask(int id);
    }
}
