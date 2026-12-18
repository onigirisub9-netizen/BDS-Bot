package example;

import jp.bdsbot.nukkit.game.PlayerApi;
import jp.bdsbot.nukkit.plugin.Command;
import jp.bdsbot.nukkit.plugin.CommandSender;
import jp.bdsbot.nukkit.plugin.EventHandler;
import jp.bdsbot.nukkit.plugin.Events.BlockBreakEvent;
import jp.bdsbot.nukkit.plugin.Events.PlayerChatEvent;
import jp.bdsbot.nukkit.plugin.Events.PlayerJoinEvent;
import jp.bdsbot.nukkit.plugin.Listener;
import jp.bdsbot.nukkit.plugin.PluginBase;

/** 自作 Nukkit のプラグインの見本(Nukkit と同じ書き方) */
public class HelloPlugin extends PluginBase implements Listener {
    @Override
    public void onEnable() {
        getServer().getPluginManager().registerEvents(this, this);
        getLogger().info("HelloPlugin を始めました");
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent e) {
        e.getPlayer().sendMessage("§bHelloPlugin: ようこそ " + e.getPlayer().getName() + " さん");
    }

    @EventHandler
    public void onChat(PlayerChatEvent e) {
        // 「NG」を含むチャットは止める
        if (e.getMessage().contains("NG")) { e.setCancelled(true); e.getPlayer().sendMessage("§cその言葉は使えません"); }
    }

    @EventHandler
    public void onBreak(BlockBreakEvent e) {
        // 金ブロックは壊せない
        if (e.getBlock().getName().equals("gold_block")) e.setCancelled(true);
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (command.getName().equals("hello")) {
            sender.sendMessage("§aこんにちは " + (args.length > 0 ? args[0] : sender.getName()) + "!");
            return true;
        }
        if (command.getName().equals("heal") && sender instanceof PlayerApi) {
            ((PlayerApi) sender).setHealth(20);
            sender.sendMessage("§a体力を戻しました");
            return true;
        }
        return false;
    }
}
