package com.keyrook.shellzero.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import com.keyrook.shellzero.MainActivity
import com.keyrook.shellzero.R

/**
 * Keeps ShellZero's CoreEngine and active SSH2 / local shell sessions alive
 * while the user switches apps. Strictly driven by live CoreEngine transports:
 * never promotes to foreground with zero live sessions and exits foreground
 * immediately when the last live session ends.
 */
class ShellZeroService : Service(), CoreEngine.Listener {

    data class LiveSessionInfo(
        val id: String,
        val kind: String,
        val label: String,
    )

    inner class LocalBinder : Binder() {
        fun getService(): ShellZeroService = this@ShellZeroService
    }

    private val binder = LocalBinder()
    lateinit var engine: CoreEngine
        private set

    private val liveSessions = LinkedHashMap<String, LiveSessionInfo>()
    private var isInForeground = false
    var onDisconnectAllListener: (() -> Unit)? = null

    override fun onCreate() {
        super.onCreate()
        engine = CoreEngine(applicationContext)
        engine.addListener(this)
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT_ALL) {
            liveSessions.clear()
            engine.shutdown()
            onDisconnectAllListener?.invoke()
            demoteForeground()
            stopSelf()
            return START_NOT_STICKY
        }
        syncForegroundState()
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    fun liveSessionList(): List<LiveSessionInfo> = liveSessions.values.toList()

    fun notifySessionClosedByUi(sessionId: String) {
        if (liveSessions.remove(sessionId) != null) {
            syncForegroundState()
        }
    }

    override fun onCoreEvent(event: CoreEvent) {
        when (event) {
            is CoreEvent.Opened -> {
                if (event.sessionId.isNotEmpty() && event.kind != "playground") {
                    liveSessions[event.sessionId] = LiveSessionInfo(
                        id = event.sessionId,
                        kind = event.kind,
                        label = event.label.ifBlank { event.kind },
                    )
                    syncForegroundState()
                }
            }
            is CoreEvent.Closed -> {
                if (liveSessions.remove(event.sessionId) != null) {
                    syncForegroundState()
                }
            }
            is CoreEvent.CoreDied -> {
                if (liveSessions.isNotEmpty()) {
                    liveSessions.clear()
                    syncForegroundState()
                }
            }
            else -> Unit
        }
    }

    private fun syncForegroundState() {
        val count = liveSessions.size
        if (count > 0) {
            startAsForeground(count)
        } else {
            demoteForeground()
        }
    }

    private fun demoteForeground() {
        if (isInForeground) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            isInForeground = false
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val ch = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notif_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.notif_channel_desc)
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun startAsForeground(count: Int) {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ShellZeroService::class.java).setAction(ACTION_DISCONNECT_ALL),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val label = if (count == 1) "1 active session" else "$count active sessions"
        val notif: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(label)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, getString(R.string.notif_disconnect), stopIntent)
            .build()

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIF_ID, notif)
            }
            isInForeground = true
        } catch (t: Throwable) {
            // Android 12+ may refuse background foreground-service promotion if the user
            // backgrounded the app while connecting; never crash the app.
            Log.w(TAG, "Foreground promotion skipped: ${t.message}")
            isInForeground = false
        }
    }

    override fun onDestroy() {
        engine.removeListener(this)
        liveSessions.clear()
        demoteForeground()
        engine.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "ShellZeroService"
        private const val CHANNEL_ID = "shellzero_sessions"
        private const val NOTIF_ID = 7301
        const val ACTION_DISCONNECT_ALL = "com.keyrook.shellzero.DISCONNECT_ALL"
    }
}
