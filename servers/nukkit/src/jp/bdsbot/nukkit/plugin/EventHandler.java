package jp.bdsbot.nukkit.plugin;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** できごとを受け取るメソッドに付ける印(Nukkit と同じ書き方) */
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface EventHandler {
    /** 小さいほど先に呼ぶ(LOWEST=0, LOW=1, NORMAL=2, HIGH=3, HIGHEST=4, MONITOR=5) */
    int priority() default 2;
    boolean ignoreCancelled() default false;
}
