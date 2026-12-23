package com.gxshell.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import gxshellbridge.Gxshellbridge
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

class CoreService : Service() {
    companion object {
        const val CHANNEL_ID = "gxshell_core_channel"
        const val NOTIFICATION_ID = 1001
        const val ACTION_STOP = "com.gxshell.mobile.action.STOP"
        const val ACTION_CORE_STOPPED = "com.gxshell.mobile.action.CORE_STOPPED"
    }

    inner class LocalBinder : Binder() {
        fun getService(): CoreService = this@CoreService
    }

    private val binder = LocalBinder()
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile
    var localUrl: String? = null
        private set

    @Volatile
    var startupError: String? = null
        private set

    private val listeners = mutableListOf<(String?, String?) -> Unit>()

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopCoreAndSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, buildNotification())
        ensureCoreStarted()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    fun addReadyListener(listener: (String?, String?) -> Unit) {
        val currentUrl: String?
        val currentErr: String?
        synchronized(this) {
            currentUrl = localUrl
            currentErr = startupError
            if (currentUrl == null && currentErr == null) {
                listeners.add(listener)
                return
            }
        }
        listener(currentUrl, currentErr)
    }

    fun removeReadyListener(listener: (String?, String?) -> Unit) {
        synchronized(this) {
            listeners.remove(listener)
        }
    }

    private fun ensureCoreStarted() {
        synchronized(this) {
            if (localUrl != null) return
        }
        executor.execute {
            try {
                val dataDir = File(filesDir, "gxshell-data")
                if (!dataDir.exists()) dataDir.mkdirs()
                val keyHex = KeystoreHelper.getOrCreateMasterKeyHex(applicationContext)
                val raw = Gxshellbridge.start(dataDir.absolutePath, keyHex)
                val url = JSONObject(raw).getString("url")
                val toNotify: List<(String?, String?) -> Unit>
                synchronized(this) {
                    localUrl = url
                    startupError = null
                    toNotify = listeners.toList()
                    listeners.clear()
                }
                toNotify.forEach { it(url, null) }
            } catch (e: Exception) {
                val msg = e.message ?: e.toString()
                val toNotify: List<(String?, String?) -> Unit>
                synchronized(this) {
                    startupError = msg
                    toNotify = listeners.toList()
                    listeners.clear()
                }
                toNotify.forEach { it(null, msg) }
            }
        }
    }

    private fun stopCoreAndSelf() {
        try {
            Gxshellbridge.stop()
        } catch (_: Exception) {
        }
        localUrl = null
        sendBroadcast(Intent(ACTION_CORE_STOPPED).setPackage(packageName))
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        try {
            Gxshellbridge.stop()
        } catch (_: Exception) {
        }
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_LOW,
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, CoreService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_terminal)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_text))
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(0, getString(R.string.notification_stop), stopIntent)
            .build()
    }
}
