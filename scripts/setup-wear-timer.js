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

const basePkg = detectPackageName();
const wearPkg = `${basePkg}.wear`;
const wearDir = path.join(androidDir, "wear");
const wearSrcDir = path.join(wearDir, "src", "main", "java", ...wearPkg.split("."));
const wearResDir = path.join(wearDir, "src", "main", "res", "values");

fs.mkdirSync(wearSrcDir, { recursive: true });
fs.mkdirSync(wearResDir, { recursive: true });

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
        versionName "0.1.0"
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
fs.writeFileSync(path.join(wearResDir, "strings.xml"), stringsXml, "utf8");

// 5. MainActivity для Wear OS (Экран 1: Таймер, Экран 2: Быстрый счёт)
const mainActivityJava = `package ${wearPkg};

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import java.util.Locale;

public class MainActivity extends AppCompatActivity {

    private static final long DEFAULT_DURATION_MS = 7L * 60L * 1000L;

    private final Handler handler = new Handler(Looper.getMainLooper());

    private boolean isRunning = false;
    private long endTimeMs = 0L;
    private long remainingMs = DEFAULT_DURATION_MS;

    private int homeScore = 0;
    private int awayScore = 0;

    private View timerPage;
    private View scorePage;

    private TextView timerValueText;
    private TextView modeBadgeText;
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
                vibrateFinish();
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
        root.setBackgroundColor(Color.parseColor("#0F172A"));
        root.setPadding(24, 28, 24, 24);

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
        ScrollView sv = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        modeBadgeText = new TextView(this);
        modeBadgeText.setText("АВТОНОМНО • 7 МИН");
        modeBadgeText.setTextColor(Color.parseColor("#94A3B8"));
        modeBadgeText.setTextSize(12f);
        modeBadgeText.setGravity(Gravity.CENTER);
        box.addView(modeBadgeText);

        timerValueText = new TextView(this);
        timerValueText.setText("07:00");
        timerValueText.setTextColor(Color.WHITE);
        timerValueText.setTextSize(42f);
        timerValueText.setGravity(Gravity.CENTER);
        timerValueText.setPadding(0, 10, 0, 14);
        box.addView(timerValueText);

        startPauseBtn = new Button(this);
        startPauseBtn.setText("СТАРТ");
        startPauseBtn.setBackgroundColor(Color.parseColor("#22C55E"));
        startPauseBtn.setTextColor(Color.parseColor("#052E16"));
        startPauseBtn.setOnClickListener(v -> toggleStartPause());
        LinearLayout.LayoutParams spLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        spLp.setMargins(0, 0, 0, 10);
        box.addView(startPauseBtn, spLp);

        resetBtn = new Button(this);
        resetBtn.setText("СБРОС");
        resetBtn.setBackgroundColor(Color.parseColor("#334155"));
        resetBtn.setTextColor(Color.WHITE);
        resetBtn.setOnClickListener(v -> resetTimer());
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        rLp.setMargins(0, 0, 0, 10);
        box.addView(resetBtn, rLp);

        switchToScoreBtn = new Button(this);
        switchToScoreBtn.setText("СЧЁТ →");
        switchToScoreBtn.setBackgroundColor(Color.parseColor("#1E293B"));
        switchToScoreBtn.setTextColor(Color.parseColor("#60A5FA"));
        switchToScoreBtn.setOnClickListener(v -> showPage(false));
        box.addView(switchToScoreBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        sv.addView(box);
        return sv;
    }

    private View buildScorePage() {
        ScrollView sv = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        scoreSummaryText = new TextView(this);
        scoreSummaryText.setText("СЧЁТ МАТЧА");
        scoreSummaryText.setTextColor(Color.parseColor("#94A3B8"));
        scoreSummaryText.setTextSize(12f);
        scoreSummaryText.setGravity(Gravity.CENTER);
        box.addView(scoreSummaryText);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        row.setPadding(0, 12, 0, 14);

        LinearLayout leftCol = buildTeamScoreCol(true);
        LinearLayout rightCol = buildTeamScoreCol(false);

        row.addView(leftCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(rightCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        box.addView(row);

        switchToTimerBtn = new Button(this);
        switchToTimerBtn.setText("← ТАЙМЕР");
        switchToTimerBtn.setBackgroundColor(Color.parseColor("#1E293B"));
        switchToTimerBtn.setTextColor(Color.parseColor("#60A5FA"));
        switchToTimerBtn.setOnClickListener(v -> showPage(true));
        box.addView(switchToTimerBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        sv.addView(box);
        return sv;
    }

    private LinearLayout buildTeamScoreCol(boolean isHome) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);

        TextView title = new TextView(this);
        title.setText(isHome ? "КОМ. 1" : "КОМ. 2");
        title.setTextColor(Color.parseColor("#CBD5E1"));
        title.setTextSize(12f);
        col.addView(title);

        TextView val = new TextView(this);
        val.setText("0");
        val.setTextColor(Color.WHITE);
        val.setTextSize(28f);
        val.setGravity(Gravity.CENTER);
        val.setPadding(0, 4, 0, 6);
        if (isHome) homeScoreText = val;
        else awayScoreText = val;
        col.addView(val);

        Button plus = new Button(this);
        plus.setText("+1");
        plus.setBackgroundColor(Color.parseColor("#2563EB"));
        plus.setTextColor(Color.WHITE);
        plus.setOnClickListener(v -> {
            if (isHome) homeScore++;
            else awayScore++;
            refreshUi();
        });
        col.addView(plus);

        Button minus = new Button(this);
        minus.setText("-1");
        minus.setBackgroundColor(Color.parseColor("#334155"));
        minus.setTextColor(Color.WHITE);
        minus.setOnClickListener(v -> {
            if (isHome) homeScore = Math.max(0, homeScore - 1);
            else awayScore = Math.max(0, awayScore - 1);
            refreshUi();
        });
        col.addView(minus);

        return col;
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
                remainingMs = DEFAULT_DURATION_MS;
            }
            endTimeMs = System.currentTimeMillis() + remainingMs;
            isRunning = true;
            handler.removeCallbacks(ticker);
            handler.post(ticker);
        }
        refreshUi();
    }

    private void resetTimer() {
        isRunning = false;
        endTimeMs = 0L;
        remainingMs = DEFAULT_DURATION_MS;
        handler.removeCallbacks(ticker);
        refreshUi();
    }

    private void vibrateFinish() {
        try {
            Vibrator vib = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vib = vm.getDefaultVibrator();
            } else {
                vib = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            }
            if (vib != null && vib.hasVibrator()) {
                long[] pattern = new long[]{0, 400, 200, 400, 200, 600};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
                } else {
                    vib.vibrate(pattern, -1);
                }
            }
        } catch (Exception ignored) {}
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
                vibrateFinish();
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
        super.onDestroy();
    }
}
`;
fs.writeFileSync(path.join(wearSrcDir, "MainActivity.java"), mainActivityJava, "utf8");
console.log("[WearTimer] Generated wear module at:", wearDir);
