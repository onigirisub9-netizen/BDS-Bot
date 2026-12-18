package jp.bdsbot.app;

import android.app.Activity;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.opengl.GLES30;
import android.opengl.GLSurfaceView;
import android.opengl.Matrix;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.List;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

// bot の視点(3D)と、手で動かす操作(左: スティック、右: ドラッグで向き、ボタン: ジャンプ・攻撃・しゃがみ・ダッシュ)
// データは管理画面のサーバーから: /api/bots/<名前>/view(まわりのブロック、1.5秒ごと)・/pose(位置と相手、0.1秒ごと)
// 操作は /control に 0.1秒ごとに送る。送るのをやめると bot は自分で考える動きに戻る
public class ViewActivity extends Activity {
    static final String EXTRA_BOT = "bot";
    private static final String API = "http://127.0.0.1:" + BotService.WEB_PORT + "/api/bots/";
    private static final float EYE = 1.62f;

    private String bot;
    private String botPath;
    private GLSurfaceView glView;
    private final Renderer renderer = new Renderer();
    private TextView hud;
    private volatile boolean running;
    private final Handler ui = new Handler(Looper.getMainLooper());

    // 操作の状態(UI のスレッドで書き、送るスレッドで読む)
    private volatile float stickX, stickY;   // -1〜1(上が -)
    private volatile boolean jump, sneak, sprint, hold, attack, wasControlling;
    private volatile boolean mine, use, drop;      // 左クリック(押しているあいだ)・右クリック・捨てる(1回ずつ)
    private volatile boolean useHold;              // 右クリックを押しているあいだ(弓・盾などを構える)
    private volatile boolean tap;                  // タッチのタップ(攻撃 / 話しかける / 置く・使う は bot が決める)
    // 十字キー・キーボードの前後左右
    private volatile boolean padF, padB, padL, padR, keyF, keyB, keyL, keyR, keySneak, keySprint;
    private long lastForwardAt;
    private long lastJumpAt;                       // ジャンプ2回で飛ぶ
    private volatile boolean flyToggle;            // 飛ぶ・やめる(1回)
    private volatile boolean flyingNow, creativeNow; // bot が飛んでいるか・クリエイティブか(位置と一緒に届く)
    private volatile boolean inventoryOpen;        // 持ち物の画面を開いている(そのあいだ bot は止まる)
    private volatile int shownFormId = -1;         // 出したサーバーのフォーム
    private volatile int slotRequest = -1;         // ホットバーの持ち替え
    private volatile int camMode;                  // 0 一人称・1 三人称(うしろ)・2 三人称(まえ)
    private final TextView[] hotbarViews = new TextView[9];
    private volatile float yaw, pitch;
    private volatile boolean looking;          // 向きを指で動かしている
    private volatile long lastTouchAt;
    private long hudAt;
    private boolean packNoted;
    private volatile EntityModels entityModels; // mob の本物の形と絵(Minecraft 本体から)
    private android.graphics.Bitmap fallbackAtlas;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        bot = getIntent().getStringExtra(EXTRA_BOT);
        if (bot == null) bot = "";
        try {
            botPath = API + URLEncoder.encode(bot, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            botPath = API + bot;
        }

        FrameLayout root = new FrameLayout(this);
        glView = new GLSurfaceView(this);
        glView.setEGLContextClientVersion(3);
        glView.setRenderer(renderer);
        root.addView(glView);
        root.addView(new Labels(this));

        // 画面全体: Bedrock のタッチ(照準つき)。ドラッグで向き・タップで「攻撃 / 話しかける / 置く・使う」・長押しで掘る・攻撃し続ける
        View look = new View(this);
        look.setOnTouchListener(new View.OnTouchListener() {
            float lastX, lastY, downX, downY;
            long downAt;
            boolean dragged, holding;
            final Runnable holdStart = () -> { holding = true; mine = true; touched(); kick(); };
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        lastX = downX = e.getX(); lastY = downY = e.getY(); downAt = System.currentTimeMillis();
                        dragged = false; holding = false; looking = true; touched();
                        ui.postDelayed(holdStart, 300);
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        if (Math.abs(e.getX() - downX) + Math.abs(e.getY() - downY) > dp(12)) dragged = true;
                        // (動かし始めたら長押しにしない。掘っている途中に向きを変えるのはよい)
                        if (dragged && !holding) ui.removeCallbacks(holdStart);
                        yaw = wrap(yaw + (e.getX() - lastX) * 0.3f);
                        pitch = Math.max(-89f, Math.min(89f, pitch + (e.getY() - lastY) * 0.3f));
                        lastX = e.getX(); lastY = e.getY(); touched();
                        return true;
                    default:
                        ui.removeCallbacks(holdStart);
                        if (holding) { mine = false; }
                        else if (!dragged && System.currentTimeMillis() - downAt < 300) { tap = true; kick(); }
                        holding = false; looking = false; touched();
                        return true;
                }
            }
        });
        root.addView(look, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // 左下: 十字キー(Bedrock と同じ。前を押しているあいだは斜め前も出る。真ん中はしゃがみ。前を2回でダッシュ)
        DPad dpad = new DPad(this);
        FrameLayout.LayoutParams padParams = new FrameLayout.LayoutParams(dp(180), dp(180), Gravity.BOTTOM | Gravity.START);
        padParams.setMargins(dp(16), 0, 0, dp(16));
        root.addView(dpad, padParams);

        // 右下: ジャンプ(Bedrock と同じ大きい丸)
        View jumpButton = new RoundButton(this, "⤒", v -> { jump = v; if (v) jumpPressed(); touched(); kick(); });
        FrameLayout.LayoutParams jumpParams = new FrameLayout.LayoutParams(dp(84), dp(84), Gravity.BOTTOM | Gravity.END);
        jumpParams.setMargins(0, 0, dp(28), dp(36));
        root.addView(jumpButton, jumpParams);

        // ジャンプの左と上: 左クリック(押しているあいだ掘る・殴る)・右クリック(押した時に使う・押しているあいだ構える)
        View leftClick = new RoundButton(this, "左", v -> { mine = v; touched(); kick(); });
        FrameLayout.LayoutParams leftParams = new FrameLayout.LayoutParams(dp(72), dp(72), Gravity.BOTTOM | Gravity.END);
        leftParams.setMargins(0, 0, dp(124), dp(30));
        root.addView(leftClick, leftParams);
        View rightClick = new RoundButton(this, "右", v -> { if (v) use = true; useHold = v; touched(); kick(); });
        FrameLayout.LayoutParams rightParams = new FrameLayout.LayoutParams(dp(72), dp(72), Gravity.BOTTOM | Gravity.END);
        rightParams.setMargins(0, 0, dp(34), dp(132));
        root.addView(rightClick, rightParams);

        // 左上: 閉じる(一時停止)・チャット・bot に任せる/手で動かす
        LinearLayout topLeft = new LinearLayout(this);
        topLeft.addView(smallTop("⏸", v -> finish()));
        topLeft.addView(smallTop("💬", v -> openChat()));
        Button holdToggle = smallTop("🤖", null);
        holdToggle.setOnClickListener(v -> { hold = !hold; holdToggle.setText(hold ? "🎮" : "🤖"); touched(); kick(); });
        topLeft.addView(holdToggle);
        topLeft.addView(smallTop("🎨", v -> openCreative()));
        FrameLayout.LayoutParams topLeftParams = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        root.addView(topLeft, topLeftParams);

        // 下の真ん中: ホットバー(タップで持ち替え)
        LinearLayout hotbar = new LinearLayout(this);
        hotbar.setOrientation(LinearLayout.HORIZONTAL);
        for (int i = 0; i < 9; i++) {
            final int slot = i;
            TextView cell = new TextView(this);
            cell.setTextColor(Color.WHITE);
            cell.setTextSize(9);
            cell.setGravity(Gravity.CENTER);
            cell.setBackgroundColor(0x66000000);
            cell.setOnClickListener(v -> { slotRequest = slot; touched(); kick(); });
            // (Bedrock と同じく、長押しで捨てる)
            cell.setOnLongClickListener(v -> { slotRequest = slot; drop = true; touched(); kick(); return true; });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(44), dp(44));
            lp.leftMargin = dp(2);
            hotbar.addView(cell, lp);
            hotbarViews[i] = cell;
        }
        TextView more = new TextView(this);
        more.setText("⋯");
        more.setTextColor(Color.WHITE);
        more.setTextSize(20);
        more.setGravity(Gravity.CENTER);
        more.setBackgroundColor(0x66000000);
        more.setOnClickListener(v -> openInventory());
        LinearLayout.LayoutParams moreLp = new LinearLayout.LayoutParams(dp(44), dp(44));
        moreLp.leftMargin = dp(2);
        hotbar.addView(more, moreLp);
        FrameLayout.LayoutParams hotbarParams = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        hotbarParams.bottomMargin = dp(8);
        root.addView(hotbar, hotbarParams);

        // 右上: 視点の切り替え(一人称 → 三人称うしろ → 三人称まえ)
        Button camera = new Button(this);
        camera.setText("視点: 一人称");
        camera.setAllCaps(false);
        camera.setOnClickListener(v -> {
            camMode = (camMode + 1) % 3;
            camera.setText(camMode == 0 ? "視点: 一人称" : camMode == 1 ? "視点: 三人称(うしろ)" : "視点: 三人称(まえ)");
        });
        FrameLayout.LayoutParams cameraParams = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, dp(48), Gravity.TOP | Gravity.END);
        cameraParams.rightMargin = dp(8);
        root.addView(camera, cameraParams);

        // 真ん中: 照準
        TextView cross = new TextView(this);
        cross.setText("+");
        cross.setTextColor(Color.WHITE);
        cross.setTextSize(22);
        root.addView(cross, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        // 左上: 名前・体力・位置・自動か手動か
        hud = new TextView(this);
        hud.setTextColor(Color.WHITE);
        hud.setShadowLayer(4, 0, 0, Color.BLACK);
        hud.setTextSize(13);
        hud.setPadding(dp(12), dp(10), dp(12), dp(10));
        hud.setText(bot + "\n読み込み中…");
        root.addView(hud, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.START));


        setContentView(root);
        setupMouse();

        // Minecraft 本体の絵を読むための許可(「ダウンロード」の APK・LeviLauncher の中)
        if (checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {android.Manifest.permission.READ_EXTERNAL_STORAGE}, 1);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        glView.onResume();
        running = true;
        new Thread(this::poseLoop, "pose").start();
        // mob の形と絵を、本体から1回だけ読む(時間がかかるので別の処理で)
        if (entityModels == null) new Thread(() -> {
            ResourcePack pack = ResourcePack.get(getApplicationContext());
            if (pack != null) entityModels = new EntityModels(pack);
        }, "entities").start();
        new Thread(this::viewLoop, "view").start();
        new Thread(this::controlLoop, "control").start();
    }

    @Override
    protected void onPause() {
        running = false;
        glView.onPause();
        // 手で動かしていたら、bot を自分で考える動きに戻す
        new Thread(() -> request("POST", botPath + "/release", "{}")).start();
        super.onPause();
    }

    // ---------- サーバーのフォーム(キット選びなど) ----------

    private void showForm(JSONObject f) {
        final int id = f.optInt("id");
        JSONArray b = f.optJSONArray("buttons");
        String[] labels = new String[b == null ? 0 : b.length()];
        for (int i = 0; i < labels.length; i++) labels[i] = b.optString(i);
        StringBuilder body = new StringBuilder(f.optString("content"));
        JSONArray el = f.optJSONArray("elements");
        if (el != null) for (int i = 0; i < el.length(); i++) body.append("\n・").append(el.optJSONObject(i).optString("text"));
        android.app.AlertDialog.Builder d = new android.app.AlertDialog.Builder(this).setTitle(f.optString("title", "メニュー"));
        if ("custom_form".equals(f.optString("type"))) {
            d.setMessage(body.toString() + "\n\n(入力欄は、はじめの値のまま送ります)");
            d.setPositiveButton("送る", (x, w) -> replyForm(id, 0));
        } else if (labels.length > 0) {
            if (body.length() > 0) d.setTitle(f.optString("title") + "\n" + body);
            d.setItems(labels, (x, w) -> replyForm(id, w));
        } else {
            d.setMessage(body.toString());
        }
        d.setNegativeButton("閉じる", (x, w) -> replyForm(id, -1));
        d.setOnCancelListener(x -> replyForm(id, -1));
        d.show();
    }

    private void replyForm(int id, int index) {
        String json = "{\"id\":" + id + ",\"index\":" + (index < 0 ? "null" : String.valueOf(index)) + "}";
        new Thread(() -> request("POST", botPath + "/formreply", json)).start();
    }

    // ---------- 持ち物の画面 ----------
    // 36枠(下の段がホットバー)・防具4つ・左手。枠を2つ順にタップすると、1つ目の物を2つ目へ動かす(物があれば入れ替え)

    private android.widget.FrameLayout inventoryPanel;
    private final TextView[] invCells = new TextView[41]; // 0〜35 持ち物、36〜39 防具、40 左手
    private int invPicked = -1;
    private JSONObject invData;

    private String locJson(int cell) {
        if (cell < 36) return "{\"kind\":\"slot\",\"index\":" + cell + "}";
        if (cell < 40) return "{\"kind\":\"armor\",\"index\":" + (cell - 36) + "}";
        return "{\"kind\":\"offhand\"}";
    }

    private void openInventory() {
        if (inventoryPanel == null) {
            inventoryPanel = new android.widget.FrameLayout(this);
            inventoryPanel.setBackgroundColor(0xdd101418);
            inventoryPanel.setClickable(true);
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setPadding(dp(12), dp(8), dp(12), dp(8));
            TextView title = new TextView(this);
            title.setText("🎒 持ち物(2つの枠を順にタップで移動・入れ替え)");
            title.setTextColor(Color.WHITE);
            col.addView(title);
            // 箱・メニュー(開いているときだけ)
            containerTitle = new TextView(this);
            containerTitle.setTextColor(0xffffd54a);
            containerTitle.setVisibility(View.GONE);
            col.addView(containerTitle);
            containerGrid = new LinearLayout(this);
            containerGrid.setOrientation(LinearLayout.VERTICAL);
            containerGrid.setPadding(0, 0, 0, dp(8));
            col.addView(containerGrid);
            LinearLayout body = new LinearLayout(this);
            body.setOrientation(LinearLayout.HORIZONTAL);
            // 左: 防具と左手
            LinearLayout side = new LinearLayout(this);
            side.setOrientation(LinearLayout.VERTICAL);
            String[] armorNames = {"頭", "胸", "脚", "足"};
            for (int i = 0; i < 4; i++) side.addView(cell(36 + i, armorNames[i]));
            side.addView(cell(40, "左手"));
            body.addView(side);
            // 右: 持ち物 3段 + ホットバー
            LinearLayout grid = new LinearLayout(this);
            grid.setOrientation(LinearLayout.VERTICAL);
            grid.setPadding(dp(10), 0, 0, 0);
            for (int row = 1; row <= 4; row++) {
                LinearLayout line = new LinearLayout(this);
                int start = row == 4 ? 0 : row * 9; // 9〜17・18〜26・27〜35、最後にホットバー 0〜8
                if (row == 4) line.setPadding(0, dp(6), 0, 0);
                for (int i = 0; i < 9; i++) line.addView(cell(start + i, null));
                grid.addView(line);
            }
            body.addView(grid);
            col.addView(body);
            LinearLayout actions = new LinearLayout(this);
            actions.addView(smallButton("捨てる", v -> invAction("drop")));
            actions.addView(smallButton("左右持ち替え", v -> invAction("swap")));
            actions.addView(smallButton("閉じる", v -> closeInventory()));
            col.addView(actions);
            android.widget.ScrollView scroll = new android.widget.ScrollView(this);
            scroll.addView(col);
            inventoryPanel.addView(scroll);
            ((FrameLayout) glView.getParent()).addView(inventoryPanel, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
        invPicked = -1;
        inventoryOpen = true;
        inventoryPanel.setVisibility(View.VISIBLE);
        kick();
        new Thread(this::inventoryLoop, "inventory").start();
    }

    private void closeInventory() {
        // 箱が開いていれば閉じる
        if (invData != null && invData.optJSONObject("window") != null) new Thread(() -> request("POST", botPath + "/containerclose", "{}")).start();
        inventoryOpen = false;
        if (inventoryPanel != null) inventoryPanel.setVisibility(View.GONE);
    }

    @Override
    public void onBackPressed() {
        if (inventoryOpen) closeInventory();
        else super.onBackPressed();
    }

    private TextView cell(int index, String label) {
        TextView t = new TextView(this);
        t.setTextColor(Color.WHITE);
        t.setTextSize(9);
        t.setGravity(Gravity.CENTER);
        t.setBackgroundColor(0x44ffffff);
        t.setHint(label);
        t.setHintTextColor(0x88ffffff);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(50), dp(46));
        lp.setMargins(dp(2), dp(2), dp(2), dp(2));
        t.setLayoutParams(lp);
        t.setOnClickListener(v -> {
            if (index < 36 && invData != null && invData.optJSONObject("window") != null) {
                final String json = "{\"index\":" + index + "}";
                new Thread(() -> request("POST", botPath + "/containerput", json)).start();
                return;
            }
            if (invPicked < 0) {
                invPicked = index;
            } else if (invPicked == index) {
                invPicked = -1;
            } else {
                final String json = "{\"from\":" + locJson(invPicked) + ",\"to\":" + locJson(index) + "}";
                invPicked = -1;
                inventoryRequest("/invmove", json);
            }
            showInventory();
        });
        invCells[index] = t;
        return t;
    }

    private Button smallButton(String label, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(l);
        return b;
    }

    private void invAction(String what) {
        if ("drop".equals(what)) {
            if (invPicked < 0 || invPicked >= 36) return;
            final String json = "{\"index\":" + invPicked + "}";
            invPicked = -1;
            inventoryRequest("/invdrop", json);
        } else {
            inventoryRequest("/swaphands", "{}");
        }
        showInventory();
    }

    // 持ち物の操作を送り、できなかったら理由を出す
    private void inventoryRequest(String path, String json) {
        new Thread(() -> {
            String body = request("POST", botPath + path, json);
            String error = null;
            try {
                JSONObject r = body == null ? null : new JSONObject(body);
                if (r == null) error = "bot につながりません";
                else if (!r.optBoolean("ok")) {
                    String code = r.optString("error");
                    error = "busy".equals(code) ? "bot が忙しいので、少し待ってからもう一度"
                        : "invalid".equals(code) ? "動かせません(空の枠です)"
                        : "rejected".equals(code) ? "サーバーに断られました(左手に持てない物・防具の欄に合わない物など)"
                        : "notSpawned".equals(code) ? "サーバーに入っていません" : "できませんでした";
                }
            } catch (Exception e) {
                error = "できませんでした";
            }
            final String message = error;
            if (message != null) ui.post(() -> android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_SHORT).show());
        }).start();
    }

    private void inventoryLoop() {
        while (running && inventoryOpen) {
            String body = request("GET", botPath + "/inventory", null);
            if (body != null) {
                try {
                    invData = new JSONObject(body);
                    ui.post(this::showInventory);
                } catch (Exception ignored) {
                }
            }
            sleep(500);
        }
    }

    private TextView containerTitle;
    private LinearLayout containerGrid;
    private final List<TextView> containerCells = new ArrayList<>();

    // 箱・メニューの中身(タップで取る。サーバーのメニューはクリックになる)
    private void showContainer(JSONObject win) {
        if (containerGrid == null) return;
        JSONArray items = win == null ? null : win.optJSONArray("items");
        int size = items == null ? 0 : items.length();
        if (containerCells.size() != size) {
            containerGrid.removeAllViews();
            containerCells.clear();
            LinearLayout line = null;
            for (int i = 0; i < size; i++) {
                if (i % 9 == 0) { line = new LinearLayout(this); containerGrid.addView(line); }
                final int slot = i;
                TextView t = new TextView(this);
                t.setTextColor(Color.WHITE);
                t.setTextSize(9);
                t.setGravity(Gravity.CENTER);
                t.setBackgroundColor(0x55ffd54a);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(50), dp(46));
                lp.setMargins(dp(2), dp(2), dp(2), dp(2));
                t.setLayoutParams(lp);
                t.setOnClickListener(v -> {
                    final String json = "{\"slot\":" + slot + "}";
                    new Thread(() -> request("POST", botPath + "/containertake", json)).start();
                });
                line.addView(t);
                containerCells.add(t);
            }
        }
        containerTitle.setVisibility(win == null ? View.GONE : View.VISIBLE);
        if (win != null) containerTitle.setText("📦 " + win.optString("type") + "(タップで取る・メニューは選ぶ / 下の持ち物をタップで入れる)");
        for (int i = 0; i < size; i++) {
            JSONObject item = items.optJSONObject(i);
            String name = item == null ? "" : item.optString("label", item.optString("name").replace("minecraft:", "").replace("_", " "));
            if (name.length() > 14) name = name.substring(0, 14);
            containerCells.get(i).setText(item == null ? "" : name + (item.optInt("count", 1) > 1 ? "\n×" + item.optInt("count") : ""));
        }
    }

    private void showInventory() {
        JSONObject d = invData;
        showContainer(d == null ? null : d.optJSONObject("window"));
        for (int i = 0; i < invCells.length; i++) {
            TextView t = invCells[i];
            if (t == null) continue;
            JSONObject item = null;
            if (d != null) {
                if (i < 36) item = d.optJSONArray("slots") != null ? d.optJSONArray("slots").optJSONObject(i) : null;
                else if (i < 40) item = d.optJSONArray("armor") != null ? d.optJSONArray("armor").optJSONObject(i - 36) : null;
                else item = d.optJSONObject("offhand");
            }
            String name = item == null ? "" : item.optString("name").replace("minecraft:", "").replace("_", " ");
            if (name.length() > 12) name = name.substring(0, 12);
            t.setText(item == null ? "" : name + (item.optInt("count", 1) > 1 ? "\n×" + item.optInt("count") : ""));
            boolean selected = d != null && i < 9 && i == d.optInt("selected", -1);
            t.setBackgroundColor(i == invPicked ? 0xccffd54a : selected ? 0x99ffffff : 0x44ffffff);
            t.setTextColor(i == invPicked || selected ? Color.BLACK : Color.WHITE);
        }
    }

    // ホットバーの表示(名前を短くして数を付ける。持っている枠は明るく)
    private void showHotbar(JSONArray bar, int selected) {
        for (int i = 0; i < 9; i++) {
            JSONObject item = bar == null ? null : bar.optJSONObject(i);
            String name = item == null ? "" : item.optString("name").replace("minecraft:", "").replace("_", " ");
            if (name.length() > 10) name = name.substring(0, 10);
            hotbarViews[i].setText(item == null ? "" : name + (item.optInt("count", 1) > 1 ? "\n×" + item.optInt("count") : ""));
            hotbarViews[i].setBackgroundColor(i == selected ? 0xccffffff : 0x66000000);
            hotbarViews[i].setTextColor(i == selected ? Color.BLACK : Color.WHITE);
        }
    }

    private void touched() {
        lastTouchAt = System.currentTimeMillis();
    }

    // 操作が変わった: 次に送るのを待たずに送る
    private final Object kickLock = new Object();
    private void kick() {
        synchronized (kickLock) { kickLock.notifyAll(); }
    }

    private boolean controlling() {
        return hold || inventoryOpen || jump || attack || mine || use || useHold || tap || flyToggle || drop || slotRequest >= 0 || looking || Math.abs(stickX) > 0.2f || Math.abs(stickY) > 0.2f
            || System.currentTimeMillis() - lastTouchAt < 400;
    }

    // ---------- サーバーとのやりとり ----------

    private void poseLoop() {
        while (running) {
            String body = request("GET", botPath + "/pose", null);
            try {
                if (body != null) {
                    JSONObject p = new JSONObject(body);
                    if (p.optBoolean("spawned", true) && p.has("x")) {
                        Pose pose = new Pose();
                        pose.x = (float) p.getDouble("x");
                        pose.y = (float) p.getDouble("y");
                        pose.z = (float) p.getDouble("z");
                        pose.time = p.isNull("time") ? -1 : p.optInt("time", -1);
                        // 手で動かしていないときは、画面の向きを bot の向きに合わせる
                        if (!controlling()) {
                            yaw = (float) p.optDouble("yaw", yaw);
                            pitch = (float) p.optDouble("pitch", pitch);
                        }
                        JSONArray list = p.optJSONArray("entities");
                        if (list != null) {
                            for (int i = 0; i < list.length(); i++) {
                                JSONObject e = list.getJSONObject(i);
                                Ent ent = new Ent();
                                ent.id = e.optString("id", String.valueOf(i));
                                ent.kind = e.optString("kind");
                                ent.name = e.optString("name");
                                ent.tag = e.optString("tag");
                                ent.x = (float) e.getDouble("x"); ent.y = (float) e.getDouble("y"); ent.z = (float) e.getDouble("z");
                                ent.h = (float) e.optDouble("h", 1.8);
                                ent.yaw = (float) e.optDouble("yaw", 0);
                                pose.entities.add(ent);
                                EntityModels em = entityModels;
                                if (em != null && !"item".equals(ent.kind)) em.get(identifierOf(ent));
                            }
                        }
                        renderer.pose = pose;
                        flyingNow = p.optBoolean("flying");
                        creativeNow = p.optBoolean("creative");
                        JSONObject look = p.optJSONObject("look");
                        final String text = bot + "  ♥ " + (p.isNull("hp") ? "?" : (int) p.getDouble("hp"))
                            + (p.isNull("food") ? "" : "  🍖 " + (int) p.getDouble("food"))
                            + "\n" + (int) Math.floor(pose.x) + " " + (int) Math.floor(pose.y) + " " + (int) Math.floor(pose.z)
                            + (look != null ? "\n見ている: " + look.optString("name") : "")
                            + (p.optBoolean("creative") ? "\n🎨 クリエイティブ" + (p.optBoolean("flying") ? "(飛んでいる)" : "") : "")
                            + "\n" + (p.optBoolean("manual") ? "🎮 手で動かし中" + (p.optBoolean("digging") ? "(掘っている)" : "") : "🤖 自分で動いている");
                        if (p.optBoolean("windowOpen") && !inventoryOpen) ui.post(this::openInventory);
                        JSONObject form = p.optJSONObject("form");
                        if (form != null && form.optInt("id", -1) != shownFormId) {
                            shownFormId = form.optInt("id", -1);
                            final JSONObject f = form;
                            ui.post(() -> showForm(f));
                        }
                        final JSONArray bar = p.optJSONArray("hotbar");
                        final int selected = p.optInt("selected", 0);
                        if (System.currentTimeMillis() - hudAt > 250) {
                            hudAt = System.currentTimeMillis();
                            ui.post(() -> {
                                hud.setText(text);
                                showHotbar(bar, selected);
                            });
                        }
                    } else {
                        ui.post(() -> hud.setText(bot + "\nサーバーに入っていません"));
                    }
                } else {
                    ui.post(() -> hud.setText(bot + "\nbot につながりません(動いていますか?)"));
                }
            } catch (Exception ignored) {
            }
            sleep(50);
        }
    }

    private void viewLoop() {
        String rev = "";
        while (running) {
            String body = request("GET", botPath + "/view?radius=24&rev=" + rev, null);
            try {
                if (body != null) {
                    JSONObject v = new JSONObject(body);
                    if (v.has("blocks")) {
                        rev = v.optString("rev");
                        JSONObject origin = v.getJSONObject("origin");
                        JSONObject size = v.getJSONObject("size");
                        JSONArray pal = v.getJSONArray("palette");
                        JSONArray tex = v.optJSONArray("textures");
                        JSONArray nameList = v.optJSONArray("names");
                        JSONArray flagList = v.optJSONArray("flags");
                        int[] palette = new int[pal.length()];
                        int[] textures = new int[pal.length()];
                        int[] flags = new int[pal.length()];
                        String[] names = new String[pal.length()];
                        for (int i = 0; i < palette.length; i++) {
                            palette[i] = pal.getInt(i);
                            textures[i] = tex != null ? tex.optInt(i) : 0;
                            flags[i] = flagList != null ? flagList.optInt(i) : 0;
                            names[i] = nameList != null ? nameList.optString(i) : "";
                        }
                        // 本物(Minecraft 本体)と同じ構造で絵を探す。なければアプリの模様
                        ResourcePack pack = ResourcePack.get(getApplicationContext());
                        if (pack != null && !packNoted) {
                            packNoted = true;
                            final String src = new java.io.File(pack.source).getName();
                            ui.post(() -> android.widget.Toast.makeText(this, "Minecraft 本体の絵を使います(" + src + ")", android.widget.Toast.LENGTH_SHORT).show());
                        }
                        if (fallbackAtlas == null) fallbackAtlas = Atlas.build();
                        ResourcePack.Built built = ResourcePack.build(pack, names, palette, textures, fallbackAtlas);
                        byte[] blocks = Base64.decode(v.getString("blocks"), Base64.DEFAULT);
                        float[] mesh = Mesher.build(blocks, size.getInt("x"), size.getInt("y"), size.getInt("z"), built.palette,
                            built.up, built.side, built.down, flags, built.cols, built.rows);
                        renderer.setAtlas(built.atlas);
                        renderer.setMesh(mesh, origin.getInt("x"), origin.getInt("y"), origin.getInt("z"));
                        renderer.setBlocks(blocks, size.getInt("x"), size.getInt("y"), size.getInt("z"), origin.getInt("x"), origin.getInt("y"), origin.getInt("z"));
                    }
                }
            } catch (Exception ignored) {
            }
            sleep(1000);
        }
    }

    private void controlLoop() {
        while (running) {
            if (controlling()) {
                wasControlling = true;
                boolean hit = attack, placeOrUse = use, throwOne = drop, tapped = tap, fly = flyToggle;
                int slot = slotRequest;
                attack = false; use = false; drop = false; tap = false; flyToggle = false; slotRequest = -1;
                String json = "{\"forward\":" + (stickY < -0.35f) + ",\"back\":" + (stickY > 0.35f)
                    + ",\"left\":" + (stickX < -0.35f) + ",\"right\":" + (stickX > 0.35f)
                    + ",\"jump\":" + jump + ",\"sneak\":" + (sneak || keySneak) + ",\"sprint\":" + (sprint || keySprint)
                    + ",\"attack\":" + hit + ",\"mine\":" + mine + ",\"use\":" + placeOrUse + ",\"useHold\":" + useHold + ",\"tap\":" + tapped + ",\"flyToggle\":" + fly + ",\"drop\":" + throwOne
                    + (slot >= 0 ? ",\"slot\":" + slot : "")
                    + ",\"yaw\":" + yaw + ",\"pitch\":" + pitch + "}";
                request("POST", botPath + "/control", json);
            } else if (wasControlling) {
                wasControlling = false;
                request("POST", botPath + "/release", "{}");
            }
            // 0.05秒ごと。スティックなどが変わったら、待たずにすぐ送る
            synchronized (kickLock) {
                try { kickLock.wait(50); } catch (InterruptedException ignored) {}
            }
        }
    }

    private static String request(String method, String url, String body) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(1000);
            c.setReadTimeout(4000);
            c.setRequestProperty("X-Bot-UI", "1");
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) {
                    out.write(body.getBytes("UTF-8"));
                }
            }
            if (c.getResponseCode() != 200) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] b = new byte[16384];
                int n;
                while ((n = in.read(b)) > 0) buf.write(b, 0, n);
                return buf.toString("UTF-8");
            }
        } catch (Exception e) {
            return null;
        }
        // (disconnect しないで、つながりを使い回す。毎回つなぎ直すと遅い)
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }

    private static float wrap(float deg) {
        deg %= 360f;
        if (deg >= 180f) deg -= 360f;
        if (deg < -180f) deg += 360f;
        return deg;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    // ---------- ボタン ----------

    interface Toggle { void set(boolean on); }

    private Button styled(String label) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setAlpha(0.85f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(110), dp(48));
        lp.topMargin = dp(6);
        b.setLayoutParams(lp);
        return b;
    }

    private Button holdButton(String label, Toggle t) {
        Button b = styled(label);
        b.setOnTouchListener((v, e) -> {
            int a = e.getActionMasked();
            if (a == MotionEvent.ACTION_DOWN) { t.set(true); touched(); kick(); v.setPressed(true); }
            else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) { t.set(false); kick(); v.setPressed(false); }
            return true;
        });
        return b;
    }

    private Button tapButton(String label, Runnable r) {
        Button b = styled(label);
        b.setOnClickListener(v -> { r.run(); touched(); kick(); });
        return b;
    }

    private Button toggleButton(String label, Toggle t) {
        Button b = styled(label);
        final boolean[] on = {false};
        b.setOnClickListener(v -> {
            on[0] = !on[0];
            t.set(on[0]);
            b.setText(on[0] ? "✓ " + label : label);
            touched();
        });
        return b;
    }

    // 十字キーとキーボードの前後左右 → 移動の向き(先読みにも使う)
    private void updateMove() {
        boolean f = padF || keyF, b = padB || keyB, l = padL || keyL, r = padR || keyR;
        stickY = f && !b ? -1f : b && !f ? 1f : 0f;
        stickX = r && !l ? 1f : l && !r ? -1f : 0f;
        touched();
        kick();
    }

    // ---------- 十字キー(Bedrock のタッチ) ----------

    private boolean flyDownHeld;

    // ジャンプを 0.3 秒以内に2回で、飛ぶ・やめる(Bedrock と同じ。クリエイティブ・飛べるときだけ bot が飛ぶ)
    private void jumpPressed() {
        long now = System.currentTimeMillis();
        if (now - lastJumpAt < 300) { flyToggle = true; lastJumpAt = 0; }
        else lastJumpAt = now;
    }

    // ---------- クリエイティブの持ち物 ----------

    private void openCreative() {
        new Thread(() -> {
            String body = request("GET", botPath + "/creativelist", null);
            final List<String> names = new ArrayList<>();
            final List<Integer> entries = new ArrayList<>();
            boolean creative = false;
            try {
                JSONObject r = new JSONObject(body);
                creative = r.optBoolean("creative");
                JSONArray items = r.optJSONArray("items");
                if (items != null) for (int i = 0; i < items.length(); i++) {
                    names.add(items.getJSONObject(i).optString("name"));
                    entries.add(items.getJSONObject(i).optInt("entry"));
                }
            } catch (Exception ignored) {
            }
            final boolean isCreative = creative;
            ui.post(() -> showCreative(names, entries, isCreative));
        }).start();
    }

    private void showCreative(List<String> names, List<Integer> entries, boolean creative) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(12), dp(4), dp(12), 0);
        TextView note = new TextView(this);
        note.setText(creative ? "タップで手の枠に出します(" + names.size() + " 個)" : "いまはクリエイティブではありません。下のボタンで切り替えられます(OP が要ります)");
        box.addView(note);
        LinearLayout modes = new LinearLayout(this);
        modes.addView(smallButton("クリエイティブにする", v -> sendChat("!cmd /gamemode creative")));
        modes.addView(smallButton("サバイバルにする", v -> sendChat("!cmd /gamemode survival")));
        box.addView(modes);
        final android.widget.EditText search = new android.widget.EditText(this);
        search.setHint("さがす(例: diamond)");
        search.setSingleLine(true);
        box.addView(search);
        final List<String> shown = new ArrayList<>(names);
        final List<Integer> shownEntries = new ArrayList<>(entries);
        final android.widget.ArrayAdapter<String> adapter = new android.widget.ArrayAdapter<>(this, android.R.layout.simple_list_item_1, shown);
        android.widget.ListView list = new android.widget.ListView(this);
        list.setAdapter(adapter);
        box.addView(list, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(260)));
        search.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence c, int a, int b, int d) {}
            public void onTextChanged(CharSequence c, int a, int b, int d) {}
            public void afterTextChanged(android.text.Editable e) {
                String q = e.toString().trim().toLowerCase().replace(' ', '_');
                shown.clear();
                shownEntries.clear();
                for (int i = 0; i < names.size(); i++) {
                    if (q.isEmpty() || names.get(i).contains(q)) { shown.add(names.get(i)); shownEntries.add(entries.get(i)); }
                }
                adapter.notifyDataSetChanged();
            }
        });
        list.setOnItemClickListener((parent, view, pos, id) -> {
            final String json = "{\"entry\":" + shownEntries.get(pos) + "}";
            inventoryRequest("/creativetake", json);
            android.widget.Toast.makeText(this, shown.get(pos) + " を出します", android.widget.Toast.LENGTH_SHORT).show();
        });
        new android.app.AlertDialog.Builder(this).setTitle("🎨 クリエイティブ").setView(box).setNegativeButton("閉じる", null).show();
    }

    private void sendChat(String text) {
        new Thread(() -> request("POST", botPath + "/chat", "{\"text\":" + JSONObject.quote(text) + "}")).start();
    }

    private class DPad extends View {
        private final Paint pad = new Paint(Paint.ANTI_ALIAS_FLAG), on = new Paint(Paint.ANTI_ALIAS_FLAG), arrow = new Paint(Paint.ANTI_ALIAS_FLAG);
        private int pointer = -1;

        DPad(Context c) {
            super(c);
            pad.setColor(0x66000000);
            on.setColor(0x99ffffff);
            arrow.setColor(Color.WHITE);
            arrow.setTextSize(dp(22));
            arrow.setTextAlign(Paint.Align.CENTER);
        }

        // 9つのマス(3×3)。0 1 2 / 3 4 5 / 6 7 8。1 前・7 後ろ・3 左・5 右・4 しゃがみ・0 2 は前を押しているあいだの斜め前
        private int cell(float x, float y) {
            int cx = (int) Math.max(0, Math.min(2, x / (getWidth() / 3f)));
            int cy = (int) Math.max(0, Math.min(2, y / (getHeight() / 3f)));
            return cy * 3 + cx;
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth() / 3f, h = getHeight() / 3f;
            String[] labels = {"↖", "▲", "↗", "◀", sneak ? "●" : "○", "▶", "", "▼", ""};
            boolean[] lit = {padF && padL, padF && !padL && !padR, padF && padR, padL && !padF, sneak, padR && !padF, false, padB, false};
            for (int i = 0; i < 9; i++) {
                if ((i == 0 || i == 2) && !padF) continue; // 斜め前は前を押しているあいだだけ
                if (i == 6 || i == 8) continue;
                float x = (i % 3) * w, y = (i / 3) * h;
                canvas.drawRoundRect(x + 3, y + 3, x + w - 3, y + h - 3, dp(8), dp(8), lit[i] ? on : pad);
                canvas.drawText(labels[i], x + w / 2, y + h / 2 + dp(8), arrow);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            int a = e.getActionMasked();
            if (a == MotionEvent.ACTION_DOWN && cell(e.getX(), e.getY()) == 4) {
                // 真ん中: しゃがみの切り替え(飛んでいるあいだは、押しているあいだ下がる)
                if (flyingNow) { flyDownHeld = true; sneak = true; }
                else sneak = !sneak;
                invalidate();
                touched(); kick();
                return true;
            }
            if (flyDownHeld && (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL)) {
                flyDownHeld = false;
                sneak = false;
                invalidate();
                touched(); kick();
                return true;
            }
            if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
                padF = padB = padL = padR = false;
                sprint = false;
            } else {
                int c = cell(e.getX(), e.getY());
                boolean wasF = padF;
                padF = c == 0 || c == 1 || c == 2 || (padF && c == 4);
                padB = c == 7;
                padL = c == 0 || c == 3;
                padR = c == 2 || c == 5;
                // 前を 0.3 秒以内に2回でダッシュ(Bedrock と同じ)
                if (padF && !wasF && a == MotionEvent.ACTION_DOWN) {
                    if (System.currentTimeMillis() - lastForwardAt < 300) sprint = true;
                    lastForwardAt = System.currentTimeMillis();
                }
                if (!padF) sprint = false;
            }
            updateMove();
            invalidate();
            return true;
        }
    }

    // 押しているあいだ true になる丸いボタン(ジャンプ)
    private class RoundButton extends View {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final String label;
        private final Toggle toggle;
        private boolean down;

        RoundButton(Context c, String label, Toggle toggle) {
            super(c);
            this.label = label;
            this.toggle = toggle;
            text.setColor(Color.WHITE);
            text.setTextSize(dp(28));
            text.setTextAlign(Paint.Align.CENTER);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            fill.setColor(down ? 0x99ffffff : 0x66000000);
            float r = getWidth() / 2f;
            canvas.drawCircle(r, r, r - 2, fill);
            canvas.drawText(label, r, r + dp(10), text);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            int a = e.getActionMasked();
            boolean now = !(a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL);
            if (now != down) { down = now; toggle.set(now); invalidate(); }
            return true;
        }
    }

    private Button smallTop(String label, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setAlpha(0.85f);
        if (l != null) b.setOnClickListener(l);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(52), dp(46)));
        return b;
    }

    // チャット(アプリのチャット欄と同じ。!cmd なども使える)
    private void openChat() {
        final android.widget.EditText input = new android.widget.EditText(this);
        input.setSingleLine(true);
        input.setHint("チャット・!cmd …");
        new android.app.AlertDialog.Builder(this)
            .setTitle("💬 " + bot)
            .setView(input)
            .setPositiveButton("送る", (d, w) -> {
                final String text = input.getText().toString().trim();
                if (text.isEmpty()) return;
                new Thread(() -> {
                    try {
                        request("POST", botPath + "/chat", "{\"text\":" + JSONObject.quote(text) + "}");
                    } catch (Exception ignored) {
                    }
                }).start();
            })
            .setNegativeButton("やめる", null)
            .show();
    }

    // ---------- キーボード・マウス(Bedrock の PC 版と同じ) ----------
    // W A S D 移動・Space ジャンプ・Shift しゃがみ・Ctrl ダッシュ・E 持ち物・Q 捨てる・1〜9 ホットバー・T / Enter チャット・F5 視点・Esc 閉じる
    // マウス: 左ボタン 掘る・攻撃、右ボタン 使う、動かすと向き(画面をクリックで捕まえる)、ホイール ホットバー

    @Override
    public boolean dispatchKeyEvent(android.view.KeyEvent e) {
        int code = e.getKeyCode();
        boolean down = e.getAction() == android.view.KeyEvent.ACTION_DOWN;
        boolean first = down && e.getRepeatCount() == 0;
        switch (code) {
            case android.view.KeyEvent.KEYCODE_W: keyF = down; updateMove(); return true;
            case android.view.KeyEvent.KEYCODE_S: keyB = down; updateMove(); return true;
            case android.view.KeyEvent.KEYCODE_A: keyL = down; updateMove(); return true;
            case android.view.KeyEvent.KEYCODE_D: keyR = down; updateMove(); return true;
            case android.view.KeyEvent.KEYCODE_SPACE: jump = down; if (first) jumpPressed(); touched(); kick(); return true;
            case android.view.KeyEvent.KEYCODE_SHIFT_LEFT: case android.view.KeyEvent.KEYCODE_SHIFT_RIGHT: keySneak = down; touched(); kick(); return true;
            case android.view.KeyEvent.KEYCODE_CTRL_LEFT: case android.view.KeyEvent.KEYCODE_CTRL_RIGHT: keySprint = down; touched(); kick(); return true;
            case android.view.KeyEvent.KEYCODE_E: if (first) { if (inventoryOpen) closeInventory(); else openInventory(); } return true;
            case android.view.KeyEvent.KEYCODE_Q: if (first) { drop = true; touched(); kick(); } return true;
            case android.view.KeyEvent.KEYCODE_T: case android.view.KeyEvent.KEYCODE_ENTER: if (first) openChat(); return true;
            case android.view.KeyEvent.KEYCODE_F5: if (first) camMode = (camMode + 1) % 3; return true;
            case android.view.KeyEvent.KEYCODE_ESCAPE: if (first) { if (inventoryOpen) closeInventory(); else finish(); } return true;
            default:
                if (code >= android.view.KeyEvent.KEYCODE_1 && code <= android.view.KeyEvent.KEYCODE_9) {
                    if (first) { slotRequest = code - android.view.KeyEvent.KEYCODE_1; touched(); kick(); }
                    return true;
                }
        }
        return super.dispatchKeyEvent(e);
    }

    private int mouseSlot;

    // マウスを捕まえて、動かした分だけ向きを変える
    private void setupMouse() {
        glView.setFocusable(true);
        glView.setFocusableInTouchMode(true);
        glView.setOnGenericMotionListener((v, e) -> {
            if (e.isFromSource(android.view.InputDevice.SOURCE_MOUSE) && e.getActionMasked() == MotionEvent.ACTION_BUTTON_PRESS && !v.hasPointerCapture()) {
                v.requestFocus();
                v.requestPointerCapture();
                return true;
            }
            return false;
        });
        glView.setOnCapturedPointerListener((v, e) -> {
            int a = e.getActionMasked();
            if (a == MotionEvent.ACTION_MOVE || a == MotionEvent.ACTION_HOVER_MOVE) {
                yaw = wrap(yaw + e.getX() * 0.15f);
                pitch = Math.max(-89f, Math.min(89f, pitch + e.getY() * 0.15f));
                touched();
            } else if (a == MotionEvent.ACTION_BUTTON_PRESS || a == MotionEvent.ACTION_BUTTON_RELEASE) {
                int buttons = e.getButtonState();
                mine = (buttons & MotionEvent.BUTTON_PRIMARY) != 0;
                boolean right = (buttons & MotionEvent.BUTTON_SECONDARY) != 0;
                if (right && !useHold) use = true;
                useHold = right;
                touched(); kick();
            } else if (a == MotionEvent.ACTION_SCROLL) {
                float wheel = e.getAxisValue(MotionEvent.AXIS_VSCROLL);
                mouseSlot = ((mouseSlot + (wheel < 0 ? 1 : -1)) % 9 + 9) % 9;
                slotRequest = mouseSlot;
                touched(); kick();
            }
            return true;
        });
    }

    // ---------- スティック(前の版。今は十字キー) ----------

    private class Stick extends View {
        private final Paint base = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint knob = new Paint(Paint.ANTI_ALIAS_FLAG);

        Stick(Context c) {
            super(c);
            base.setColor(0x55ffffff);
            knob.setColor(0xccffffff);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float r = getWidth() / 2f;
            canvas.drawCircle(r, r, r, base);
            canvas.drawCircle(r + stickX * r * 0.6f, r + stickY * r * 0.6f, r * 0.35f, knob);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            float r = getWidth() / 2f;
            int a = e.getActionMasked();
            if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
                stickX = 0; stickY = 0;
            } else {
                float dx = (e.getX() - r) / r, dy = (e.getY() - r) / r;
                float len = (float) Math.sqrt(dx * dx + dy * dy);
                if (len > 1f) { dx /= len; dy /= len; }
                stickX = dx; stickY = dy;
                touched();
                kick();
            }
            invalidate();
            return true;
        }
    }

    // ---------- 描く(OpenGL ES 3) ----------

    static class Ent {
        String id, kind, name, tag;
        float x, y, z, h, yaw;
    }

    // 相手 → Minecraft の identifier
    static String identifierOf(Ent e) {
        if ("player".equals(e.kind)) return "minecraft:player";
        String n = e.name == null ? "" : e.name;
        return n.contains(":") ? n : "minecraft:" + n;
    }

    static class Pose {
        float x, y, z;
        int time = -1; // 0〜24000(ゲーム内の時刻。サーバーから届かないときは -1)
        final List<Ent> entities = new ArrayList<>();
    }

    // 頭の上の名前(描く側が画面の位置を計算し、上に重ねた View が文字を描く)
    static class Label {
        float sx, sy;
        String text;
        int color;
    }

    private class Renderer implements GLSurfaceView.Renderer {
        volatile Pose pose;
        volatile List<Label> labels = new ArrayList<>();
        private volatile float[] pendingMesh;
        private volatile int[] pendingOrigin;
        private int program, uMvp, uFog, uUseTex, uTex, texture;
        // 空(太陽・星・月。mcraft2 の VS_SKY/FS_SKY を移植。深度を書かず、地形の前に描く)
        private int skyProgram, uSkyRight, uSkyUp, uSkyFwd, uSkyTanH, uSkyAspect,
            uSkySunDir, uSkyZenith, uSkyHorizon, uSkySunsetCol, uSkySunset, uSkyStar, uSkyTime, uSkyDayAngle;
        private final long skyStartAt = System.nanoTime();
        private float fogR = FOG_R, fogG = FOG_G, fogB = FOG_B; // 空の horizon の色(毎フレーム computeSkyState が更新。地形のフォグにも使う)
        // 太陽の方向・空の色(computeSkyState が毎フレーム更新。drawSky と影の両方で使う ― mcraft2 の computeSky 結果の再利用)
        private float sunDirX, sunDirY = 1f, sunDirZ;
        private float zenithR, zenithG, zenithB, sunsetF, starF, dayAngle;
        // 影(シャドウマップ。mcraft2 の gfx.h の makeShadowMap・render.h の computeShadowMatrix を単純化して移植。
        // 既存の1本のメッシュ VBO をそのまま light-space から描くだけ(不透明な面のみ。mob には影を落とさない・2フレームに1回だけ更新)
        private int shadowProgram, uShadowVsLvp, uShadowFsTex;
        private int shadowFbo, shadowTex, shadowSize;
        private boolean shadowOK, haveShadowEver;
        private int shadowFrameCounter;
        private int uLvp, uShadowTex, uSunDirLoc, uShadowOnLoc, uShadowTexelLoc;
        private final float[] lightView = new float[16], lightProj = new float[16], lvp = new float[16];
        private static final float SHADOW_HALF_EXTENT = 44f;
        private int vbo, opaqueCount, clearCount;
        private int[] origin = {0, 0, 0};
        private final float[] proj = new float[16], view = new float[16], mvp = new float[16];
        private static final float FOG_R = 0.62f, FOG_G = 0.78f, FOG_B = 0.95f;
        private int width = 1, height = 1;
        // 画面に出している位置と向き(届いた位置へ、なめらかに近づける)
        private float camX, camY, camZ, camYaw, camPitch;
        private boolean camReady;
        private long lastFrameAt;
        // 相手: id ごとに、画面に出している位置と向き(届いた位置へ、なめらかに近づける)
        private final java.util.HashMap<String, float[]> shown = new java.util.HashMap<>();
        private final java.util.HashMap<String, float[][]> modelCache = new java.util.HashMap<>();
        private float[] modelData = new float[0];
        private final List<Object[]> realQueue = new ArrayList<>();
        private float[] realData = new float[0];
        private FloatBuffer realBuffer;

        // 本物の形(Minecraft 本体の mob)を、mob ごとの絵で描く
        private void drawRealModels(List<Ent> list, int stride) {
            if (realQueue.isEmpty()) return;
            GLES30.glUniform1i(uUseTex, 1);
            // (Bedrock の形は x を逆にしたので、面の裏表が入れ替わっている。裏を省くのをやめる)
            GLES30.glDisable(GLES30.GL_CULL_FACE);
            for (Object[] q : realQueue) {
                EntityModels.Model m = (EntityModels.Model) q[0];
                if (m.glTexture == 0) {
                    int[] ids = new int[1];
                    GLES30.glGenTextures(1, ids, 0);
                    m.glTexture = ids[0];
                    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, m.glTexture);
                    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST);
                    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST);
                    android.opengl.GLUtils.texImage2D(GLES30.GL_TEXTURE_2D, 0, m.texture, 0);
                }
                float bx = (float) q[1], by = (float) q[2], bz = (float) q[3], yawDeg = (float) q[4];
                // 形の前は -Z。向き yaw の方へ向ける(yaw 0 は +Z なので 180 度回す)
                double r = Math.toRadians(yawDeg + 180);
                float cos = (float) Math.cos(r), sin = (float) Math.sin(r);
                float[] src = m.vertices;
                if (realData.length < src.length) {
                    realData = new float[src.length * 2];
                    realBuffer = ByteBuffer.allocateDirect(realData.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
                }
                for (int i = 0; i < src.length; i += Mesher.FLOATS) {
                    float mx = src[i], my = src[i + 1], mz = src[i + 2];
                    realData[i] = bx + mx * cos - mz * sin;
                    realData[i + 1] = by + my;
                    realData[i + 2] = bz + mx * sin + mz * cos;
                    for (int k = 3; k < Mesher.FLOATS; k++) realData[i + k] = src[i + k];
                }
                FloatBuffer fb = realBuffer;
                fb.clear();
                fb.put(realData, 0, src.length);
                GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, m.glTexture);
                fb.position(0);
                GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, stride, fb);
                fb.position(3);
                GLES30.glVertexAttribPointer(1, 2, GLES30.GL_FLOAT, false, stride, fb);
                fb.position(5);
                GLES30.glVertexAttribPointer(2, 4, GLES30.GL_FLOAT, false, stride, fb);
                bindVertexFormat(stride);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, src.length / Mesher.FLOATS);
            }
            realQueue.clear();
            GLES30.glEnable(GLES30.GL_CULL_FACE);
            // ブロックの絵に戻す
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture);
        }
        private FloatBuffer modelBuffer;

        // カメラが壁の中に入らないように、ブロックも覚えておく
        private volatile byte[] solid;
        private volatile int[] solidSize, solidOrigin;

        private volatile android.graphics.Bitmap pendingAtlas;
        private android.graphics.Bitmap lastAtlas;

        void setAtlas(android.graphics.Bitmap atlas) {
            pendingAtlas = atlas;
        }

        void setMesh(float[] mesh, int ox, int oy, int oz) {
            pendingOrigin = new int[] {ox, oy, oz};
            pendingMesh = mesh;
        }

        void setBlocks(byte[] blocks, int sx, int sy, int sz, int ox, int oy, int oz) {
            solidSize = new int[] {sx, sy, sz};
            solidOrigin = new int[] {ox, oy, oz};
            solid = blocks;
        }

        // 体(幅 0.6・高さ 1.8)がその位置でブロックに重なるか
        private boolean bodyBlocked(float x, float y, float z) {
            float r = 0.3f;
            for (float dy : new float[] {0.1f, 0.9f, 1.7f}) {
                if (blocked(x - r, y + dy, z - r) || blocked(x + r, y + dy, z - r) || blocked(x - r, y + dy, z + r) || blocked(x + r, y + dy, z + r)) return true;
            }
            return false;
        }

        // ワールド座標のマスにブロックがあるか
        private boolean blocked(float wx, float wy, float wz) {
            byte[] b = solid;
            int[] sz = solidSize, o = solidOrigin;
            if (b == null || sz == null || o == null) return false;
            int x = (int) Math.floor(wx) - o[0], y = (int) Math.floor(wy) - o[1], z = (int) Math.floor(wz) - o[2];
            if (x < 0 || y < 0 || z < 0 || x >= sz[0] || y >= sz[1] || z >= sz[2]) return false;
            return b[(y * sz[2] + z) * sz[0] + x] != 0;
        }

        @Override
        public void onSurfaceCreated(GL10 gl, EGLConfig config) {
            program = link(
                "#version 300 es\n"
                    + "layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUv; layout(location=2) in vec4 aCol;\n"
                    + "uniform mat4 uMvp; out vec2 vUv; out vec4 vCol; out float vDist;\n"
                    + "void main(){ gl_Position = uMvp * vec4(aPos, 1.0); vUv = aUv; vCol = aCol; vDist = gl_Position.w; }\n",
                "#version 300 es\nprecision mediump float;\n"
                    + "in vec2 vUv; in vec4 vCol; in float vDist; uniform vec3 uFog; uniform bool uUseTex; uniform sampler2D uTex; out vec4 o;\n"
                    + "void main(){ vec4 t = uUseTex ? texture(uTex, vUv) : vec4(1.0); vec4 c = t * vCol; if (c.a < 0.1) discard;\n"
                    + "  float f = clamp((vDist - 30.0) / 22.0, 0.0, 1.0); o = vec4(mix(c.rgb, uFog, f), c.a); }\n");
            uMvp = GLES30.glGetUniformLocation(program, "uMvp");
            uFog = GLES30.glGetUniformLocation(program, "uFog");
            uUseTex = GLES30.glGetUniformLocation(program, "uUseTex");
            uTex = GLES30.glGetUniformLocation(program, "uTex");

            // 空(フルスクリーンの三角形。頂点バッファ無し、gl_VertexID だけで作る)
            skyProgram = link(
                "#version 300 es\n"
                    + "out vec2 vN;\n"
                    + "void main(){\n"
                    + "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n"
                    + "  vN = p * 2.0 - 1.0;\n"
                    + "  gl_Position = vec4(vN, 1.0, 1.0);\n"
                    + "}\n",
                "#version 300 es\nprecision highp float;\n"
                    + "in vec2 vN;\n"
                    + "uniform vec3 uRight, uUp, uFwd; uniform float uTanH, uAspect;\n"
                    + "uniform vec3 uSunDir; uniform vec3 uZenith, uHorizon, uSunsetCol;\n"
                    + "uniform float uSunset, uStar, uTime, uDayAngle;\n"
                    + "out vec4 o;\n"
                    + "float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }\n"
                    + "void main(){\n"
                    + "  vec3 dir = normalize(uFwd + vN.x * uAspect * uTanH * uRight + vN.y * uTanH * uUp);\n"
                    + "  float h = dir.y;\n"
                    + "  vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.5));\n"
                    + "  if (h < 0.0) col = mix(uHorizon, uHorizon * 0.75, clamp(-h * 4.0, 0.0, 1.0));\n"
                    + "  float sd = max(dot(dir, uSunDir), 0.0);\n"
                    + "  float glow = (pow(sd, 5.0) * 0.8 + pow(sd, 40.0) * 0.6) * uSunset;\n"
                    + "  col += uSunsetCol * glow * (1.0 - clamp(h * 1.4, 0.0, 1.0));\n"
                    + "  if (uStar > 0.01 && h > -0.1) {\n"
                    + "    float c = cos(uDayAngle), s = sin(uDayAngle);\n"
                    + "    vec3 sp = vec3(dir.x * c + dir.y * s, -dir.x * s + dir.y * c, dir.z);\n"
                    + "    vec3 g = sp * 90.0; vec3 id = floor(g); vec3 f = fract(g) - 0.5;\n"
                    + "    float r = hash(id);\n"
                    + "    if (r > 0.985) {\n"
                    + "      float d = length(f);\n"
                    + "      float tw = 0.7 + 0.3 * sin(uTime * 2.0 + r * 80.0);\n"
                    + "      col += vec3(0.9, 0.95, 1.0) * smoothstep(0.35, 0.0, d) * uStar * tw * (r - 0.985) * 60.0;\n"
                    + "    }\n"
                    + "  }\n"
                    + "  vec3 sunDir = uSunDir;\n"
                    + "  float ds = dot(dir, sunDir);\n"
                    + "  vec3 sR = normalize(cross(sunDir, vec3(0.0, 0.0, 1.0))), sU = cross(sR, sunDir);\n"
                    + "  if (ds > 0.0) {\n"
                    + "    vec3 q = dir / ds - sunDir; vec2 uv = vec2(dot(q, sR), dot(q, sU));\n"
                    + "    float a = max(abs(uv.x), abs(uv.y));\n"
                    + "    float vis = smoothstep(-0.25, 0.05, sunDir.y);\n"
                    + "    if (a < 0.13) col = mix(col, mix(vec3(1.0, 0.98, 0.85), vec3(1.0, 0.85, 0.4), smoothstep(0.07, 0.13, a)), vis);\n"
                    + "    col += vec3(1.0, 0.8, 0.45) * 0.30 * exp(-length(uv) * 7.0) * vis;\n"
                    + "  }\n"
                    + "  vec3 moonDir = -sunDir;\n"
                    + "  float dm = dot(dir, moonDir);\n"
                    + "  vec3 mR = normalize(cross(moonDir, vec3(0.0, 0.0, 1.0))), mU = cross(mR, moonDir);\n"
                    + "  if (dm > 0.0) {\n"
                    + "    vec3 q = dir / dm - moonDir; vec2 uv = vec2(dot(q, mR), dot(q, mU));\n"
                    + "    float a = max(abs(uv.x), abs(uv.y));\n"
                    + "    float vis = smoothstep(-0.25, 0.05, moonDir.y);\n"
                    + "    if (a < 0.085) {\n"
                    + "      vec2 cell = floor((uv + 0.085) / 0.0425);\n"
                    + "      float shade = 0.88 - 0.18 * step(0.72, hash(vec3(cell, 3.0)));\n"
                    + "      col = mix(col, vec3(shade, shade, shade * 1.02), vis);\n"
                    + "    }\n"
                    + "    col += vec3(0.5, 0.6, 0.8) * 0.12 * exp(-length(uv) * 9.0) * vis;\n"
                    + "  }\n"
                    + "  o = vec4(col, 1.0);\n"
                    + "}\n");
            uSkyRight = GLES30.glGetUniformLocation(skyProgram, "uRight");
            uSkyUp = GLES30.glGetUniformLocation(skyProgram, "uUp");
            uSkyFwd = GLES30.glGetUniformLocation(skyProgram, "uFwd");
            uSkyTanH = GLES30.glGetUniformLocation(skyProgram, "uTanH");
            uSkyAspect = GLES30.glGetUniformLocation(skyProgram, "uAspect");
            uSkySunDir = GLES30.glGetUniformLocation(skyProgram, "uSunDir");
            uSkyZenith = GLES30.glGetUniformLocation(skyProgram, "uZenith");
            uSkyHorizon = GLES30.glGetUniformLocation(skyProgram, "uHorizon");
            uSkySunsetCol = GLES30.glGetUniformLocation(skyProgram, "uSunsetCol");
            uSkySunset = GLES30.glGetUniformLocation(skyProgram, "uSunset");
            uSkyStar = GLES30.glGetUniformLocation(skyProgram, "uStar");
            uSkyTime = GLES30.glGetUniformLocation(skyProgram, "uTime");
            uSkyDayAngle = GLES30.glGetUniformLocation(skyProgram, "uDayAngle");
            int[] ids = new int[1];
            GLES30.glGenBuffers(1, ids, 0);
            vbo = ids[0];
            opaqueCount = clearCount = 0;
            // ブロックの模様の絵
            GLES30.glGenTextures(1, ids, 0);
            texture = ids[0];
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture);
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST);
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST);
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE);
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE);
            android.graphics.Bitmap atlas = lastAtlas != null ? lastAtlas : Atlas.build();
            android.opengl.GLUtils.texImage2D(GLES30.GL_TEXTURE_2D, 0, atlas, 0);
            GLES30.glEnable(GLES30.GL_DEPTH_TEST);
            GLES30.glEnable(GLES30.GL_CULL_FACE);
            GLES30.glBlendFunc(GLES30.GL_SRC_ALPHA, GLES30.GL_ONE_MINUS_SRC_ALPHA);
            GLES30.glClearColor(FOG_R, FOG_G, FOG_B, 1f);
            // (作り直された: mob の絵も作り直す)
            EntityModels em = entityModels;
            if (em != null) em.resetGl();
            // (作り直された: もう一度ブロックを送ってもらう)
            pendingMesh = lastMesh;
            pendingOrigin = lastOrigin;
        }

        private float[] lastMesh;
        private int[] lastOrigin;

        @Override
        public void onSurfaceChanged(GL10 gl, int w, int h) {
            width = Math.max(1, w);
            height = Math.max(1, h);
            GLES30.glViewport(0, 0, w, h);
            Matrix.perspectiveM(proj, 0, 70f, (float) width / height, 0.1f, 200f);
        }

        private void bindVertexFormat(int stride) {
            GLES30.glEnableVertexAttribArray(0);
            GLES30.glEnableVertexAttribArray(1);
            GLES30.glEnableVertexAttribArray(2);
        }

        @Override
        public void onDrawFrame(GL10 gl) {
            android.graphics.Bitmap atlas = pendingAtlas;
            if (atlas != null) {
                pendingAtlas = null;
                lastAtlas = atlas;
                GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture);
                android.opengl.GLUtils.texImage2D(GLES30.GL_TEXTURE_2D, 0, atlas, 0);
            }
            float[] mesh = pendingMesh;
            if (mesh != null) {
                pendingMesh = null;
                lastMesh = mesh;
                lastOrigin = pendingOrigin;
                origin = pendingOrigin;
                int floats = mesh.length - 1;
                FloatBuffer fb = ByteBuffer.allocateDirect(Math.max(4, floats * 4)).order(ByteOrder.nativeOrder()).asFloatBuffer();
                fb.put(mesh, 1, floats).position(0);
                GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo);
                GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, Math.max(4, floats * 4), fb, GLES30.GL_STATIC_DRAW);
                opaqueCount = (int) mesh[0];
                clearCount = floats / Mesher.FLOATS - opaqueCount;
            }
            GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT | GLES30.GL_DEPTH_BUFFER_BIT);
            Pose p = pose;
            if (p == null) return;

            long now = System.nanoTime();
            float dt = lastFrameAt == 0 ? 0.016f : Math.min(0.1f, (now - lastFrameAt) / 1e9f);
            lastFrameAt = now;
            float k = (float) (1 - Math.exp(-dt * 18));
            moveCamera(p, dt, k);

            // 目の位置(ブロックの形と同じく origin を 0 にした座標)と向き(Minecraft: yaw 0 = 南(+Z)、pitch + = 下)
            float ex = camX - origin[0], ey = camY + EYE - origin[1], ez = camZ - origin[2];
            double yr = Math.toRadians(camYaw), pr = Math.toRadians(camPitch);
            float dx = (float) (-Math.sin(yr) * Math.cos(pr)), dy = (float) -Math.sin(pr), dz = (float) (Math.cos(yr) * Math.cos(pr));
            int mode = camMode;
            if (mode == 0) {
                Matrix.setLookAtM(view, 0, ex, ey, ez, ex + dx, ey + dy, ez + dz, 0f, 1f, 0f);
            } else {
                // 三人称: 目から 4 ブロック、うしろ(または まえ)へ下がって、bot を見る。途中にブロックがあれば、その手前で止める
                float sign = mode == 1 ? -1f : 1f;
                float dist = 4f;
                for (float t = 0.2f; t <= 4f; t += 0.2f) {
                    if (blocked(camX + dx * sign * t, camY + EYE + dy * sign * t, camZ + dz * sign * t)) { dist = Math.max(0.3f, t - 0.3f); break; }
                }
                Matrix.setLookAtM(view, 0, ex + dx * sign * dist, ey + dy * sign * dist, ez + dz * sign * dist, ex, ey, ez, 0f, 1f, 0f);
            }
            Matrix.multiplyMM(mvp, 0, proj, 0, view, 0);

            GLES30.glDisable(GLES30.GL_DEPTH_TEST);
            GLES30.glDepthMask(false);
            drawSky(dx, dy, dz, p.time);
            GLES30.glDepthMask(true);
            GLES30.glEnable(GLES30.GL_DEPTH_TEST);

            GLES30.glUseProgram(program);
            GLES30.glUniformMatrix4fv(uMvp, 1, false, mvp, 0);
            GLES30.glUniform3f(uFog, fogR, fogG, fogB);
            GLES30.glUniform1i(uTex, 0);
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture);
            int stride = Mesher.FLOATS * 4;

            // ブロック(不透明)
            if (opaqueCount + clearCount > 0) {
                GLES30.glUniform1i(uUseTex, 1);
                GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo);
                bindVertexFormat(stride);
                GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, stride, 0);
                GLES30.glVertexAttribPointer(1, 2, GLES30.GL_FLOAT, false, stride, 12);
                GLES30.glVertexAttribPointer(2, 4, GLES30.GL_FLOAT, false, stride, 20);
                if (opaqueCount > 0) GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, opaqueCount);
                GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, 0);
            }

            // プレイヤー・mob(形)。三人称のときは自分も
            drawEntities(p, mode, dt, stride);

            // ブロック(透ける: 水・ガラス)は最後に重ねる。奥行きは書かない
            if (clearCount > 0) {
                GLES30.glUniform1i(uUseTex, 1);
                GLES30.glEnable(GLES30.GL_BLEND);
                GLES30.glDepthMask(false);
                GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo);
                GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, stride, 0);
                GLES30.glVertexAttribPointer(1, 2, GLES30.GL_FLOAT, false, stride, 12);
                GLES30.glVertexAttribPointer(2, 4, GLES30.GL_FLOAT, false, stride, 20);
                GLES30.glDrawArrays(GLES30.GL_TRIANGLES, opaqueCount, clearCount);
                GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, 0);
                GLES30.glDepthMask(true);
                GLES30.glDisable(GLES30.GL_BLEND);
            }
        }

        private float smooth01(float a, float b, float x) {
            float t = Math.max(0f, Math.min(1f, (x - a) / (b - a)));
            return t * t * (3f - 2f * t);
        }
        private void hex3(int hex, float[] out) {
            out[0] = ((hex >> 16) & 255) / 255f; out[1] = ((hex >> 8) & 255) / 255f; out[2] = (hex & 255) / 255f;
        }

        // 空を描く(mcraft2 の computeSky を単純化した版。time: ゲーム内時刻 0〜24000、無ければ正午あたりにする)
        private void drawSky(float fwdX, float fwdY, float fwdZ, int time) {
            final float dayT = ((time < 0 ? 6000 : time) % 24000) / 24000f;
            final float ang = dayT * (float) (Math.PI * 2);
            final float sunH = (float) Math.sin(ang);
            final float sunX = (float) Math.cos(ang), sunY = sunH, sunZ = 0.3f;
            final float sunLen = (float) Math.sqrt(sunX * sunX + sunY * sunY + sunZ * sunZ);
            final float t = smooth01(-0.12f, 0.28f, sunH);
            final float[] zenith = new float[3], horizon = new float[3];
            hex3(0x040612, zenith); float[] zenithHi = new float[3]; hex3(0x4a82f0, zenithHi);
            hex3(0x0a1020, horizon); float[] horizonHi = new float[3]; hex3(0xb4d6ff, horizonHi);
            for (int k = 0; k < 3; k++) { zenith[k] += (zenithHi[k] - zenith[k]) * t; horizon[k] += (horizonHi[k] - horizon[k]) * t; }
            fogR = horizon[0]; fogG = horizon[1]; fogB = horizon[2];
            final float aH = Math.abs(sunH);
            final float sunset = (1f - smooth01(0f, 0.38f, aH)) * smooth01(-0.25f, 0f, sunH);
            final float star = 1f - smooth01(-0.15f, 0.12f, sunH);

            // カメラの右・上(向きベクトルから作る。ほぼ真上/真下を見ているときは上向きを少し傾けて壊れないようにする)
            float ux = 0f, uy = 1f, uz = 0f;
            if (Math.abs(fwdY) > 0.999f) { uz = 0.001f; }
            float rx = fwdY * uz - fwdZ * uy, ry = fwdZ * ux - fwdX * uz, rz = fwdX * uy - fwdY * ux;
            float rl = (float) Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl; ry /= rl; rz /= rl;
            float upX = ry * fwdZ - rz * fwdY, upY = rz * fwdX - rx * fwdZ, upZ = rx * fwdY - ry * fwdX;

            GLES30.glUseProgram(skyProgram);
            GLES30.glUniform3f(uSkyRight, rx, ry, rz);
            GLES30.glUniform3f(uSkyUp, upX, upY, upZ);
            GLES30.glUniform3f(uSkyFwd, fwdX, fwdY, fwdZ);
            GLES30.glUniform1f(uSkyTanH, (float) Math.tan(Math.toRadians(35)));
            GLES30.glUniform1f(uSkyAspect, (float) width / height);
            GLES30.glUniform3f(uSkySunDir, sunX / sunLen, sunY / sunLen, sunZ / sunLen);
            GLES30.glUniform3f(uSkyZenith, zenith[0], zenith[1], zenith[2]);
            GLES30.glUniform3f(uSkyHorizon, horizon[0], horizon[1], horizon[2]);
            GLES30.glUniform3f(uSkySunsetCol, 1.0f, 0.46f, 0.18f);
            GLES30.glUniform1f(uSkySunset, sunset);
            GLES30.glUniform1f(uSkyStar, star);
            GLES30.glUniform1f(uSkyTime, (System.nanoTime() - skyStartAt) / 1e9f);
            GLES30.glUniform1f(uSkyDayAngle, ang);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3);
        }

        // 位置は 0.05秒ごとに少しずつ届くので、画面の位置はそこへなめらかに近づける(大きく離れたらテレポートとみなしてすぐ移る)
        private void moveCamera(Pose p, float dt, float k) {
            if (!camReady || Math.abs(p.x - camX) + Math.abs(p.y - camY) + Math.abs(p.z - camZ) > 6) {
                camX = p.x; camY = p.y; camZ = p.z; camYaw = yaw; camPitch = pitch; camReady = true;
            } else if (controlling()) {
                // 先読み: スティックを倒したら、bot の位置が届くのを待たずに、同じ速さで画面の中を動かす
                // (歩き 4.3・ダッシュ 5.6・しゃがみ 1.3 ブロック/秒)。届いた位置へは弱めに合わせ、1ブロック以上は離れない
                float fwd = (stickY < -0.35f ? 1 : 0) - (stickY > 0.35f ? 1 : 0);
                float side = (stickX > 0.35f ? 1 : 0) - (stickX < -0.35f ? 1 : 0);
                float len = (float) Math.sqrt(fwd * fwd + side * side);
                if (len > 0) {
                    float speed = sneak ? 1.3f : (sprint && fwd > 0 ? 5.6f : 4.3f);
                    double yr0 = Math.toRadians(yaw);
                    float fx = (float) -Math.sin(yr0), fz = (float) Math.cos(yr0);
                    float rx = -fz, rz = fx;  // 右(Minecraft と同じ向き)
                    // 壁に当たる向きには進まない(体の幅 0.3 を残す。前は壁の中まで視点が入ってめり込んでいた)
                    float mx = (fx * fwd + rx * side) / len * speed * dt, mz = (fz * fwd + rz * side) / len * speed * dt;
                    if (!bodyBlocked(camX + mx, camY, camZ)) camX += mx;
                    if (!bodyBlocked(camX, camY, camZ + mz)) camZ += mz;
                }
                float c = (float) (1 - Math.exp(-dt * 5));
                camX += (p.x - camX) * c; camZ += (p.z - camZ) * c;
                camY += (p.y - camY) * k;
                float ox = camX - p.x, oz = camZ - p.z, off = (float) Math.sqrt(ox * ox + oz * oz);
                if (off > 1f) { camX = p.x + ox / off; camZ = p.z + oz / off; }
            } else {
                camX += (p.x - camX) * k; camY += (p.y - camY) * k; camZ += (p.z - camZ) * k;
            }
            // 向き: 指で動かしているときはそのまま(遅れなし)、bot が自分で向いているときはなめらかに
            if (controlling()) { camYaw = yaw; camPitch = pitch; }
            else { camYaw = wrap(camYaw + wrap(yaw - camYaw) * k); camPitch += (pitch - camPitch) * k; }
        }

        private float[][] model(String kind, String name) {
            String key = kind + "/" + name;
            float[][] m = modelCache.get(key);
            if (m == null) { m = Models.modelFor(kind, name); modelCache.put(key, m); }
            return m;
        }

        private void drawEntities(Pose p, int mode, float dt, int stride) {
            List<Ent> list = new ArrayList<>(p.entities);
            if (mode != 0) {
                Ent me = new Ent();
                me.id = "\u0000me"; me.kind = "player"; me.name = bot; me.tag = "";
                me.x = camX; me.y = camY; me.z = camZ; me.h = 1.8f; me.yaw = camYaw;
                list.add(me);
            }
            float k = (float) (1 - Math.exp(-dt * 14));
            java.util.HashSet<String> seen = new java.util.HashSet<>();
            int need = 0;
            for (Ent e : list) need += Models.floatsFor(model(e.kind, e.name));
            if (modelData.length < need) {
                modelData = new float[need * 2];
                modelBuffer = ByteBuffer.allocateDirect(modelData.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
            }
            List<Label> newLabels = new ArrayList<>();
            float[] clip = new float[4], point = new float[4];
            int n = 0;
            for (Ent e : list) {
                seen.add(e.id);
                // 0.05秒ごとの位置の間を、なめらかにつなぐ(離れすぎたらすぐ移る)
                float[] s = shown.get(e.id);
                if (s == null || Math.abs(s[0] - e.x) + Math.abs(s[1] - e.y) + Math.abs(s[2] - e.z) > 4) {
                    s = new float[] {e.x, e.y, e.z, e.yaw};
                    shown.put(e.id, s);
                } else {
                    s[0] += (e.x - s[0]) * k; s[1] += (e.y - s[1]) * k; s[2] += (e.z - s[2]) * k;
                    s[3] = wrap(s[3] + wrap(e.yaw - s[3]) * k);
                }
                float bx = s[0] - origin[0], by = s[1] - origin[1], bz = s[2] - origin[2];
                // 本物の形がある相手は drawRealModels で描く(ここでは名前だけ)
                EntityModels em = entityModels;
                EntityModels.Model real = em != null && !"item".equals(e.kind) ? em.get(identifierOf(e)) : null;
                if (real == null) n = Models.build(modelData, n, model(e.kind, e.name), bx, by, bz, s[3], e.h);
                else realQueue.add(new Object[] {real, bx, by, bz, s[3]});
                // 頭の上の名前: プレイヤー・名札のある相手はいつも、mob は 12 ブロック以内なら種類を出す
                String text = e.tag != null && !e.tag.isEmpty() ? e.tag : null;
                float distance = (float) Math.sqrt((s[0] - camX) * (s[0] - camX) + (s[2] - camZ) * (s[2] - camZ));
                if (text == null && !"item".equals(e.kind) && distance < 12) text = e.name;
                if (text != null && !"\u0000me".equals(e.id) && distance < 48) {
                    point[0] = bx; point[1] = by + e.h + 0.35f; point[2] = bz; point[3] = 1;
                    Matrix.multiplyMV(clip, 0, mvp, 0, point, 0);
                    if (clip[3] > 0.1f) {
                        Label l = new Label();
                        l.sx = (clip[0] / clip[3] * 0.5f + 0.5f) * width;
                        l.sy = (1 - (clip[1] / clip[3] * 0.5f + 0.5f)) * height;
                        l.text = text;
                        l.color = "player".equals(e.kind) ? 0xffffffff : "hostile".equals(e.kind) ? 0xffff9a9a : 0xffd8f0ff;
                        newLabels.add(l);
                    }
                }
            }
            shown.keySet().retainAll(seen);
            labels = newLabels;
            drawRealModels(list, stride);
            if (n == 0) return;
            FloatBuffer fb = modelBuffer;
            fb.clear();
            fb.put(modelData, 0, n);
            GLES30.glUniform1i(uUseTex, 0);
            fb.position(0);
            GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, stride, fb);
            fb.position(3);
            GLES30.glVertexAttribPointer(1, 2, GLES30.GL_FLOAT, false, stride, fb);
            fb.position(5);
            GLES30.glVertexAttribPointer(2, 4, GLES30.GL_FLOAT, false, stride, fb);
            bindVertexFormat(stride);
            GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, n / Mesher.FLOATS);
        }

        private int link(String vs, String fs) {
            int p = GLES30.glCreateProgram();
            GLES30.glAttachShader(p, shader(GLES30.GL_VERTEX_SHADER, vs));
            GLES30.glAttachShader(p, shader(GLES30.GL_FRAGMENT_SHADER, fs));
            GLES30.glLinkProgram(p);
            return p;
        }

        private int shader(int type, String src) {
            int s = GLES30.glCreateShader(type);
            GLES30.glShaderSource(s, src);
            GLES30.glCompileShader(s);
            return s;
        }
    }

    // 頭の上の名前を描く(描く側が計算した画面の位置に)
    private class Labels extends View {
        private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint back = new Paint(Paint.ANTI_ALIAS_FLAG);

        Labels(Context c) {
            super(c);
            text.setTextSize(dp(12));
            text.setTextAlign(Paint.Align.CENTER);
            back.setColor(0x88000000);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            for (Label l : renderer.labels) {
                float w = text.measureText(l.text) / 2 + dp(4);
                canvas.drawRect(l.sx - w, l.sy - dp(14), l.sx + w, l.sy + dp(3), back);
                text.setColor(l.color);
                canvas.drawText(l.text, l.sx, l.sy, text);
            }
            postInvalidateOnAnimation();
        }
    }
}
