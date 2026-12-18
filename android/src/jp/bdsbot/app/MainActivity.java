package jp.bdsbot.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.app.AlertDialog;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.widget.EditText;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.regex.Pattern;

// 管理画面(http://127.0.0.1:8080)をアプリの中に表示する。開けるまでは状態を文字で出す
public class MainActivity extends Activity {
    private static final String PANEL = "http://127.0.0.1:" + BotService.WEB_PORT + "/";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView web;
    private TextView message;
    private ScrollView scroll;
    private boolean loaded;
    private static final int PICK_FILE = 4201;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILE || fileCallback == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                uris = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[] { data.getData() };
            }
        }
        fileCallback.onReceiveValue(uris);
        fileCallback = null;
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false); // (効果音を、押さなくても鳴らす)
        web.addJavascriptInterface(new AppBridge(), "BdsApp");
        // 管理画面の alert・confirm・prompt を出す(WebView は、これが無いと confirm を必ず「いいえ」にする。
        // そのため「■ 止める」などの確認つきのボタンが、押しても何も起きなかった)
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String msg, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg)
                    .setPositiveButton("OK", (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.confirm()).show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String msg, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg)
                    .setPositiveButton("OK", (d, w) -> result.confirm())
                    .setNegativeButton("キャンセル", (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }

            // ファイルを選ぶ窓(<input type="file">。アドオン・mod・プラグインを入れるのに使う)
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(Intent.createChooser(pick, "ファイルを選ぶ"), PICK_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String msg, String def, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                if (def != null) input.setText(def);
                new AlertDialog.Builder(MainActivity.this).setMessage(msg).setView(input)
                    .setPositiveButton("OK", (d, w) -> result.confirm(input.getText().toString()))
                    .setNegativeButton("キャンセル", (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri uri = req.getUrl();
                if ("127.0.0.1".equals(uri.getHost())) return false;
                // bdsbot://view?bot=名前 → bot の視点・操作の画面(ネイティブ)
                if ("bdsbot".equals(uri.getScheme())) {
                    if ("view".equals(uri.getHost())) {
                        startActivity(new Intent(MainActivity.this, ViewActivity.class).putExtra(ViewActivity.EXTRA_BOT, uri.getQueryParameter("bot")));
                    }
                    // bdsbot://music?bot=名前 → 🎵 演奏(音楽ファイルを読み込んで、bot に音ブロックで弾かせる)
                    if ("music".equals(uri.getHost())) {
                        startActivity(new Intent(MainActivity.this, MusicActivity.class).putExtra(MusicActivity.EXTRA_BOT, uri.getQueryParameter("bot")));
                    }
                    // bdsbot://launch?pkg=パッケージ名 → 入っているゲーム(Minecraft・ランチャー)を開く
                    if ("launch".equals(uri.getHost())) launch(uri.getQueryParameter("pkg"));
                    return true;
                }
                // microsoft.com/link など外のページはブラウザで開く
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    loaded = false;
                    showMessage();
                }
            }
        });
        message = new TextView(this);
        message.setGravity(Gravity.CENTER_HORIZONTAL);
        message.setTextSize(14);
        message.setPadding(32, 96, 32, 48);
        message.setTextIsSelectable(true); // 長押しでコピーできる
        scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xFFFFFFFF);
        scroll.addView(message);
        root.addView(web);
        root.addView(scroll);
        setContentView(root);

        startForegroundService(new Intent(this, BotService.class));
        askNotifications();
        askIgnoreBatteryOptimizations();
        showMessage();
    }

    // 入っているゲーム(Minecraft 統合版・Java 版のランチャー)。中身はいじらず、開くだけ
    private static final Pattern GAMES = Pattern.compile("^(com\\.mojang\\..*|git\\.artdeell\\.mjlaunch.*|net\\.kdt\\.pojavlaunch.*|org\\.levimc\\..*|com\\.packetlauncher\\..*)$");

    private class AppBridge {
        // [{pkg, label, java}] の JSON。java = Java 版のランチャー
        @JavascriptInterface
        public String games() {
            PackageManager pm = getPackageManager();
            Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(main, 0);
            StringBuilder out = new StringBuilder("[");
            for (ResolveInfo r : apps) {
                String pkg = r.activityInfo.packageName;
                if (!GAMES.matcher(pkg).matches()) continue;
                String label = String.valueOf(r.loadLabel(pm)).replace("\\", "").replace("\"", "'");
                boolean java = pkg.startsWith("git.artdeell") || pkg.startsWith("net.kdt");
                if (out.length() > 1) out.append(',');
                out.append("{\"pkg\":\"").append(pkg).append("\",\"label\":\"").append(label).append("\",\"java\":").append(java).append('}');
            }
            return out.append(']').toString();
        }
    }

    private void launch(String pkg) {
        if (pkg == null || !GAMES.matcher(pkg).matches()) return;
        Intent intent = getPackageManager().getLaunchIntentForPackage(pkg);
        if (intent != null) startActivity(intent);
    }

    // Android 13 から: 通知を出す許可を頼む(断られても bot は動く。「動いています」の通知が出ないだけ)
    private void askNotifications() {
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 1);
        }
    }

    // 電池の最適化から外してもらう(外さないと、Minecraft に切り替えたとき Android(Samsung の Freecess など)に
    // アプリごと凍結され、bot が止まる。フレンドのワールドはホストが同じスマホで Minecraft を開くので、いつも裏に回る)
    private void askIgnoreBatteryOptimizations() {
        android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
        try {
            startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    android.net.Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            // 頼む画面が無い端末: 自分で設定してもらう(設定 → アプリ → BDS Bot → 電池 → 制限なし)
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        startForegroundService(new Intent(this, BotService.class));
        if (!loaded) showMessage();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true); // 戻るでアプリを閉じても bot は動き続ける
    }

    // 管理画面が答えるまで1秒ごとに確かめる
    private void showMessage() {
        handler.removeCallbacksAndMessages(null);
        String text = "BDS Bot " + version() + "\n\n" + BotService.status;
        if (!text.contentEquals(message.getText())) message.setText(text);
        scroll.setVisibility(ScrollView.VISIBLE);
        new Thread(() -> {
            boolean up = ping();
            handler.post(() -> {
                if (isFinishing()) return;
                if (up) {
                    loaded = true;
                    scroll.setVisibility(ScrollView.GONE);
                    web.loadUrl(PANEL);
                } else {
                    handler.postDelayed(this::showMessage, 1000);
                }
            });
        }).start();
    }

    private String version() {
        try {
            return "v" + getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private static boolean ping() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(PANEL + "api/state").openConnection();
            c.setConnectTimeout(800);
            c.setReadTimeout(3000);
            int code = c.getResponseCode();
            c.disconnect();
            return code == 200;
        } catch (Exception e) {
            return false;
        }
    }
}
