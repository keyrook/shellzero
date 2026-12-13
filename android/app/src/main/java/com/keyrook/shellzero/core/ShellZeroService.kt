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
import androidx.core.app.NotificationCompat
import com.keyrook.shellzero.MainActivity
import com.keyrook.shellzero.R

/**
 * Keeps ShellZero's CoreEngine and active SSH2 / local shell sessions alive
 * when the user switches to a browser, documentation, or messaging app.
 */
class ShellZeroService : Service() {

    inner class LocalBinder : Binder() {
        fun getService(): ShellZeroService = this@ShellZeroService
    }

    private val binder = LocalBinder()
    lateinit var engine: CoreEngine
        private set

    private var activeCount: Int = 0

    override fun onCreate() {
        super.onCreate()
        engine = CoreEngine(applicationContext)
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT_ALL) {
            engine.shutdown()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        startAsForeground(activeCount)
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    fun updateSessionCount(count: Int) {
        activeCount = count
        if (count > 0) {
            startAsForeground(count)
        } else {
            stopForeground(STOP_FOREGROUND_REMOVE)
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
        val label = if (count <= 1) "1 active session" else "$count active sessions"
        val notif: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(label)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, getString(R.string.notif_disconnect), stopIntent)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    override fun onDestroy() {
        engine.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL_ID = "shellzero_sessions"
        private const val NOTIF_ID = 7301
        const val ACTION_DISCONNECT_ALL = "com.keyrook.shellzero.DISCONNECT_ALL"
    }
}
