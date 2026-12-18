package jp.bdsbot.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// アプリを入れ直したとき・スマホを起動したときに、bot の管理画面(BotService)を動かし始める。
// 管理画面は、前に動いていた bot を起動し直す(running.json)。
// (前は入れ直すたびにアプリが止まり、画面を開くまで bot も止まったままだった)
public class StartReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(action) && !Intent.ACTION_BOOT_COMPLETED.equals(action)) return;
        try {
            context.startForegroundService(new Intent(context, BotService.class));
        } catch (Exception e) {
            // (裏から動かせない状態なら、画面を開いたときに動く)
        }
    }
}
