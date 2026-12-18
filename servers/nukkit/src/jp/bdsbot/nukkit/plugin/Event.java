package jp.bdsbot.nukkit.plugin;

/** できごとの元 */
public abstract class Event {
    private boolean cancelled = false;
    public boolean isCancellable() { return this instanceof Cancellable; }
    public boolean isCancelled() { return cancelled; }
    public void setCancelled(boolean c) { if (!isCancellable()) throw new IllegalStateException(getClass().getSimpleName() + " は止められません"); cancelled = c; }
    public void setCancelled() { setCancelled(true); }
    public String getEventName() { return getClass().getSimpleName(); }
}
