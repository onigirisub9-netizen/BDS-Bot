package jp.bdsbot.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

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
import java.util.Locale;

// 🎵 演奏: 音楽ファイル(mp3・mp4・ogg・m4a・wav・flac など)や MIDI を読み込んで、bot に音ブロックで弾かせる
//   1. ファイルを選ぶ → この画面で PCM(1チャンネル・16000Hz・16bit)にする(Android の MediaCodec)
//   2. 管理画面のサーバーへ送る(/api/music/convert)→ サーバーが音を取り出して曲にする(src/music/transcribe.js)
//   3. 曲を選んで「演奏」→ bot が手の届く音ブロックの高さを調べて・合わせて・叩く(src/app/features/music.js)
public class MusicActivity extends Activity {
    static final String EXTRA_BOT = "bot";
    private static final String BASE = "http://127.0.0.1:" + BotService.WEB_PORT;
    private static final int PICK = 41;
    private static final int RATE = 16000;
    private static final int MAX_SECONDS = 20 * 60;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private String bot = "";
    private String botPath;
    private volatile boolean visible;

    // 読み込んだファイル(設定を変えて作り直すときに使う)
    private short[] pcm;
    private int pcmLength;
    private byte[] midi;
    private String fileName = "";

    private String selectedId;
    private int selectedLength;
    private JSONArray selectedPreview;
    private int playingAt = -1;

    private TextView fileText, convertText, statusText, phaseText, blocksText;
    private EditText nameEdit;
    private SeekBar sensitivityBar, polyBar, speedBar, transposeBar;
    private TextView sensitivityLabel, polyLabel, speedLabel, transposeLabel;
    private CheckBox loopBox, tuneBox;
    private ProgressBar convertProgress, playProgress;
    private Button convertButton, playButton, stopButton, prepareButton;
    private LinearLayout songList;
    private Roll roll;
    private boolean busy;

    private static final int BG = 0xFF15171C, CARD = 0xFF1F232B, TEXT = 0xFFE8EAED, SUB = 0xFF9AA0A6, ACCENT = 0xFF4C8DF6, OK = 0xFF34A853, WARN = 0xFFF9AB00, BAD = 0xFFEA4335;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        bot = getIntent().getStringExtra(EXTRA_BOT);
        if (bot == null) bot = "";
        try {
            botPath = BASE + "/api/bots/" + URLEncoder.encode(bot, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            botPath = BASE + "/api/bots/" + bot;
        }
        getWindow().setStatusBarColor(BG);

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(16), dp(16), dp(16), dp(32));
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.addView(page);
        setContentView(scroll);

        TextView title = text("🎵 演奏 — " + bot, 22, TEXT);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        page.addView(title);
        TextView hint = text("音楽ファイルから音を取り出して、bot が近くの音ブロックを叩いて弾きます。bot はサバイバルで、音ブロック(5ブロック以内)のそばにいてください。", 13, SUB);
        hint.setPadding(0, dp(4), 0, dp(8));
        page.addView(hint);

        // ---------- 1. 曲を読み込む ----------
        LinearLayout load = card(page, "1. 曲を読み込む");
        Button pick = button("📂 音楽ファイルを選ぶ", ACCENT);
        pick.setOnClickListener(v -> pickFile());
        load.addView(pick, matchWrap());
        fileText = text("mp3・mp4・m4a・ogg・wav・flac・MIDI(.mid)など", 13, SUB);
        load.addView(fileText);
        nameEdit = new EditText(this);
        nameEdit.setHint("曲の名前");
        nameEdit.setTextColor(TEXT);
        nameEdit.setHintTextColor(SUB);
        nameEdit.setSingleLine(true);
        nameEdit.setInputType(InputType.TYPE_CLASS_TEXT);
        load.addView(nameEdit, matchWrap());

        sensitivityLabel = text("", 14, TEXT);
        load.addView(sensitivityLabel);
        sensitivityBar = seek(100, 50, v -> sensitivityLabel.setText("感度: " + v + "(大きいほど小さな音も拾う。音が多すぎたら下げる)"));
        load.addView(sensitivityBar, matchWrap());
        polyLabel = text("", 14, TEXT);
        load.addView(polyLabel);
        polyBar = seek(5, 2, v -> polyLabel.setText("一度に鳴らす音: " + (v + 1) + "個まで(和音)"));
        load.addView(polyBar, matchWrap());

        convertButton = button("🎼 音を取り出して曲にする", OK);
        convertButton.setEnabled(false);
        convertButton.setOnClickListener(v -> convert());
        load.addView(convertButton, matchWrap());
        convertProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        convertProgress.setMax(100);
        convertProgress.setVisibility(View.GONE);
        load.addView(convertProgress, matchWrap());
        convertText = text("", 13, SUB);
        load.addView(convertText);

        // ---------- 2. 曲 ----------
        LinearLayout list = card(page, "2. 曲(タップで選ぶ・長押しで消す)");
        songList = new LinearLayout(this);
        songList.setOrientation(LinearLayout.VERTICAL);
        list.addView(songList, matchWrap());
        roll = new Roll();
        list.addView(roll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(140)));

        // ---------- 3. 演奏 ----------
        LinearLayout play = card(page, "3. 演奏");
        statusText = text("bot に聞いています…", 14, TEXT);
        play.addView(statusText);
        blocksText = text("", 13, SUB);
        play.addView(blocksText);
        speedLabel = text("", 14, TEXT);
        play.addView(speedLabel);
        // seek() は作った直後にもラベルを書くため listener を呼ぶ。そのときまだ speedBar は null なので、v から計算する
        speedBar = seek(15, 5, v -> speedLabel.setText(String.format(Locale.US, "速さ: %.1f 倍", speedOf(v))));
        play.addView(speedBar, matchWrap());
        transposeLabel = text("", 14, TEXT);
        play.addView(transposeLabel);
        transposeBar = seek(24, 12, v -> transposeLabel.setText("高さをずらす: " + (v - 12 > 0 ? "+" : "") + (v - 12) + " 半音"));
        play.addView(transposeBar, matchWrap());
        loopBox = check("くり返す");
        play.addView(loopBox);
        tuneBox = check("足りない高さは、音ブロックを右クリックして合わせる(まわりの音ブロックの高さが変わります)");
        tuneBox.setChecked(true);
        play.addView(tuneBox);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        playButton = button("▶ 演奏", OK);
        stopButton = button("■ 止める", BAD);
        prepareButton = button("🔧 準備だけ", ACCENT);
        playButton.setOnClickListener(v -> sendPlay("musicplay"));
        prepareButton.setOnClickListener(v -> sendPlay("musicprepare"));
        stopButton.setOnClickListener(v -> new Thread(() -> request("POST", botPath + "/musicstop", "{}", 4000)).start());
        LinearLayout.LayoutParams third = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        third.setMargins(dp(2), dp(8), dp(2), 0);
        buttons.addView(playButton, third);
        buttons.addView(stopButton, third);
        buttons.addView(prepareButton, third);
        play.addView(buttons, matchWrap());
        phaseText = text("", 14, TEXT);
        phaseText.setPadding(0, dp(8), 0, 0);
        play.addView(phaseText);
        playProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        playProgress.setMax(1000);
        play.addView(playProgress, matchWrap());

        refreshSongs(null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        new Thread(this::pollLoop).start();
    }

    @Override
    protected void onPause() {
        visible = false;
        super.onPause();
    }

    private double speed() {
        return speedOf(speedBar.getProgress());
    }

    private static double speedOf(int progress) {
        return 0.5 + progress * 0.1;
    }

    // ---------- ファイルを選ぶ・読む ----------

    private void pickFile() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "audio/*", "video/*", "application/ogg", "audio/midi", "audio/x-midi", "application/x-midi" });
        try {
            startActivityForResult(intent, PICK);
        } catch (Exception e) {
            toast("ファイルを選ぶ画面を開けません");
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK || result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        fileName = displayName(uri);
        String base = fileName.replaceAll("\\.[A-Za-z0-9]{1,5}$", "");
        nameEdit.setText(base);
        pcm = null;
        midi = null;
        convertButton.setEnabled(false);
        fileText.setText("📄 " + fileName);
        setBusy(true, "読み込み中…", 0);
        new Thread(() -> {
            try {
                String type = getContentResolver().getType(uri);
                if ((type != null && type.contains("midi")) || fileName.toLowerCase(Locale.ROOT).matches(".*\\.(mid|midi|kar)$")) {
                    midi = readAll(uri);
                    ui.post(() -> { setBusy(false, "MIDI を読みました(" + (midi.length / 1024) + "KB)", 100); convertButton.setEnabled(true); convert(); });
                } else {
                    decode(uri);
                    final double sec = pcmLength / (double) RATE;
                    ui.post(() -> { setBusy(false, String.format(Locale.US, "読み込みました(%d:%02d)", (int) sec / 60, (int) sec % 60), 100); convertButton.setEnabled(true); convert(); });
                }
            } catch (Throwable e) {
                ui.post(() -> setBusy(false, "❌ 読めませんでした: " + e.getMessage(), 0));
            }
        }).start();
    }

    private String displayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {}
        String last = uri.getLastPathSegment();
        return last == null ? "曲" : last;
    }

    private byte[] readAll(Uri uri) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[65536];
            int n;
            while ((n = in.read(b)) > 0) {
                out.write(b, 0, n);
                if (out.size() > 16 * 1024 * 1024) throw new Exception("大きすぎます");
            }
            return out.toByteArray();
        }
    }

    // 音を PCM にする(1チャンネルにまとめ、16000Hz にする)
    private void decode(Uri uri) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        ex.setDataSource(this, uri, null);
        MediaFormat format = null;
        String mime = null;
        for (int i = 0; i < ex.getTrackCount(); i++) {
            MediaFormat f = ex.getTrackFormat(i);
            String m = f.getString(MediaFormat.KEY_MIME);
            if (m != null && m.startsWith("audio/")) {
                ex.selectTrack(i);
                format = f;
                mime = m;
                break;
            }
        }
        if (format == null) { ex.release(); throw new Exception("音が入っていません"); }
        long durationUs = format.containsKey(MediaFormat.KEY_DURATION) ? format.getLong(MediaFormat.KEY_DURATION) : 0;
        MediaCodec codec = MediaCodec.createDecoderByType(mime);
        codec.configure(format, null, null, 0);
        codec.start();
        int rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        int channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
        int encoding = AudioFormat.ENCODING_PCM_16BIT;
        pcm = new short[RATE * 60];
        pcmLength = 0;
        double acc = 0, sum = 0;
        int count = 0;
        boolean inputDone = false;
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long lastUi = 0;
        try {
            while (true) {
                if (!inputDone) {
                    int in = codec.dequeueInputBuffer(10000);
                    if (in >= 0) {
                        ByteBuffer buf = codec.getInputBuffer(in);
                        int n = ex.readSampleData(buf, 0);
                        long t = ex.getSampleTime();
                        // (終わり・長すぎる曲は 20分で切る)
                        if (n < 0 || t > MAX_SECONDS * 1000000L) {
                            codec.queueInputBuffer(in, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inputDone = true;
                        } else {
                            codec.queueInputBuffer(in, 0, n, t, 0);
                            ex.advance();
                            if (durationUs > 0 && System.currentTimeMillis() - lastUi > 200) {
                                lastUi = System.currentTimeMillis();
                                final int pct = (int) Math.min(99, t * 100 / durationUs);
                                ui.post(() -> setBusy(true, "読み込み中… " + pct + "%", pct));
                            }
                        }
                    }
                }
                int out = codec.dequeueOutputBuffer(info, 10000);
                if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    if (of.containsKey(MediaFormat.KEY_PCM_ENCODING)) encoding = of.getInteger(MediaFormat.KEY_PCM_ENCODING);
                } else if (out >= 0) {
                    ByteBuffer buf = codec.getOutputBuffer(out);
                    if (buf != null && info.size > 0) {
                        buf.position(info.offset);
                        buf.limit(info.offset + info.size);
                        ByteBuffer b = buf.slice().order(ByteOrder.LITTLE_ENDIAN);
                        boolean isFloat = encoding == AudioFormat.ENCODING_PCM_FLOAT;
                        int frameBytes = (isFloat ? 4 : 2) * channels;
                        int frames = info.size / frameBytes;
                        double step = RATE / (double) rate; // (1つの音の粒あたり、出す粒の数)
                        for (int i = 0; i < frames; i++) {
                            double mono = 0;
                            for (int c = 0; c < channels; c++) mono += isFloat ? b.getFloat() * 32767.0 : b.getShort();
                            mono /= channels;
                            sum += mono;
                            count++;
                            acc += step;
                            while (acc >= 1) {
                                push((short) Math.max(-32768, Math.min(32767, Math.round(sum / count))));
                                acc -= 1;
                                if (acc < 1) { sum = 0; count = 0; }
                            }
                        }
                    }
                    codec.releaseOutputBuffer(out, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                }
            }
        } finally {
            try { codec.stop(); } catch (Exception ignored) {}
            codec.release();
            ex.release();
        }
        if (pcmLength < RATE) throw new Exception("短すぎます(1秒もない)");
    }

    private void push(short v) {
        if (pcmLength >= MAX_SECONDS * RATE) return;
        if (pcmLength == pcm.length) {
            short[] bigger = new short[pcm.length * 2];
            System.arraycopy(pcm, 0, bigger, 0, pcmLength);
            pcm = bigger;
        }
        pcm[pcmLength++] = v;
    }

    // ---------- 曲にする(サーバーへ送る) ----------

    private void convert() {
        if (busy || (pcm == null && midi == null)) return;
        String name = nameEdit.getText().toString().trim();
        if (name.isEmpty()) name = fileName.isEmpty() ? "曲" : fileName;
        final String songName = name;
        final double sensitivity = sensitivityBar.getProgress() / 100.0;
        final int poly = polyBar.getProgress() + 1;
        setBusy(true, "音を取り出し中…(長い曲は少しかかります)", -1);
        new Thread(() -> {
            byte[] body;
            if (midi != null) {
                body = midi;
            } else {
                ByteBuffer b = ByteBuffer.allocate(pcmLength * 2).order(ByteOrder.LITTLE_ENDIAN);
                b.asShortBuffer().put(pcm, 0, pcmLength);
                body = b.array();
            }
            String url;
            try {
                url = BASE + "/api/music/convert?name=" + URLEncoder.encode(songName, "UTF-8") + "&sr=" + RATE
                        + "&sensitivity=" + sensitivity + "&maxPoly=" + poly;
            } catch (Exception e) {
                return;
            }
            String[] res = post(url, body);
            ui.post(() -> {
                try {
                    JSONObject r = new JSONObject(res[1]);
                    if (!"200".equals(res[0])) {
                        setBusy(false, "❌ " + r.optString("error", "曲にできませんでした"), 0);
                        return;
                    }
                    JSONObject song = r.getJSONObject("song");
                    setBusy(false, String.format(Locale.US, "✅ 「%s」を作りました(%d音・%s)", song.optString("name"), song.optInt("count"), time(song.optInt("length"))), 100);
                    refreshSongs(song.optString("id"));
                } catch (Exception e) {
                    setBusy(false, "❌ サーバーの返事が読めません(" + res[0] + ")", 0);
                }
            });
        }).start();
    }

    private void setBusy(boolean on, String message, int percent) {
        busy = on;
        convertText.setText(message);
        convertProgress.setVisibility(on || percent > 0 ? View.VISIBLE : View.GONE);
        convertProgress.setIndeterminate(percent < 0);
        if (percent >= 0) convertProgress.setProgress(percent);
        convertButton.setEnabled(!on && (pcm != null || midi != null));
    }

    // ---------- 曲の一覧 ----------

    private void refreshSongs(String select) {
        new Thread(() -> {
            String s = request("GET", BASE + "/api/music/songs", null, 4000);
            ui.post(() -> {
                songList.removeAllViews();
                JSONArray songs;
                try {
                    songs = new JSONObject(s).getJSONArray("songs");
                } catch (Exception e) {
                    songList.addView(text("管理画面のサーバーにつながりません", 13, BAD));
                    return;
                }
                if (songs.length() == 0) songList.addView(text("まだ曲がありません。上で音楽ファイルを選んでください。", 13, SUB));
                String want = select != null ? select : selectedId;
                if (want == null && songs.length() > 0) want = songs.optJSONObject(0).optString("id");
                for (int i = 0; i < songs.length(); i++) {
                    JSONObject song = songs.optJSONObject(i);
                    final String id = song.optString("id");
                    final String name = song.optString("name");
                    TextView row = text((id.equals(want) ? "▶ " : "　") + name + "\n" + ("midi".equals(song.optString("source")) ? "MIDI" : "音楽") + "・" + song.optInt("count") + "音・" + time(song.optInt("length")), 15, id.equals(want) ? TEXT : SUB);
                    row.setPadding(dp(8), dp(8), dp(8), dp(8));
                    if (id.equals(want)) {
                        GradientDrawable bg = new GradientDrawable();
                        bg.setColor(0xFF2B3240);
                        bg.setCornerRadius(dp(8));
                        row.setBackground(bg);
                    }
                    row.setOnClickListener(v -> refreshSongs(id));
                    row.setOnLongClickListener(v -> {
                        new AlertDialog.Builder(this).setMessage("「" + name + "」を消しますか?")
                                .setPositiveButton("消す", (d, w) -> new Thread(() -> {
                                    request("DELETE", BASE + "/api/music/songs/" + id, null, 4000);
                                    if (id.equals(selectedId)) selectedId = null;
                                    ui.post(() -> refreshSongs(null));
                                }).start())
                                .setNegativeButton("やめる", null).show();
                        return true;
                    });
                    songList.addView(row, matchWrap());
                }
                if (want != null) select(want);
            });
        }).start();
    }

    private void select(String id) {
        selectedId = id;
        new Thread(() -> {
            String s = request("GET", BASE + "/api/music/songs/" + id, null, 4000);
            try {
                JSONObject song = new JSONObject(s);
                selectedLength = song.optInt("length");
                selectedPreview = song.optJSONArray("preview");
            } catch (Exception e) {
                selectedPreview = null;
            }
            ui.post(() -> roll.invalidate());
        }).start();
    }

    // ---------- 演奏 ----------

    private void sendPlay(String what) {
        if (selectedId == null) { toast("曲を選んでください"); return; }
        final String body = "{\"song\":\"" + selectedId + "\",\"speed\":" + String.format(Locale.US, "%.2f", speed())
                + ",\"loop\":" + loopBox.isChecked() + ",\"tune\":" + tuneBox.isChecked() + ",\"transpose\":" + (transposeBar.getProgress() - 12) + "}";
        new Thread(() -> {
            String s = request("POST", botPath + "/" + what, body, 6000);
            ui.post(() -> {
                try {
                    JSONObject r = new JSONObject(s);
                    if (!r.optBoolean("ok")) toast(message(r.optString("code", r.optString("error"))));
                } catch (Exception e) {
                    toast("bot につながりません(動いていますか?)");
                }
            });
        }).start();
    }

    private static String message(String code) {
        switch (code) {
            case "notSpawned": return "bot がまだサーバーに入っていません";
            case "noRemote": return "bot が動いていません(管理画面で起動してください)";
            case "creative": return "クリエイティブでは叩くと音ブロックが壊れるので弾けません(サバイバルにしてください)";
            case "adventure": return "アドベンチャーでは叩いても鳴らないので弾けません(サバイバルにしてください)";
            case "noBlocks": return "bot の手の届く所(5ブロック以内)に音ブロックがありません。そばに連れてきてください";
            case "noSong": return "その曲がありません";
            case "learnTimeout": return "音ブロックの高さを調べられませんでした";
            case "noPitched": return "高さのある音ブロックがありません(下が石・砂・ガラス・頭のものは打楽器です)";
            case "tuneFailed": return "音ブロックの高さを合わせられませんでした";
            case "left": return "サーバーから抜けた・死んだので、やめました";
            case "prepared": return "準備ができました";
            case "done": return "弾き終わりました";
            case "stopped": return "止めました";
            default: return code == null || code.isEmpty() ? "できませんでした" : code;
        }
    }

    // 0.5秒ごとに bot の様子を聞く
    private void pollLoop() {
        while (visible) {
            String s = request("GET", botPath + "/music", null, 3000);
            ui.post(() -> showStatus(s));
            try { Thread.sleep(500); } catch (InterruptedException ignored) {}
        }
    }

    private void showStatus(String s) {
        if (s == null) {
            statusText.setText("bot につながりません(動いていますか?)");
            statusText.setTextColor(BAD);
            return;
        }
        try {
            JSONObject st = new JSONObject(s);
            if (!st.optBoolean("spawned")) {
                statusText.setText("bot はまだサーバーに入っていません");
                statusText.setTextColor(WARN);
                blocksText.setText("");
                return;
            }
            String mode = st.optString("mode", "");
            JSONArray blocks = st.optJSONArray("blocks");
            int n = blocks == null ? 0 : blocks.length();
            if ("creative".equals(mode) || "adventure".equals(mode)) {
                statusText.setText("⚠️ " + message(mode));
                statusText.setTextColor(WARN);
            } else if (n == 0) {
                statusText.setText("⚠️ 手の届く所に音ブロックがありません");
                statusText.setTextColor(WARN);
            } else {
                statusText.setText("✅ 手の届く音ブロック: " + n + "個");
                statusText.setTextColor(OK);
            }
            // 楽器ごとの数
            java.util.TreeMap<String, Integer> kinds = new java.util.TreeMap<>();
            int unknown = 0;
            for (int i = 0; i < n; i++) {
                JSONObject b = blocks.optJSONObject(i);
                if (b.isNull("instrument")) { unknown++; continue; }
                String k = instrument(b.optString("instrument"));
                kinds.put(k, (kinds.containsKey(k) ? kinds.get(k) : 0) + 1);
            }
            StringBuilder sb = new StringBuilder();
            for (java.util.Map.Entry<String, Integer> e : kinds.entrySet()) sb.append(sb.length() > 0 ? "・" : "").append(e.getKey()).append(' ').append(e.getValue());
            if (unknown > 0) sb.append(sb.length() > 0 ? "・" : "").append("まだ調べていない ").append(unknown);
            blocksText.setText(sb.toString());

            JSONObject job = st.optJSONObject("job");
            if (job != null) {
                String phase = job.optString("phase");
                String name = job.optJSONObject("song") != null ? job.optJSONObject("song").optString("name") : "";
                int length = job.optJSONObject("song") != null ? job.optJSONObject("song").optInt("length") : 0;
                if ("learn".equals(phase)) phaseText.setText("🔍 「" + name + "」: 音ブロックの高さを調べています…");
                else if ("tune".equals(phase)) phaseText.setText("🔧 「" + name + "」: 高さを合わせています(あと " + job.optInt("tuneLeft") + " 回)");
                else {
                    int at = job.optInt("at");
                    String missing = job.optJSONArray("missing") != null && job.optJSONArray("missing").length() > 0 ? "\n足りない高さ(近い音で代わりに鳴らす): " + join(job.optJSONArray("missing")) : "";
                    phaseText.setText("🎵 「" + name + "」を演奏中 " + time((int) (at / job.optDouble("speed", 1))) + " / " + time((int) (length / job.optDouble("speed", 1))) + missing);
                    playProgress.setProgress(length > 0 ? at * 1000 / length : 0);
                    if (job.optJSONObject("song") != null && job.optJSONObject("song").optString("id").equals(selectedId)) { playingAt = at; roll.invalidate(); }
                }
                phaseText.setTextColor(TEXT);
                playButton.setEnabled(true);
                stopButton.setEnabled(true);
                return;
            }
            if (playingAt >= 0) { playingAt = -1; roll.invalidate(); }
            playProgress.setProgress(0);
            JSONObject last = st.optJSONObject("last");
            if (last != null && System.currentTimeMillis() - last.optLong("at") < 120000) {
                String code = last.optString("code");
                String text = message(code);
                if ("prepared".equals(code) && last.optJSONArray("missing") != null && last.optJSONArray("missing").length() > 0) text += "(足りない高さ: " + join(last.optJSONArray("missing")) + ")";
                phaseText.setText(("done".equals(code) || "prepared".equals(code) || "stopped".equals(code) ? "" : "⚠️ ") + text);
                phaseText.setTextColor("done".equals(code) || "prepared".equals(code) || "stopped".equals(code) ? SUB : WARN);
            } else {
                phaseText.setText("");
            }
        } catch (Exception e) {
            statusText.setText("bot の返事が読めません");
        }
    }

    private static String instrument(String name) {
        switch (name) {
            case "harp": return "ピアノ";
            case "bass": return "ベース";
            case "flute": return "フルート";
            case "bell": return "ベル";
            case "guitar": return "ギター";
            case "chime": return "チャイム";
            case "xylophone": return "木琴";
            case "iron_xylophone": return "鉄琴";
            case "cow_bell": return "カウベル";
            case "didgeridoo": return "ディジュリドゥ";
            case "bit": return "ビット";
            case "banjo": return "バンジョー";
            case "pling": return "プリング";
            case "basedrum": case "snare": case "hat": return "打楽器";
            default: return name;
        }
    }

    private static String join(JSONArray a) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < a.length() && i < 12; i++) sb.append(i > 0 ? " " : "").append(a.optString(i));
        if (a.length() > 12) sb.append(" …");
        return sb.toString();
    }

    private static String time(int ticks) {
        int sec = Math.max(0, ticks / 20);
        return String.format(Locale.US, "%d:%02d", sec / 60, sec % 60);
    }

    // ---------- 曲の音の並び(横 = 時間・縦 = 高さ) ----------

    private class Roll extends View {
        private final Paint note = new Paint();
        private final Paint line = new Paint();
        private final Paint grid = new Paint();

        Roll() {
            super(MusicActivity.this);
            note.setColor(ACCENT);
            line.setColor(WARN);
            line.setStrokeWidth(dp(2));
            grid.setColor(0xFF2A2F38);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            canvas.drawColor(0xFF111317);
            JSONArray p = selectedPreview;
            if (p == null || p.length() == 0 || selectedLength <= 0) return;
            int lo = 127, hi = 0;
            for (int i = 0; i < p.length(); i++) {
                int pitch = p.optJSONArray(i).optInt(1);
                lo = Math.min(lo, pitch);
                hi = Math.max(hi, pitch);
            }
            lo -= 1;
            hi += 1;
            // オクターブの線(ド)
            for (int m = (lo / 12 + 1) * 12; m < hi; m += 12) {
                float y = h - (m - lo) * h / (float) (hi - lo);
                canvas.drawLine(0, y, w, y, grid);
            }
            float nh = Math.max(2f, h / (float) (hi - lo) - 1f);
            float nw = Math.max(2f, w / (float) selectedLength);
            for (int i = 0; i < p.length(); i++) {
                JSONArray n = p.optJSONArray(i);
                float x = n.optInt(0) * w / (float) selectedLength;
                float y = h - (n.optInt(1) - lo) * h / (float) (hi - lo);
                canvas.drawRect(x, y - nh, x + nw, y, note);
            }
            if (playingAt >= 0) {
                float x = playingAt * w / (float) selectedLength;
                canvas.drawLine(x, 0, x, h, line);
            }
        }
    }

    // ---------- 部品 ----------

    private LinearLayout card(LinearLayout page, String title) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(14), dp(12), dp(14), dp(14));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(CARD);
        bg.setCornerRadius(dp(12));
        box.setBackground(bg);
        TextView t = text(title, 17, TEXT);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(6));
        box.addView(t);
        LinearLayout.LayoutParams lp = matchWrap();
        lp.setMargins(0, dp(12), 0, 0);
        page.addView(box, lp);
        return box;
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        return t;
    }

    private Button button(String label, int color) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(10));
        b.setBackground(bg);
        return b;
    }

    private CheckBox check(String label) {
        CheckBox c = new CheckBox(this);
        c.setText(label);
        c.setTextColor(TEXT);
        return c;
    }

    private interface IntListener { void on(int value); }

    private SeekBar seek(int max, int value, IntListener listener) {
        SeekBar s = new SeekBar(this);
        s.setMax(max);
        s.setProgress(value);
        s.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onProgressChanged(SeekBar b, int v, boolean user) { listener.on(v); }
            public void onStartTrackingTouch(SeekBar b) {}
            public void onStopTrackingTouch(SeekBar b) {}
        });
        listener.on(value);
        return s;
    }

    private LinearLayout.LayoutParams matchWrap() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(4), 0, 0);
        return lp;
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    // ---------- 通信 ----------

    private static String request(String method, String url, String body, int timeout) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(1500);
            c.setReadTimeout(timeout);
            c.setRequestProperty("X-Bot-UI", "1");
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) {
                    out.write(body.getBytes("UTF-8"));
                }
            }
            InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
            if (c.getResponseCode() != 200 && !"POST".equals(method)) return null;
            return readStream(in);
        } catch (Exception e) {
            return null;
        }
    }

    // 大きな中身を送る。{ 状態の番号, 返事 }
    private static String[] post(String url, byte[] body) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(2000);
            c.setReadTimeout(180000);
            c.setRequestProperty("X-Bot-UI", "1");
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = c.getOutputStream()) {
                out.write(body);
            }
            int code = c.getResponseCode();
            InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            return new String[] { String.valueOf(code), readStream(in) };
        } catch (Exception e) {
            return new String[] { "0", "{\"error\":\"管理画面のサーバーに送れません: " + String.valueOf(e.getMessage()).replace("\"", "'") + "\"}" };
        }
    }

    private static String readStream(InputStream in) throws Exception {
        if (in == null) return null;
        try (InputStream i = in) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[16384];
            int n;
            while ((n = i.read(b)) > 0) buf.write(b, 0, n);
            return buf.toString("UTF-8");
        }
    }
}
