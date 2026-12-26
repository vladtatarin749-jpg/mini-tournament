const fs = require("fs");
const path = require("path");

function findMainActivity(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(full);
      if (found) return found;
    } else if (entry.name === "MainActivity.kt" || entry.name === "MainActivity.java") {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findMainActivity("android/app/src/main");
if (!mainActivityPath) {
  throw new Error("MainActivity не найден");
}

const isJava = mainActivityPath.endsWith(".java");
const pkgDir = path.dirname(mainActivityPath);
let mainSrc = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = mainSrc.match(/package\s+([a-zA-Z0-9_.]+)/);
const packageName = pkgMatch ? pkgMatch[1] : "com.example.app";

const serviceCode = `package ${packageName}

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat

class MatchTimerService : Service() {

    companion object {
        const val CHANNEL_ID = "match_timer_channel_v2"
        const val NOTIFICATION_ID = 9001
        const val ALARM_REQUEST_CODE = 9002
        const val EXACT_REQUEST_CODE = 9003

        const val ACTION_START = "ACTION_START"
        const val ACTION_STOP = "ACTION_STOP"
        const val ACTION_ALARM_TRIGGER = "ACTION_ALARM_TRIGGER"

        const val EXTRA_END_TIME_MS = "EXTRA_END_TIME_MS"
        const val EXTRA_LABEL = "EXTRA_LABEL"
        const val EXTRA_WHISTLE = "EXTRA_WHISTLE"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var currentEndTimeMs: Long = 0L
            private set

        @Volatile
        var currentLabel: String = ""
            private set
    }

    private val handler = Handler(Looper.getMainLooper())
    private var whistleEnabled = true
    private var mediaPlayer: MediaPlayer? = null
    private var runWakeLock: PowerManager.WakeLock? = null
    private var alertWakeLock: PowerManager.WakeLock? = null
    private var finishedTriggered = false

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (!isRunning) return
            val leftMs = currentEndTimeMs - System.currentTimeMillis()
            if (leftMs <= 0L) {
                onTimerFinished()
            } else {
                updateNotification(leftMs)
                handler.postDelayed(this, 1000L)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val endTime = intent.getLongExtra(EXTRA_END_TIME_MS, 0L)
                val label = intent.getStringExtra(EXTRA_LABEL).orEmpty()
                whistleEnabled = intent.getBooleanExtra(EXTRA_WHISTLE, true)
                finishedTriggered = false

                if (endTime <= System.currentTimeMillis()) {
                    stopTimerService()
                    return START_NOT_STICKY
                }

                currentEndTimeMs = endTime
                currentLabel = label
                isRunning = true

                val durationMs = (endTime - System.currentTimeMillis()).coerceAtLeast(1000L) + 15000L
                acquireRunWakeLock(durationMs)

                val initialLeft = currentEndTimeMs - System.currentTimeMillis()
                startForeground(NOTIFICATION_ID, buildNotification(initialLeft))
                scheduleExactAlarm(endTime, label, whistleEnabled)

                handler.removeCallbacks(tickRunnable)
                handler.postDelayed(tickRunnable, 1000L)
            }

            ACTION_ALARM_TRIGGER -> {
                if (intent.hasExtra(EXTRA_LABEL)) {
                    val lbl = intent.getStringExtra(EXTRA_LABEL).orEmpty()
                    if (lbl.isNotBlank()) currentLabel = lbl
                }
                if (intent.hasExtra(EXTRA_WHISTLE)) {
                    whistleEnabled = intent.getBooleanExtra(EXTRA_WHISTLE, true)
                }
                onTimerFinished()
            }

            ACTION_STOP, null -> {
                stopTimerService()
            }
        }
        return START_NOT_STICKY
    }

    private fun buildAlarmPendingIntent(requestCode: Int, label: String, whistle: Boolean): PendingIntent {
        val alarmIntent = Intent(this, MatchTimerService::class.java).apply {
            action = ACTION_ALARM_TRIGGER
            putExtra(EXTRA_LABEL, label)
            putExtra(EXTRA_WHISTLE, whistle)
        }
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getService(this, requestCode, alarmIntent, flags)
    }

    private fun scheduleExactAlarm(endTimeMs: Long, label: String, whistle: Boolean) {
        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val piClock = buildAlarmPendingIntent(ALARM_REQUEST_CODE, label, whistle)
            val piExact = buildAlarmPendingIntent(EXACT_REQUEST_CODE, label, whistle)
            am.cancel(piClock)
            am.cancel(piExact)

            val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.canScheduleExactAlarms()
            } else {
                true
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                val showIntent = Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
                val showFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val showPi = PendingIntent.getActivity(this, 1, showIntent, showFlags)
                val info = AlarmManager.AlarmClockInfo(endTimeMs, showPi)
                am.setAlarmClock(info, piClock)
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (canExact) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, piExact)
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTimeMs, piExact)
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                am.setExact(AlarmManager.RTC_WAKEUP, endTimeMs, piExact)
            } else {
                am.set(AlarmManager.RTC_WAKEUP, endTimeMs, piExact)
            }
        } catch (_: Exception) {}
    }

    private fun cancelExactAlarm() {
        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.cancel(buildAlarmPendingIntent(ALARM_REQUEST_CODE, currentLabel, whistleEnabled))
            am.cancel(buildAlarmPendingIntent(EXACT_REQUEST_CODE, currentLabel, whistleEnabled))
        } catch (_: Exception) {}
    }

    private fun acquireRunWakeLock(timeoutMs: Long) {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            if (runWakeLock == null) {
                runWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:MatchTimerRun")
                runWakeLock?.setReferenceCounted(false)
            }
            runWakeLock?.acquire(timeoutMs)
        } catch (_: Exception) {}
    }

    private fun releaseRunWakeLock() {
        try {
            if (runWakeLock?.isHeld == true) {
                runWakeLock?.release()
            }
        } catch (_: Exception) {}
    }

    private fun acquireAlertWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            if (alertWakeLock == null) {
                alertWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:MatchTimerAlert")
                alertWakeLock?.setReferenceCounted(false)
            }
            if (alertWakeLock?.isHeld == false) {
                alertWakeLock?.acquire(20000L)
            }
        } catch (_: Exception) {}
    }

    private fun releaseAlertWakeLock() {
        try {
            if (alertWakeLock?.isHeld == true) {
                alertWakeLock?.release()
            }
        } catch (_: Exception) {}
    }

    private fun stopMediaPlayer() {
        try {
            mediaPlayer?.stop()
        } catch (_: Exception) {}
        try {
            mediaPlayer?.release()
        } catch (_: Exception) {}
        mediaPlayer = null
    }

    private fun onTimerFinished() {
        if (finishedTriggered) return
        finishedTriggered = true
        handler.removeCallbacks(tickRunnable)
        cancelExactAlarm()
        releaseRunWakeLock()
        isRunning = false
        currentEndTimeMs = 0L

        acquireAlertWakeLock()
        if (whistleEnabled) {
            triggerEndAlert()
        }

        updateFinishedNotification()
        MatchTimerPlugin.notifyTimerFinished(currentLabel)
    }

    private fun stopTimerService() {
        handler.removeCallbacks(tickRunnable)
        cancelExactAlarm()
        releaseRunWakeLock()
        isRunning = false
        currentEndTimeMs = 0L
        finishedTriggered = false
        stopMediaPlayer()
        releaseAlertWakeLock()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {}
        stopSelf()
    }

    private fun triggerEndAlert() {
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.let {
                if (it.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val pattern = longArrayOf(0, 500, 220, 500, 220, 650)
                        it.vibrate(VibrationEffect.createWaveform(pattern, -1))
                    } else {
                        @Suppress("DEPRECATION")
                        it.vibrate(longArrayOf(0, 500, 220, 500, 220, 650), -1)
                    }
                }
            }
        } catch (_: Exception) {}

        try {
            stopMediaPlayer()
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            if (uri != null) {
                val mp = MediaPlayer()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    mp.setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                }
                mp.setWakeMode(applicationContext, PowerManager.PARTIAL_WAKE_LOCK)
                mp.setDataSource(applicationContext, uri)
                mp.isLooping = false
                mp.setOnCompletionListener {
                    stopMediaPlayer()
                    releaseAlertWakeLock()
                }
                mp.prepare()
                mp.start()
                mediaPlayer = mp
            }
        } catch (_: Exception) {}
    }

    private fun updateFinishedNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val title = if (currentLabel.isNotBlank()) "Матч окончен: $currentLabel" else "Матч окончен"
        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText("Время вышло • 00:00")
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setOngoing(false)
            .setOnlyAlertOnce(false)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        nm.notify(NOTIFICATION_ID, notif)
    }

    private fun updateNotification(leftMs: Long) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildNotification(leftMs))
    }

    private fun buildNotification(leftMs: Long): Notification {
        val totalSec = ((leftMs + 999L) / 1000L).coerceAtLeast(0L)
        val mm = totalSec / 60L
        val ss = totalSec % 60L
        val formatted = String.format("%02d:%02d", mm, ss)

        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pendingIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)

        val title = if (currentLabel.isNotBlank()) "Матч идёт: $currentLabel" else "Идёт матч"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText("Осталось времени: $formatted")
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Таймер матча",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Отсчёт времени активного матча в фоне"
                setShowBadge(false)
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(tickRunnable)
        cancelExactAlarm()
        releaseRunWakeLock()
        isRunning = false
        stopMediaPlayer()
        releaseAlertWakeLock()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
`;

const pluginCode = `package ${packageName}

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "MatchTimer")
class MatchTimerPlugin : Plugin() {

    companion object {
        private const val REQUEST_POST_NOTIFICATIONS = 9010

        @Volatile
        private var instance: MatchTimerPlugin? = null

        fun notifyTimerFinished(label: String) {
            val plugin = instance ?: return
            val payload = JSObject().apply {
                put("label", label)
            }
            plugin.notifyListeners("matchTimerFinished", payload, true)
        }
    }

    override fun load() {
        super.load()
        instance = this
    }

    private fun ensureNotificationPermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    val act = activity
                    if (act != null) {
                        ActivityCompat.requestPermissions(
                            act,
                            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                            REQUEST_POST_NOTIFICATIONS
                        )
                    }
                }
            }
        } catch (_: Exception) {}
    }

    @PluginMethod
    fun start(call: PluginCall) {
        ensureNotificationPermission()

        val endTimeMs = call.getLong("endTimeMs") ?: 0L
        val label = call.getString("label") ?: ""
        val whistle = call.getBoolean("whistle", true) ?: true

        if (endTimeMs <= System.currentTimeMillis()) {
            call.reject("endTimeMs должен быть в будущем")
            return
        }

        val intent = Intent(context, MatchTimerService::class.java).apply {
            action = MatchTimerService.ACTION_START
            putExtra(MatchTimerService.EXTRA_END_TIME_MS, endTimeMs)
            putExtra(MatchTimerService.EXTRA_LABEL, label)
            putExtra(MatchTimerService.EXTRA_WHISTLE, whistle)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
        } else {
            context.startService(intent)
        }

        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val intent = Intent(context, MatchTimerService::class.java).apply {
            action = MatchTimerService.ACTION_STOP
        }
        context.startService(intent)
        call.resolve()
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val ret = JSObject().apply {
            put("running", MatchTimerService.isRunning)
            put("endTimeMs", MatchTimerService.currentEndTimeMs)
            put("label", MatchTimerService.currentLabel)
        }
        call.resolve(ret)
    }
}
`;

fs.writeFileSync(path.join(pkgDir, "MatchTimerService.kt"), serviceCode, "utf8");
fs.writeFileSync(path.join(pkgDir, "MatchTimerPlugin.kt"), pluginCode, "utf8");

if (isJava) {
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
  }
} else {
  const ktCall = "registerPlugin(MatchTimerPlugin::class.java)";
  if (!mainSrc.includes(ktCall)) {
    const onCreateMatch = mainSrc.match(/(?:override\s+)?fun\s+onCreate\s*\([^)]*\)\s*(?::[^{]+)?\{/);
    if (onCreateMatch) {
      mainSrc = mainSrc.replace(
        onCreateMatch[0],
        `${onCreateMatch[0]}\n        ${ktCall}`
      );
    } else {
      const lastBrace = mainSrc.lastIndexOf("}");
      if (lastBrace !== -1) {
        mainSrc =
          mainSrc.slice(0, lastBrace) +
          "\n    override fun onCreate(savedInstanceState: android.os.Bundle?) {\n" +
          "        super.onCreate(savedInstanceState)\n" +
          `        ${ktCall}\n` +
          "    }\n}\n";
      }
    }
    fs.writeFileSync(mainActivityPath, mainSrc, "utf8");
    console.log("MainActivity updated (Kotlin):", mainActivityPath);
  }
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
