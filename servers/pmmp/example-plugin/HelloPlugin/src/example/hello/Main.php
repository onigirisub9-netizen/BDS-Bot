<?php
declare(strict_types=1);

namespace example\hello;

use pocketmine\command\Command;
use pocketmine\command\CommandSender;
use pocketmine\event\block\BlockBreakEvent;
use pocketmine\event\Listener;
use pocketmine\event\player\PlayerChatEvent;
use pocketmine\event\player\PlayerJoinEvent;
use pocketmine\plugin\PluginBase;

/** 自作 PMMP のプラグインの見本(PMMP と同じ書き方) */
class Main extends PluginBase implements Listener {
    protected function onEnable(): void {
        $this->saveDefaultConfig();
        $this->getServer()->getPluginManager()->registerEvents($this, $this);
        $this->getLogger()->info('HelloPlugin を始めました');
    }

    public function onJoin(PlayerJoinEvent $e): void {
        $e->getPlayer()->sendMessage('§bHelloPlugin: ' . $this->getConfig()->get('welcome', 'ようこそ') . ' ' . $e->getPlayer()->getName() . ' さん');
    }

    public function onChat(PlayerChatEvent $e): void {
        if (str_contains($e->getMessage(), 'NG')) { $e->cancel(); $e->getPlayer()->sendMessage('§cその言葉は使えません'); }
    }

    public function onBreak(BlockBreakEvent $e): void {
        if ($e->getBlock()->getName() === 'gold_block') $e->cancel();
    }

    public function onCommand(CommandSender $sender, Command $command, string $label, array $args): bool {
        if ($command->getName() === 'hello') { $sender->sendMessage('§aこんにちは ' . ($args[0] ?? $sender->getName()) . '!'); return true; }
        if ($command->getName() === 'heal' && method_exists($sender, 'setHealth')) { $sender->setHealth(20); $sender->sendMessage('§a体力を戻しました'); return true; }
        return false;
    }
}
