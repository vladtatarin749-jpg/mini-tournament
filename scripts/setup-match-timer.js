const fs = require("fs");
const path = require("path");

function findMainActivity(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(full);
      if (found) return found;
    } else if (entry.name === "MainActivity.java" || entry.name === "MainActivity.kt") {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findMainActivity("android/app/src/main");
if (!mainActivityPath) {
  throw new Error("MainActivity не найден");
}

const pkgDir = path.dirname(mainActivityPath);
let mainSrc = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = mainSrc.match(/package\s+([a-zA-Z0-9_.]+)/);
const packageName = pkgMatch ? pkgMatch[1] : "com.minitournament.app";

const serviceJavaCode = `package ${packageName};

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import androidx.core.app.NotificationCompat;
import java.util.Locale;

public class MatchTimerService extends Service {

    public static final String CHANNEL_ID = "match_timer_channel_v4";
    public static final int NOTIFICATION_ID = 9001;
    public static final int ALARM_REQUEST_CODE = 9002;
    public static final int EXACT_REQUEST_CODE = 9003;

    public static final String ACTION_START = "ACTION_START";
    public static final String ACTION_STOP = "ACTION_STOP";
    public static final String ACTION_ALARM_TRIGGER = "ACTION_ALARM_TRIGGER";

    public static final String EXTRA_END_TIME_MS = "EXTRA_END_TIME_MS";
    public static final String EXTRA_LABEL = "EXTRA_LABEL";
    public static final String EXTRA_WHISTLE = "EXTRA_WHISTLE";

    public static volatile boolean isRunning = false;
    public static volatile long currentEndTimeMs = 0L;
    public static volatile String currentLabel = "";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean whistleEnabled = true;
    private PowerManager.WakeLock runWakeLock = null;
    private PowerManager.WakeLock alertWakeLock = null;
    private boolean finishedTriggered = false;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!isRunning) return;
            long leftMs = currentEndTimeMs - System.currentTimeMillis();
            if (leftMs <= 0L) {
                onTimerFinished();
            } else {
                updateNotification(leftMs);
                handler.postDelayed(this, 1000L);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createNotificationChannel();
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_START.equals(action)) {
            long endTime = intent.getLongExtra(EXTRA_END_TIME_MS, 0L);
            String label = intent.getStringExtra(EXTRA_LABEL);
            if (label == null) label = "";
            whistleEnabled = intent.getBooleanExtra(EXTRA_WHISTLE, true);
            finishedTriggered = false;

            long now = System.currentTimeMillis();
            if (endTime <= now) {
                stopTimerService();
                return START_NOT_STICKY;
            }

            currentEndTimeMs = endTime;
            currentLabel = label;
            isRunning = true;

            long durationMs = Math.max(1000L, endTime - now) + 20000L;
            acquireRunWakeLock(durationMs);

            long initialLeft = currentEndTimeMs - System.currentTimeMillis();
            Notification notif = buildNotification(initialLeft);
            boolean fgStarted = false;
            try {
                startForeground(NOTIFICATION_ID, notif);
                fgStarted = true;
            } catch (Exception ignored) {}

            if (!fgStarted) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notif);
                }
            }

            scheduleExactAlarm(endTime, label, whistleEnabled);

            handler.removeCallbacks(tickRunnable);
            handler.postDelayed(tickRunnable, 1000L);
        } else if (ACTION_ALARM_TRIGGER.equals(action)) {
            if (intent.hasExtra(EXTRA_LABEL)) {
                String lbl = intent.getStringExtra(EXTRA_LABEL);
                if (lbl != null && !lbl.trim().isEmpty()) {
                    currentLabel = lbl;
                }
            }
            if (intent.hasExtra(EXTRA_WHISTLE)) {
                whistleEnabled = intent.getBooleanExtra(EXTRA_WHISTLE, true);
            }
            onTimerFinished();
        } else {
            stopTimerService();
        }
        return START_NOT_STICKY;
    }

    private PendingIntent buildAlarmPendingIntent(int requestCode, String label, boolean whistle) {
        Intent alarmIntent = new Intent(this, MatchTimerService.class);
        alarmIntent.setAction(ACTION_ALARM_TRIGGER);
        alarmIntent.putExtra(EXTRA_LABEL, label);
        alarmIntent.putExtra(EXTRA_WHISTLE, whistle);

        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;
        return PendingIntent.getService(this, requestCode, alarmIntent, flags);
    }

    private void scheduleExactAlarm(long endTimeMs, String label, boolean whistle) {
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            PendingIntent piClock = buildAlarmPendingIntent(ALARM_REQUEST_CODE, label, whistle);
            PendingIntent piExact = buildAlarmPendingIntent(EXACT_REQUEST_CODE, label, whistle);
            am.cancel(piClock);
            am.cancel(piExact);

            boolean canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Intent showIntent = new Intent(this, MainActivity.class);
                showIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                int showFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                    : PendingIntent.FLAG_UPDATE_CURRENT;
                PendingIntent showPi = PendingIntent.getActivity(this, 1, showIntent, showFlags);
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(endTimeMs, showPi);
                am.setAlarmClock(info, piClock);
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (canExact) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, piExact);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, piExact);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                am.setExact(AlarmManager.RTC_WAKEUP, endTimeMs, piExact);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, endTimeMs, piExact);
            }
        } catch (Exception ignored) {}
    }

    private void cancelExactAlarm() {
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            am.cancel(buildAlarmPendingIntent(ALARM_REQUEST_CODE, currentLabel, whistleEnabled));
            am.cancel(buildAlarmPendingIntent(EXACT_REQUEST_CODE, currentLabel, whistleEnabled));
        } catch (Exception ignored) {}
    }

    private void acquireRunWakeLock(long timeoutMs) {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            if (runWakeLock == null) {
                runWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, getPackageName() + ":MatchTimerRun");
                runWakeLock.setReferenceCounted(false);
            }
            runWakeLock.acquire(timeoutMs);
        } catch (Exception ignored) {}
    }

    private void releaseRunWakeLock() {
        try {
            if (runWakeLock != null && runWakeLock.isHeld()) {
                runWakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void acquireAlertWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            if (alertWakeLock == null) {
                alertWakeLock = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    getPackageName() + ":MatchTimerAlert"
                );
                alertWakeLock.setReferenceCounted(false);
            }
            alertWakeLock.acquire(10000L);
        } catch (Exception ignored) {}
    }

    private void releaseAlertWakeLock() {
        try {
            if (alertWakeLock != null && alertWakeLock.isHeld()) {
                alertWakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void onTimerFinished() {
        if (finishedTriggered) return;
        finishedTriggered = true;
        handler.removeCallbacks(tickRunnable);
        cancelExactAlarm();
        releaseRunWakeLock();
        isRunning = false;
        currentEndTimeMs = 0L;

        acquireAlertWakeLock();
        if (whistleEnabled) {
            triggerEndAlert();
        }

        updateFinishedNotification();
        MatchTimerPlugin.notifyTimerFinished(currentLabel);
        handler.postDelayed(this::releaseAlertWakeLock, 6000L);
    }

    private void stopTimerService() {
        handler.removeCallbacks(tickRunnable);
        cancelExactAlarm();
        releaseRunWakeLock();
        isRunning = false;
        currentEndTimeMs = 0L;
        finishedTriggered = false;
        releaseAlertWakeLock();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID);
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {}
        stopSelf();
    }

    private void triggerEndAlert() {
        try {
            Vibrator vibrator = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vibrator = vm.getDefaultVibrator();
            } else {
                vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = new long[]{0, 450, 200, 450, 200, 600};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1));
                } else {
                    vibrator.vibrate(pattern, -1);
                }
            }
        } catch (Exception ignored) {}

        new Thread(() -> {
            ToneGenerator tg = null;
            try {
                tg = new ToneGenerator(AudioManager.STREAM_ALARM, 100);
                for (int i = 0; i < 3; i++) {
                    tg.startTone(ToneGenerator.TONE_SUP_PIP, 340);
                    Thread.sleep(500);
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    if (tg != null) tg.release();
                } catch (Exception ignored) {}
            }
        }).start();
    }

    private void updateFinishedNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String title = (currentLabel != null && !currentLabel.isEmpty())
            ? ("Матч окончен: " + currentLabel)
            : "Матч окончен";

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 2, openIntent, pendingFlags);

        Notification notif = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText("Время вышло • 00:00")
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentIntent(pendingIntent)
            .setFullScreenIntent(pendingIntent, true)
            .setAutoCancel(true)
            .setOngoing(false)
            .setOnlyAlertOnce(false)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .build();
        nm.notify(NOTIFICATION_ID, notif);
    }

    private void updateNotification(long leftMs) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.notify(NOTIFICATION_ID, buildNotification(leftMs));
    }

    private Notification buildNotification(long leftMs) {
        long totalSec = Math.max(0L, (leftMs + 999L) / 1000L);
        long mm = totalSec / 60L;
        long ss = totalSec % 60L;
        String formatted = String.format(Locale.getDefault(), "%02d:%02d", mm, ss);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags);

        String title = (currentLabel != null && !currentLabel.isEmpty())
            ? ("Матч идёт: " + currentLabel)
            : "Идёт матч";

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText("Осталось времени: " + formatted)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Таймер матча",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Отсчёт времени активного матча в фоне и сигнал окончания");
            channel.setShowBadge(true);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(tickRunnable);
        cancelExactAlarm();
        releaseRunWakeLock();
        isRunning = false;
        releaseAlertWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;

const pluginJavaCode = `package ${packageName};

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "MatchTimer",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class MatchTimerPlugin extends Plugin {

    private static volatile MatchTimerPlugin instance = null;

    public static void notifyTimerFinished(String label) {
        MatchTimerPlugin plugin = instance;
        if (plugin == null) return;
        JSObject payload = new JSObject();
        payload.put("label", label != null ? label : "");
        plugin.notifyListeners("matchTimerFinished", payload, true);
    }

    @Override
    public void load() {
        super.load();
        instance = this;
    }

    private void launchService(long endTimeMs, String label, boolean whistle) {
        Intent intent = new Intent(getContext(), MatchTimerService.class);
        intent.setAction(MatchTimerService.ACTION_START);
        intent.putExtra(MatchTimerService.EXTRA_END_TIME_MS, endTimeMs);
        intent.putExtra(MatchTimerService.EXTRA_LABEL, label);
        intent.putExtra(MatchTimerService.EXTRA_WHISTLE, whistle);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }
    }

    @PermissionCallback
    private void notificationsPermsCallback(PluginCall call) {
        long endTimeMs = call.getLong("endTimeMs", 0L);
        String label = call.getString("label", "");
        Boolean whistleObj = call.getBoolean("whistle", true);
        boolean whistle = whistleObj != null ? whistleObj : true;

        if (endTimeMs > System.currentTimeMillis()) {
            launchService(endTimeMs, label, whistle);
        }
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        long endTimeMs = call.getLong("endTimeMs", 0L);
        String label = call.getString("label", "");
        Boolean whistleObj = call.getBoolean("whistle", true);
        boolean whistle = whistleObj != null ? whistleObj : true;

        if (endTimeMs <= System.currentTimeMillis()) {
            call.reject("endTimeMs должен быть в будущем");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionState state = getPermissionState("notifications");
            if (state != PermissionState.GRANTED) {
                requestPermissionForAlias("notifications", call, "notificationsPermsCallback");
                return;
            }
        }

        launchService(endTimeMs, label, whistle);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent intent = new Intent(getContext(), MatchTimerService.class);
        intent.setAction(MatchTimerService.ACTION_STOP);
        getContext().startService(intent);
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("running", MatchTimerService.isRunning);
        ret.put("endTimeMs", MatchTimerService.currentEndTimeMs);
        ret.put("label", MatchTimerService.currentLabel);
        call.resolve(ret);
    }
}
`;

fs.writeFileSync(path.join(pkgDir, "MatchTimerService.java"), serviceJavaCode, "utf8");
fs.writeFileSync(path.join(pkgDir, "MatchTimerPlugin.java"), pluginJavaCode, "utf8");
console.log("Wrote MatchTimerService.java and MatchTimerPlugin.java to:", pkgDir);

const javaCall = "registerPlugin(MatchTimerPlugin.class);";
if (!mainSrc.includes(javaCall)) {
  const onCreateJava = mainSrc.match(/(?:@\s*Override\s*)?protected\s+void\s+onCreate\s*\([^)]*\)\s*\{/);
  if (onCreateJava) {
    mainSrc = mainSrc.replace(
      onCreateJava[0],
      `${onCreateJava[0]}\n        ${javaCall}`
    );
  } else {
    const lastBrace = mainSrc.lastIndexOf("}");
    if (lastBrace !== -1) {
      mainSrc =
        mainSrc.slice(0, lastBrace) +
        "\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n" +
        "        super.onCreate(savedInstanceState);\n" +
        `        ${javaCall}\n` +
        "    }\n}\n";
    }
  }
  fs.writeFileSync(mainActivityPath, mainSrc, "utf8");
  console.log("MainActivity updated (Java):", mainActivityPath);
} else {
  console.log("MainActivity already has registerPlugin(MatchTimerPlugin.class)");
}

const manifestPath = "android/app/src/main/AndroidManifest.xml";
let xml = fs.readFileSync(manifestPath, "utf8");
const perms = [
  '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />',
  '<uses-permission android:name="android.permission.VIBRATE" />',
  '<uses-permission android:name="android.permission.WAKE_LOCK" />',
  '<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />',
  '<uses-permission android:name="android.permission.USE_EXACT_ALARM" />'
].filter(p => !xml.includes(p)).join("\n    ");

if (perms) {
  xml = xml.replace(/<application/, `${perms}\n\n    <application`);
}

const serviceXml = `        <service
            android:name=".MatchTimerService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property
                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="match_timer_countdown" />
        </service>`;

if (!xml.includes("MatchTimerService") && xml.includes("</application>")) {
  xml = xml.replace("</application>", `${serviceXml}\n    </application>`);
}

fs.writeFileSync(manifestPath, xml, "utf8");
console.log("AndroidManifest.xml updated, contains MatchTimerService:", xml.includes("MatchTimerService"));
