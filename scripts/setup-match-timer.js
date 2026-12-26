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

const pkgDir = path.dirname(mainActivityPath);
let mainSrc = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = mainSrc.match(/package\s+([a-zA-Z0-9_.]+)/);
const packageName = pkgMatch ? pkgMatch[1] : "com.example.app";

const serviceCode = `package ${packageName}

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
        const val CHANNEL_ID = "match_timer_channel"
        const val NOTIFICATION_ID = 9001

        const val ACTION_START = "ACTION_START"
        const val ACTION_STOP = "ACTION_STOP"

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
    private var wakeLock: PowerManager.WakeLock? = null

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

                if (endTime <= System.currentTimeMillis()) {
                    stopTimerService()
                    return START_NOT_STICKY
                }

                currentEndTimeMs = endTime
                currentLabel = label
                isRunning = true

                val initialLeft = currentEndTimeMs - System.currentTimeMillis()
                startForeground(NOTIFICATION_ID, buildNotification(initialLeft))

                handler.removeCallbacks(tickRunnable)
                handler.postDelayed(tickRunnable, 1000L)
            }

            ACTION_STOP, null -> {
                stopTimerService()
            }
        }
        return START_NOT_STICKY
    }

    private fun acquireAlertWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            if (wakeLock == null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:MatchTimerAlert")
                wakeLock?.setReferenceCounted(false)
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(5000L)
            }
        } catch (_: Exception) {}
    }

    private fun releaseAlertWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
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
        handler.removeCallbacks(tickRunnable)
        isRunning = false
        currentEndTimeMs = 0L

        acquireAlertWakeLock()
        if (whistleEnabled) {
            triggerEndAlert()
        }

        MatchTimerPlugin.notifyTimerFinished(currentLabel)

        handler.postDelayed({
            stopMediaPlayer()
            releaseAlertWakeLock()
            stopSelf()
        }, 2500L)
    }

    private fun stopTimerService() {
        handler.removeCallbacks(tickRunnable)
        isRunning = false
        currentEndTimeMs = 0L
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
                        val pattern = longArrayOf(0, 350, 180, 350, 180, 500)
                        it.vibrate(VibrationEffect.createWaveform(pattern, -1))
                    } else {
                        @Suppress("DEPRECATION")
                        it.vibrate(longArrayOf(0, 350, 180, 350, 180, 500), -1)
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
                mp.prepare()
                mp.start()
                mediaPlayer = mp
            }
        } catch (_: Exception) {}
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
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Таймер матча",
                NotificationManager.IMPORTANCE_LOW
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
        isRunning = false
        stopMediaPlayer()
        releaseAlertWakeLock()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
`;

const pluginCode = `package ${packageName}

import android.content.Intent
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "MatchTimer")
class MatchTimerPlugin : Plugin() {

    companion object {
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

    @PluginMethod
    fun start(call: PluginCall) {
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

if (!mainSrc.includes("MatchTimerPlugin")) {
  if (mainSrc.includes("onCreate(")) {
    mainSrc = mainSrc.replace(
      /override\s+fun\s+onCreate\s*\([^)]*\)\s*\{/,
      match => `${match}\n        registerPlugin(MatchTimerPlugin::class.java)`
    );
  }
  fs.writeFileSync(mainActivityPath, mainSrc, "utf8");
}

const manifestPath = "android/app/src/main/AndroidManifest.xml";
let xml = fs.readFileSync(manifestPath, "utf8");
const perms = [
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />',
  '<uses-permission android:name="android.permission.VIBRATE" />',
  '<uses-permission android:name="android.permission.WAKE_LOCK" />'
].filter(p => !xml.includes(p)).join("\n    ");

if (perms) {
  xml = xml.replace(/<application/, `${perms}\n\n    <application`);
}

const serviceXml = `        <service
            android:name=".MatchTimerService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="specialUse" />`;

if (!xml.includes("MatchTimerService") && xml.includes("</application>")) {
  xml = xml.replace("</application>", `${serviceXml}\n    </application>`);
}

fs.writeFileSync(manifestPath, xml, "utf8");
