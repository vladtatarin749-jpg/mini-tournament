const fs = require("fs");
const path = require("path");

function findMainActivity(dir) {
  if (!fs.existsSync(dir)) return null;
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
  throw new Error("MainActivity не найден в android/app/src/main");
}

const pkgDir = path.dirname(mainActivityPath);
let mainSrc = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = mainSrc.match(/package\s+([a-zA-Z0-9_.]+)/);
const packageName = pkgMatch ? pkgMatch[1] : "com.minitournament.app";

const receiverJavaCode = `package ${packageName};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import androidx.core.app.NotificationCompat;

public class MatchTimerAlarmReceiver extends BroadcastReceiver {

    public static final String CHANNEL_ID = "match_timer_alarm_channel";
    public static final int DONE_NOTIFICATION_ID = 9099;

    @Override
    public void onReceive(Context context, Intent intent) {
        String label = intent != null ? intent.getStringExtra(MatchTimerService.EXTRA_LABEL) : "";
        boolean whistle = intent == null || intent.getBooleanExtra(MatchTimerService.EXTRA_WHISTLE, true);

        MatchTimerService.isRunning = false;
        MatchTimerService.currentEndTimeMs = 0L;

        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    context.getPackageName() + ":MatchTimerReceiverWake"
                );
                wakeLock.acquire(15000L);
            }
        } catch (Exception e) {
            MatchTimerService.lastError = "wakeLock: " + e.getMessage();
        }

        if (whistle) {
            playAlert(context);
        }

        showFinishedNotification(context, label);
        MatchTimerPlugin.notifyTimerFinished(label != null ? label : "");

        try {
            Intent stopSvc = new Intent(context, MatchTimerService.class);
            stopSvc.setAction(MatchTimerService.ACTION_STOP);
            context.startService(stopSvc);
        } catch (Exception e) {
            MatchTimerService.lastError = "stopSvc: " + e.getMessage();
        }

        if (wakeLock != null) {
            PowerManager.WakeLock finalWl = wakeLock;
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                try {
                    if (finalWl.isHeld()) finalWl.release();
                } catch (Exception ignored) {}
            }, 8000L);
        }
    }

    private void playAlert(Context context) {
        try {
            Vibrator vibrator = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vibrator = vm.getDefaultVibrator();
            } else {
                vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = new long[]{0, 500, 220, 500, 220, 650};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1));
                } else {
                    vibrator.vibrate(pattern, -1);
                }
            }
        } catch (Exception e) {
            MatchTimerService.lastError = "vibrator: " + e.getMessage();
        }

        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri != null) {
                MediaPlayer mp = new MediaPlayer();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    mp.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                }
                mp.setWakeMode(context.getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
                mp.setDataSource(context.getApplicationContext(), uri);
                mp.setLooping(false);
                mp.setOnCompletionListener(player -> {
                    try { player.release(); } catch (Exception ignored) {}
                });
                mp.prepare();
                mp.start();
            }
        } catch (Exception e) {
            MatchTimerService.lastError = "mediaPlayer: " + e.getMessage();
        }
    }

    private void showFinishedNotification(Context context, String label) {
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Сигнал окончания матча",
                    NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("Уведомление и сигнал по завершении таймера матча");
                ch.setShowBadge(true);
                nm.createNotificationChannel(ch);
            }

            Intent openIntent = new Intent(context, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = PendingIntent.getActivity(context, 77, openIntent, flags);

            String title = (label != null && !label.trim().isEmpty())
                ? ("Матч окончен: " + label)
                : "Матч окончен";

            Notification notif = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setContentTitle(title)
                .setContentText("Время вышло • 00:00")
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentIntent(pi)
                .setFullScreenIntent(pi, true)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .build();
            nm.notify(DONE_NOTIFICATION_ID, notif);
        } catch (Exception e) {
            MatchTimerService.lastError = "doneNotif: " + e.getMessage();
        }
    }
}
`;

const serviceJavaCode = `package ${packageName};

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import java.util.Locale;

public class MatchTimerService extends Service {

    public static final String CHANNEL_ID = "match_timer_running_channel";
    public static final int NOTIFICATION_ID = 9001;
    public static final int ALARM_REQUEST_CODE = 9002;

    public static final String ACTION_START = "ACTION_START";
    public static final String ACTION_STOP = "ACTION_STOP";

    public static final String EXTRA_END_TIME_MS = "EXTRA_END_TIME_MS";
    public static final String EXTRA_LABEL = "EXTRA_LABEL";
    public static final String EXTRA_WHISTLE = "EXTRA_WHISTLE";

    public static volatile boolean isRunning = false;
    public static volatile long currentEndTimeMs = 0L;
    public static volatile String currentLabel = "";
    public static volatile String lastError = "";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean whistleEnabled = true;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!isRunning) return;
            long leftMs = currentEndTimeMs - System.currentTimeMillis();
            if (leftMs <= 0L) {
                isRunning = false;
                currentEndTimeMs = 0L;
                stopSelf();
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

            if (endTime <= System.currentTimeMillis()) {
                stopTimerService();
                return START_NOT_STICKY;
            }

            currentEndTimeMs = endTime;
            currentLabel = label;
            isRunning = true;
            lastError = "";

            long initialLeft = currentEndTimeMs - System.currentTimeMillis();
            Notification notif = buildNotification(initialLeft);
            try {
                startForeground(NOTIFICATION_ID, notif);
            } catch (Exception e) {
                lastError = "startForeground: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
            }

            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notif);
                }
            } catch (Exception e) {
                if (lastError.isEmpty()) {
                    lastError = "notify: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                }
            }

            scheduleAlarmReceiver(endTime, label, whistleEnabled);

            handler.removeCallbacks(tickRunnable);
            handler.postDelayed(tickRunnable, 1000L);
        } else {
            stopTimerService();
        }
        return START_NOT_STICKY;
    }

    private PendingIntent buildReceiverPendingIntent(String label, boolean whistle) {
        Intent rxIntent = new Intent(this, MatchTimerAlarmReceiver.class);
        rxIntent.putExtra(EXTRA_LABEL, label);
        rxIntent.putExtra(EXTRA_WHISTLE, whistle);

        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;
        return PendingIntent.getBroadcast(this, ALARM_REQUEST_CODE, rxIntent, flags);
    }

    private void scheduleAlarmReceiver(long endTimeMs, String label, boolean whistle) {
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            PendingIntent pi = buildReceiverPendingIntent(label, whistle);
            am.cancel(pi);

            boolean canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Intent showIntent = new Intent(this, MainActivity.class);
                showIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                int showFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                    : PendingIntent.FLAG_UPDATE_CURRENT;
                PendingIntent showPi = PendingIntent.getActivity(this, 1, showIntent, showFlags);
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(endTimeMs, showPi);
                am.setAlarmClock(info, pi);
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (canExact) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, pi);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                am.setExact(AlarmManager.RTC_WAKEUP, endTimeMs, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, endTimeMs, pi);
            }
        } catch (Exception e) {
            lastError = "alarm: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
    }

    private void cancelAlarmReceiver() {
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            am.cancel(buildReceiverPendingIntent(currentLabel, whistleEnabled));
        } catch (Exception ignored) {}
    }

    private void stopTimerService() {
        handler.removeCallbacks(tickRunnable);
        cancelAlarmReceiver();
        isRunning = false;
        currentEndTimeMs = 0L;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID);
                nm.cancel(MatchTimerAlarmReceiver.DONE_NOTIFICATION_ID);
            }
        } catch (Exception ignored) {}
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {}
        stopSelf();
    }

    private void updateNotification(long leftMs) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(leftMs));
            }
        } catch (Exception ignored) {}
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
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Таймер матча",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("Отсчёт времени активного матча в фоне");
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
        isRunning = false;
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
        ret.put("lastError", MatchTimerService.lastError);
        call.resolve(ret);
    }
}
`;

fs.writeFileSync(path.join(pkgDir, "MatchTimerAlarmReceiver.java"), receiverJavaCode, "utf8");
fs.writeFileSync(path.join(pkgDir, "MatchTimerService.java"), serviceJavaCode, "utf8");
fs.writeFileSync(path.join(pkgDir, "MatchTimerPlugin.java"), pluginJavaCode, "utf8");
console.log("[MatchTimer] Wrote Receiver, Service and Plugin in:", pkgDir);

const javaCall = "registerPlugin(MatchTimerPlugin.class);";
if (!mainSrc.includes(javaCall)) {
  const superOnCreate = mainSrc.match(/super\.onCreate\s*\([^)]*\)\s*;/);
  if (superOnCreate) {
    mainSrc = mainSrc.replace(
      superOnCreate[0],
      `${javaCall}\n        ${superOnCreate[0]}`
    );
  } else {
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
          `        ${javaCall}\n` +
          "        super.onCreate(savedInstanceState);\n" +
          "    }\n}\n";
      }
    }
  }
  fs.writeFileSync(mainActivityPath, mainSrc, "utf8");
  console.log("[MatchTimer] Updated MainActivity:", mainActivityPath);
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

if (perms && xml.includes("<application")) {
  xml = xml.replace(/<application/, `${perms}\n\n    <application`);
}

const componentsXml = `        <receiver
            android:name=".MatchTimerAlarmReceiver"
            android:enabled="true"
            android:exported="false" />

        <service
            android:name=".MatchTimerService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property
                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="match_timer_countdown" />
        </service>`;

if (!xml.includes("MatchTimerAlarmReceiver") && xml.includes("</application>")) {
  xml = xml.replace("</application>", `${componentsXml}\n    </application>`);
}

fs.writeFileSync(manifestPath, xml, "utf8");
console.log("[MatchTimer] Manifest updated, receiver present:", xml.includes("MatchTimerAlarmReceiver"));
