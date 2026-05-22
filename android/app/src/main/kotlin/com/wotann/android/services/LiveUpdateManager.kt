package com.wotann.android.services

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build

class LiveUpdateManager(private val context: Context) {
    private var lastStatus: LiveUpdateStatus? = null

    /**
     * Push a fresh status to the notification. Idempotent — repeated
     * calls with the same payload are no-ops.
     */
    fun publish(status: LiveUpdateStatus) {
        if (status == lastStatus) return
        lastStatus = status
        ensureChannel()
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ID, buildNotification(status))
    }

    /** Tear down the notification. */
    fun dismiss() {
        lastStatus = null
        context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "WOTANN live updates",
            NotificationManager.IMPORTANCE_LOW,
        )
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(status: LiveUpdateStatus): Notification {
        val builder = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle(status.title)
            .setContentText(status.subtitle)
            .setOngoing(status.isCancellable)
        val progress = status.progressPercent
        if (progress == null) {
            builder.setProgress(0, 0, true)
        } else {
            builder.setProgress(100, progress.coerceIn(0, 100), false)
        }
        return builder.build()
    }

    companion object {
        private const val CHANNEL_ID = "wotann_live_updates"
        private const val NOTIFICATION_ID = 1003
    }
}

/**
 * Snapshot pushed to the notification. Immutable so the manager can
 * dedupe by equality.
 */
data class LiveUpdateStatus(
    val title: String,
    val subtitle: String,
    val progressPercent: Int?,    // null → indeterminate
    val isCancellable: Boolean,
)
