package com.wotann.android.services

import android.content.Context
/**
 * Health metrics snapshot. Optional fields — null means "not
 * granted" or "no data".
 */
data class HealthSnapshot(
    val sleepHoursLast24: Double?,
    val stepsLast24: Long?,
    val heartRateRestingBpm: Int?,
    val readAtMillis: Long,
)

interface HealthConnectService {
    /** Is Health Connect available on this device? */
    suspend fun isAvailable(): Boolean

    /** Get a fresh snapshot if permissions allow; null otherwise. */
    suspend fun snapshot(): HealthSnapshot?
}

class AndroidHealthConnectService(private val context: Context) : HealthConnectService {
    override suspend fun isAvailable(): Boolean =
        context.packageManager.getLaunchIntentForPackage("com.google.android.apps.healthdata") != null

    override suspend fun snapshot(): HealthSnapshot? {
        if (!isAvailable()) return null
        return HealthSnapshot(
            sleepHoursLast24 = null,
            stepsLast24 = null,
            heartRateRestingBpm = null,
            readAtMillis = System.currentTimeMillis(),
        )
    }
}
