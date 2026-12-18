package jp.bdsbot.nukkit.plugin;

/** plugin.yml で決めたコマンド */
public class Command {
    private final String name, description, usage;
    private final boolean opOnly;
    public Command(String name, String description, String usage, boolean opOnly) { this.name = name; this.description = description; this.usage = usage; this.opOnly = opOnly; }
    public String getName() { return name; }
    public String getDescription() { return description; }
    public String getUsage() { return usage; }
    public boolean isOpOnly() { return opOnly; }
}
