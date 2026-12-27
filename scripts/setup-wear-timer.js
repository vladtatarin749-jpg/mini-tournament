const fs = require("fs");
const path = require("path");

const androidDir = "android";
if (!fs.existsSync(androidDir)) {
  throw new Error("Папка android не найдена. Сначала выполните npx cap add android.");
}

function detectPackageName() {
  const candidates = [
    path.join(androidDir, "app", "build.gradle"),
    path.join(androidDir, "app", "build.gradle.kts")
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const src = fs.readFileSync(file, "utf8");
      const m = src.match(/namespace\s+["']([^"']+)["']/) || src.match(/applicationId\s+["']([^"']+)["']/);
      if (m && m[1]) return m[1];
    }
  }
  return "com.minitournament.app";
}

function findWhistleFile(fileNames) {
  const roots = [
    "www",
    "public",
    path.join("www", "assets"),
    path.join("www", "sounds"),
    path.join("www", "audio"),
    "assets",
    path.join(androidDir, "app", "src", "main", "assets", "public"),
    path.join(androidDir, "app", "src", "main", "res", "raw")
  ];

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const name of fileNames) {
      const candidate = path.join(root, name);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }
  return null;
}

const basePkg = detectPackageName();
const wearPkg = `${basePkg}.wear`;
const wearDir = path.join(androidDir, "wear");
const wearSrcDir = path.join(wearDir, "src", "main", "java", ...wearPkg.split("."));
const wearValuesDir = path.join(wearDir, "src", "main", "res", "values");
const wearRawDir = path.join(wearDir, "src", "main", "res", "raw");

fs.mkdirSync(wearSrcDir, { recursive: true });
fs.mkdirSync(wearValuesDir, { recursive: true });
fs.mkdirSync(wearRawDir, { recursive: true });

// Копируем свистки старт/финиш из проекта в res/raw модуля wear
const startWhistleSrc = findWhistleFile(["whistle-start.mp3", "whistle_start.mp3"]);
const endWhistleSrc = findWhistleFile(["whistle-end.mp3", "whistle_end.mp3"]);

let hasStartWhistle = false;
let hasEndWhistle = false;

if (startWhistleSrc) {
  fs.copyFileSync(startWhistleSrc, path.join(wearRawDir, "whistle_start.mp3"));
  hasStartWhistle = true;
  console.log("[WearTimer] Copied start whistle from:", startWhistleSrc);
} else {
  console.log("[WearTimer] Start whistle MP3 not found in project");
}

if (endWhistleSrc) {
  fs.copyFileSync(endWhistleSrc, path.join(wearRawDir, "whistle_end.mp3"));
  hasEndWhistle = true;
  console.log("[WearTimer] Copied end whistle from:", endWhistleSrc);
} else {
  console.log("[WearTimer] End whistle MP3 not found in project");
}

// 1. Подключаем :wear в settings.gradle
const settingsCandidates = [
  path.join(androidDir, "settings.gradle"),
  path.join(androidDir, "settings.gradle.kts")
];
for (const sPath of settingsCandidates) {
  if (fs.existsSync(sPath)) {
    let sContent = fs.readFileSync(sPath, "utf8");
    if (!sContent.includes(":wear")) {
      sContent = `${sContent.trim()}\ninclude ':wear'\n`;
      fs.writeFileSync(sPath, sContent, "utf8");
      console.log("[WearTimer] Added :wear to", sPath);
    }
    break;
  }
}

// 2. build.gradle модуля wear (с выравниванием kotlin-stdlib)
const wearBuildGradle = `plugins {
    id 'com.android.application'
}

android {
    namespace '${wearPkg}'
    compileSdk 35

    defaultConfig {
        applicationId "${wearPkg}"
        minSdk 30
        targetSdk 35
        versionCode 1
        versionName "0.1.3"
    }

    buildTypes {
        release {
            minifyEnabled false
        }
        debug {
            debuggable true
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

configurations.all {
    resolutionStrategy {
        force 'org.jetbrains.kotlin:kotlin-stdlib:1.8.22'
        force 'org.jetbrains.kotlin:kotlin-stdlib-jdk7:1.8.22'
        force 'org.jetbrains.kotlin:kotlin-stdlib-jdk8:1.8.22'
    }
}

dependencies {
    implementation 'androidx.appcompat:appcompat:1.7.0'
}
`;
fs.writeFileSync(path.join(wearDir, "build.gradle"), wearBuildGradle, "utf8");

// 3. AndroidManifest.xml модуля wear
const wearManifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-feature android:name="android.hardware.type.watch" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:theme="@style/Theme.AppCompat.NoActionBar">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:taskAffinity="">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

    </application>
</manifest>
`;
fs.writeFileSync(path.join(wearDir, "src", "main", "AndroidManifest.xml"), wearManifest, "utf8");

// 4. strings.xml
const stringsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Турнир Таймер</string>
</resources>
`;
fs.writeFileSync(path.join(wearValuesDir, "strings.xml"), stringsXml, "utf8");

// 5. MainActivity для Wear OS (выбор длительности + MP3-свистки старт/финиш + вибрация + счёт)
const mainActivityJava = `package ${wearPkg};

import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import java.util.Locale;

public class MainActivity extends AppCompatActivity {

    private static final long[] PRESET_MS = new long[]{
        10L * 1000L,
        30L * 1000L,
        5L * 60L * 1000L,
        7L * 60L * 1000L,
        10L * 60L * 1000L
    };
    private static final String[] PRESET_LABELS = new String[]{
        "10с", "30с", "5м", "7м", "10м"
    };

    private static final boolean HAS_START_WHISTLE = ${hasStartWhistle};
    private static final boolean HAS_END_WHISTLE = ${hasEndWhistle};

    private final Handler handler = new Handler(Looper.getMainLooper());

    private int selectedPresetIndex = 3; // по умолчанию 7м
    private long selectedDurationMs = PRESET_MS[3];

    private boolean isRunning = false;
    private long endTimeMs = 0L;
    private long remainingMs = PRESET_MS[3];

    private int homeScore = 0;
    private int awayScore = 0;

    private MediaPlayer mediaPlayer;

    private View timerPage;
    private View scorePage;

    private TextView timerValueText;
    private TextView modeBadgeText;
    private Button[] presetButtons = new Button[PRESET_MS.length];
    private Button startPauseBtn;
    private Button resetBtn;
    private Button switchToScoreBtn;

    private TextView scoreSummaryText;
    private TextView homeScoreText;
    private TextView awayScoreText;
    private Button switchToTimerBtn;

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!isRunning) return;
            long left = endTimeMs - System.currentTimeMillis();
            if (left <= 0L) {
                isRunning = false;
                endTimeMs = 0L;
                remainingMs = 0L;
                triggerFinishAlert();
                refreshUi();
            } else {
                remainingMs = left;
                refreshUi();
                handler.postDelayed(this, 200L);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#0F172A"));
        root.setPadding(36, 28, 36, 28);

        timerPage = buildTimerPage();
        scorePage = buildScorePage();

        root.addView(timerPage, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        root.addView(scorePage, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        showPage(true);
        setContentView(root);
        refreshUi();
    }

    private View buildTimerPage() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);

        modeBadgeText = new TextView(this);
        modeBadgeText.setText("АВТОНОМНО");
        modeBadgeText.setTextColor(Color.parseColor("#94A3B8"));
        modeBadgeText.setTextSize(11f);
        modeBadgeText.setGravity(Gravity.CENTER);
        box.addView(modeBadgeText);

        timerValueText = new TextView(this);
        timerValueText.setText("07:00");
        timerValueText.setTextColor(Color.WHITE);
        timerValueText.setTextSize(34f);
        timerValueText.setGravity(Gravity.CENTER);
        timerValueText.setPadding(0, 0, 0, 4);
        box.addView(timerValueText);

        LinearLayout presetsRow = new LinearLayout(this);
        presetsRow.setOrientation(LinearLayout.HORIZONTAL);
        presetsRow.setGravity(Gravity.CENTER);
        for (int i = 0; i < PRESET_MS.length; i++) {
            final int idx = i;
            Button pb = new Button(this);
            pb.setText(PRESET_LABELS[i]);
            pb.setMinWidth(0);
            pb.setMinimumWidth(0);
            pb.setMinHeight(0);
            pb.setMinimumHeight(0);
            pb.setPadding(6, 4, 6, 4);
            pb.setTextSize(10f);
            pb.setOnClickListener(v -> selectDuration(idx));
            LinearLayout.LayoutParams pLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            pLp.setMargins(2, 0, 2, 0);
            presetsRow.addView(pb, pLp);
            presetButtons[i] = pb;
        }
        LinearLayout.LayoutParams prLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        prLp.setMargins(4, 0, 4, 6);
        box.addView(presetsRow, prLp);

        startPauseBtn = new Button(this);
        startPauseBtn.setText("СТАРТ");
        startPauseBtn.setMinHeight(0);
        startPauseBtn.setMinimumHeight(0);
        startPauseBtn.setPadding(14, 10, 14, 10);
        startPauseBtn.setTextSize(13f);
        startPauseBtn.setBackgroundColor(Color.parseColor("#22C55E"));
        startPauseBtn.setTextColor(Color.parseColor("#052E16"));
        startPauseBtn.setOnClickListener(v -> toggleStartPause());
        LinearLayout.LayoutParams spLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        spLp.setMargins(10, 0, 10, 6);
        box.addView(startPauseBtn, spLp);

        LinearLayout subRow = new LinearLayout(this);
        subRow.setOrientation(LinearLayout.HORIZONTAL);
        subRow.setGravity(Gravity.CENTER);

        resetBtn = new Button(this);
        resetBtn.setText("СБРОС");
        resetBtn.setMinHeight(0);
        resetBtn.setMinimumHeight(0);
        resetBtn.setPadding(8, 8, 8, 8);
        resetBtn.setTextSize(11f);
        resetBtn.setBackgroundColor(Color.parseColor("#334155"));
        resetBtn.setTextColor(Color.WHITE);
        resetBtn.setOnClickListener(v -> resetTimer());
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rLp.setMargins(8, 0, 4, 0);
        subRow.addView(resetBtn, rLp);

        switchToScoreBtn = new Button(this);
        switchToScoreBtn.setText("СЧЁТ");
        switchToScoreBtn.setMinHeight(0);
        switchToScoreBtn.setMinimumHeight(0);
        switchToScoreBtn.setPadding(8, 8, 8, 8);
        switchToScoreBtn.setTextSize(11f);
        switchToScoreBtn.setBackgroundColor(Color.parseColor("#1D4ED8"));
        switchToScoreBtn.setTextColor(Color.WHITE);
        switchToScoreBtn.setOnClickListener(v -> showPage(false));
        LinearLayout.LayoutParams scLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        scLp.setMargins(4, 0, 8, 0);
        subRow.addView(switchToScoreBtn, scLp);

        box.addView(subRow, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        return box;
    }

    private View buildScorePage() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);

        scoreSummaryText = new TextView(this);
        scoreSummaryText.setText("ТАЙМЕР: 07:00");
        scoreSummaryText.setTextColor(Color.parseColor("#94A3B8"));
        scoreSummaryText.setTextSize(11f);
        scoreSummaryText.setGravity(Gravity.CENTER);
        box.addView(scoreSummaryText);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        row.setPadding(0, 4, 0, 6);

        LinearLayout leftCol = buildTeamScoreCol(true);
        LinearLayout rightCol = buildTeamScoreCol(false);

        LinearLayout.LayoutParams lLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lLp.setMargins(0, 0, 6, 0);
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rLp.setMargins(6, 0, 0, 0);

        row.addView(leftCol, lLp);
        row.addView(rightCol, rLp);
        box.addView(row);

        switchToTimerBtn = new Button(this);
        switchToTimerBtn.setText("К ТАЙМЕРУ");
        switchToTimerBtn.setMinHeight(0);
        switchToTimerBtn.setMinimumHeight(0);
        switchToTimerBtn.setPadding(12, 10, 12, 10);
        switchToTimerBtn.setTextSize(12f);
        switchToTimerBtn.setBackgroundColor(Color.parseColor("#1E293B"));
        switchToTimerBtn.setTextColor(Color.parseColor("#93C5FD"));
        switchToTimerBtn.setOnClickListener(v -> showPage(true));
        LinearLayout.LayoutParams backLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        backLp.setMargins(14, 0, 14, 0);
        box.addView(switchToTimerBtn, backLp);

        return box;
    }

    private LinearLayout buildTeamScoreCol(boolean isHome) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);

        TextView title = new TextView(this);
        title.setText(isHome ? "КОМ 1" : "КОМ 2");
        title.setTextColor(Color.parseColor("#CBD5E1"));
        title.setTextSize(11f);
        title.setGravity(Gravity.CENTER);
        col.addView(title);

        TextView val = new TextView(this);
        val.setText("0");
        val.setTextColor(Color.WHITE);
        val.setTextSize(24f);
        val.setGravity(Gravity.CENTER);
        val.setPadding(0, 1, 0, 2);
        if (isHome) homeScoreText = val;
        else awayScoreText = val;
        col.addView(val);

        Button plus = new Button(this);
        plus.setText("+1");
        plus.setMinHeight(0);
        plus.setMinimumHeight(0);
        plus.setPadding(6, 8, 6, 8);
        plus.setTextSize(12f);
        plus.setBackgroundColor(Color.parseColor("#2563EB"));
        plus.setTextColor(Color.WHITE);
        plus.setOnClickListener(v -> {
            if (isHome) homeScore++;
            else awayScore++;
            refreshUi();
        });
        LinearLayout.LayoutParams pLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        pLp.setMargins(0, 0, 0, 4);
        col.addView(plus, pLp);

        Button minus = new Button(this);
        minus.setText("-1");
        minus.setMinHeight(0);
        minus.setMinimumHeight(0);
        minus.setPadding(6, 8, 6, 8);
        minus.setTextSize(12f);
        minus.setBackgroundColor(Color.parseColor("#334155"));
        minus.setTextColor(Color.WHITE);
        minus.setOnClickListener(v -> {
            if (isHome) homeScore = Math.max(0, homeScore - 1);
            else awayScore = Math.max(0, awayScore - 1);
            refreshUi();
        });
        col.addView(minus, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        return col;
    }

    private void selectDuration(int index) {
        if (index < 0 || index >= PRESET_MS.length) return;
        selectedPresetIndex = index;
        selectedDurationMs = PRESET_MS[index];
        isRunning = false;
        endTimeMs = 0L;
        remainingMs = selectedDurationMs;
        handler.removeCallbacks(ticker);
        refreshUi();
    }

    private void showPage(boolean timer) {
        timerPage.setVisibility(timer ? View.VISIBLE : View.GONE);
        scorePage.setVisibility(timer ? View.GONE : View.VISIBLE);
    }

    private void toggleStartPause() {
        if (isRunning) {
            isRunning = false;
            remainingMs = Math.max(0L, endTimeMs - System.currentTimeMillis());
            endTimeMs = 0L;
            handler.removeCallbacks(ticker);
        } else {
            if (remainingMs <= 0L) {
                remainingMs = selectedDurationMs;
            }
            endTimeMs = System.currentTimeMillis() + remainingMs;
            isRunning = true;
            playStartWhistle();
            handler.removeCallbacks(ticker);
            handler.post(ticker);
        }
        refreshUi();
    }

    private void resetTimer() {
        isRunning = false;
        endTimeMs = 0L;
        remainingMs = selectedDurationMs;
        handler.removeCallbacks(ticker);
        refreshUi();
    }

    private void playStartWhistle() {
        if (HAS_START_WHISTLE) {
            int resId = getResources().getIdentifier("whistle_start", "raw", getPackageName());
            if (resId != 0) {
                playRawSound(resId, false);
            }
        }
    }

    private void triggerFinishAlert() {
        vibrateFinish();
        if (HAS_END_WHISTLE) {
            int resId = getResources().getIdentifier("whistle_end", "raw", getPackageName());
            if (resId != 0) {
                playRawSound(resId, true);
                return;
            }
        }
        playFallbackTone();
    }

    private void playRawSound(int resId, boolean fallbackToToneOnError) {
        try {
            releaseMediaPlayer();
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            android.content.res.AssetFileDescriptor afd = getResources().openRawResourceFd(resId);
            if (afd == null) {
                if (fallbackToToneOnError) playFallbackTone();
                return;
            }
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            afd.close();
            mp.setOnCompletionListener(player -> releaseMediaPlayer());
            mp.prepare();
            mp.start();
            mediaPlayer = mp;
        } catch (Exception e) {
            releaseMediaPlayer();
            if (fallbackToToneOnError) playFallbackTone();
        }
    }

    private void releaseMediaPlayer() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
            } catch (Exception ignored) {}
            try { mediaPlayer.release(); } catch (Exception ignored) {}
            mediaPlayer = null;
        }
    }

    private void vibrateFinish() {
        try {
            long[] pattern = new long[]{0, 450, 180, 450, 180, 700};
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    Vibrator vib = vm.getDefaultVibrator();
                    if (vib != null && vib.hasVibrator()) {
                        VibrationEffect effect = VibrationEffect.createWaveform(pattern, -1);
                        VibrationAttributes attrs = new VibrationAttributes.Builder()
                            .setUsage(VibrationAttributes.USAGE_ALARM)
                            .build();
                        vib.vibrate(effect, attrs);
                    }
                }
            } else {
                Vibrator vib = (Vibrator) getSystemService(VIBRATOR_SERVICE);
                if (vib != null && vib.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
                    } else {
                        vib.vibrate(pattern, -1);
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private void playFallbackTone() {
        new Thread(() -> {
            ToneGenerator tg = null;
            try {
                tg = new ToneGenerator(AudioManager.STREAM_ALARM, 90);
                tg.startTone(ToneGenerator.TONE_PROP_BEEP2, 600);
                Thread.sleep(750);
                tg.startTone(ToneGenerator.TONE_PROP_BEEP2, 800);
                Thread.sleep(900);
            } catch (Exception ignored) {
            } finally {
                if (tg != null) {
                    try { tg.release(); } catch (Exception ignored) {}
                }
            }
        }).start();
    }

    private void refreshUi() {
        long displayMs = isRunning
            ? Math.max(0L, endTimeMs - System.currentTimeMillis())
            : Math.max(0L, remainingMs);
        long totalSec = (displayMs + 999L) / 1000L;
        long mm = totalSec / 60L;
        long ss = totalSec % 60L;
        String formatted = String.format(Locale.getDefault(), "%02d:%02d", mm, ss);

        if (timerValueText != null) {
            timerValueText.setText(formatted);
            if (isRunning) {
                timerValueText.setTextColor(Color.parseColor("#4ADE80"));
            } else if (displayMs == 0L) {
                timerValueText.setTextColor(Color.parseColor("#FDE047"));
            } else {
                timerValueText.setTextColor(Color.WHITE);
            }
        }

        for (int i = 0; i < presetButtons.length; i++) {
            Button pb = presetButtons[i];
            if (pb != null) {
                boolean active = (i == selectedPresetIndex);
                pb.setBackgroundColor(Color.parseColor(active ? "#0284C7" : "#1E293B"));
                pb.setTextColor(Color.parseColor(active ? "#FFFFFF" : "#CBD5E1"));
            }
        }

        if (startPauseBtn != null) {
            startPauseBtn.setText(isRunning ? "ПАУЗА" : "СТАРТ");
        }

        if (scoreSummaryText != null) {
            scoreSummaryText.setText("ТАЙМЕР: " + formatted);
        }
        if (homeScoreText != null) {
            homeScoreText.setText(String.valueOf(homeScore));
        }
        if (awayScoreText != null) {
            awayScoreText.setText(String.valueOf(awayScore));
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (isRunning) {
            long left = endTimeMs - System.currentTimeMillis();
            if (left <= 0L) {
                isRunning = false;
                endTimeMs = 0L;
                remainingMs = 0L;
                triggerFinishAlert();
            } else {
                remainingMs = left;
                handler.removeCallbacks(ticker);
                handler.post(ticker);
            }
        }
        refreshUi();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(ticker);
        releaseMediaPlayer();
        super.onDestroy();
    }
}
`;
fs.writeFileSync(path.join(wearSrcDir, "MainActivity.java"), mainActivityJava, "utf8");
console.log("[WearTimer] Generated wear module at:", wearDir);
