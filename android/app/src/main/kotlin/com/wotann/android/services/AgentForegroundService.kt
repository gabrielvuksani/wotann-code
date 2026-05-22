package com.wotann.android.services

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import com.wotann.android.MainActivity
import com.wotann.android.domain.agents.AgentRepository
import com.wotann.android.domain.agents.AgentRunStatus
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import javax.inject.Inject

@AndroidEntryPoint
class AgentForegroundService : Service() {
    @Inject lateinit var agentRepository: AgentRepository

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var observeJob: Job? = null
    private lateinit var liveUpdateManager: LiveUpdateManager

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        liveUpdateManager = LiveUpdateManager(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        ensureChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        if (observeJob == null) {
            observeJob = serviceScope.launch {
                agentRepository.observeTasks().collect { tasks ->
                    val active = tasks.firstOrNull {
                        it.status == AgentRunStatus.Running ||
                            it.status == AgentRunStatus.Pending ||
                            it.status == AgentRunStatus.AwaitingUser
                    }
                    if (active == null) {
                        liveUpdateManager.dismiss()
                    } else {
                        liveUpdateManager.publish(
                            LiveUpdateStatus(
                                title = "WOTANN: ${active.title}",
                                subtitle = active.status.name,
                                progressPercent = null,
                                isCancellable = true,
                            ),
                        )
                    }
                }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        observeJob?.cancel()
        serviceScope.cancel()
        if (::liveUpdateManager.isInitialized) {
            liveUpdateManager.dismiss()
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "WOTANN agent runs",
            NotificationManager.IMPORTANCE_LOW,
        )
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_ROUTE, "workshop"),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, AgentForegroundService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("WOTANN agent running")
            .setContentText("Tap to view the active workshop run.")
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopIntent)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "wotann_agent_runs"
        private const val NOTIFICATION_ID = 1001
        private const val ACTION_STOP = "com.wotann.android.action.STOP_AGENT_SERVICE"

        fun startIntent(context: Context): Intent =
            Intent(context, AgentForegroundService::class.java)
    }
}
