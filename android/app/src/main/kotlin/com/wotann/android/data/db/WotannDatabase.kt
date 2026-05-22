/*
 * WotannDatabase.kt — V9 FT.3.3 Room database.
 *
 * WHAT: The Room database for the WOTANN Android app. Holds tables
 *   for: conversation summaries, messages, locally-saved memory
 *   entries, paired-device metadata, and offline queued commands.
 *
 * WHY: V9 §FT.3.3 mandates an offline-first experience. Room is the
 *   official Android SQLite ORM and integrates cleanly with Hilt and
 *   Compose Flow.
 *
 * WHERE: Provided by Hilt via di/AppModule.kt. Consumed by Room-backed
 *   repository implementations.
 *
 * HOW:
 *   - Four minimal entities: SessionEntity, MessageEntity,
 *     MemoryEntity, PairedDeviceEntity
 *   - Two DAOs: SessionDao and MemoryDao
 *   - exportSchema = true so Room writes schema JSON to
 *     app/schemas/ for diffing in code review
 *   - version = 1 (no migrations yet — bump and add a Migration
 *     object when the schema evolves)
 */
package com.wotann.android.data.db

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RoomDatabase
import kotlinx.coroutines.flow.Flow

// ── Entities ────────────────────────────────────────────────────────

/**
 * One chat session (conversation thread).
 */
@Entity(tableName = "sessions")
data class SessionEntity(
    @PrimaryKey val id: String,                                 // ULID-shaped
    @ColumnInfo(name = "title") val title: String,
    @ColumnInfo(name = "created_at") val createdAtMillis: Long,
    @ColumnInfo(name = "updated_at") val updatedAtMillis: Long,
    @ColumnInfo(name = "provider") val provider: String,
    @ColumnInfo(name = "model") val model: String,
    @ColumnInfo(name = "is_pinned") val isPinned: Boolean = false,
)

/**
 * One message inside a session.
 */
@Entity(tableName = "messages")
data class MessageEntity(
    @PrimaryKey val id: String,                                 // ULID-shaped
    @ColumnInfo(name = "session_id", index = true) val sessionId: String,
    @ColumnInfo(name = "role") val role: String,                // user|assistant|tool|system
    @ColumnInfo(name = "content") val content: String,
    @ColumnInfo(name = "created_at") val createdAtMillis: Long,
    @ColumnInfo(name = "tokens_in") val tokensIn: Long = 0,
    @ColumnInfo(name = "tokens_out") val tokensOut: Long = 0,
    @ColumnInfo(name = "cost_usd") val costUsd: Double = 0.0,
)

/**
 * One locally-cached memory entry (mirrors daemon's `memory.*` RPC
 * shape, kept here for offline browsing).
 */
@Entity(tableName = "memories")
data class MemoryEntity(
    @PrimaryKey val id: String,
    @ColumnInfo(name = "content") val content: String,
    @ColumnInfo(name = "type") val type: String,
    @ColumnInfo(name = "source") val source: String?,
    @ColumnInfo(name = "confidence") val confidence: Double = 0.0,
    @ColumnInfo(name = "saved_at") val savedAtMillis: Long,
)

/**
 * One paired desktop. Multiple pairings supported so a user can
 * switch between their work and home Macs.
 */
@Entity(tableName = "paired_devices")
data class PairedDeviceEntity(
    @PrimaryKey val pairingId: String,
    @ColumnInfo(name = "display_name") val displayName: String,
    @ColumnInfo(name = "host") val host: String,
    @ColumnInfo(name = "port") val port: Int,
    @ColumnInfo(name = "last_used_at") val lastUsedAtMillis: Long,
)

/**
 * Offline command waiting for bridge connectivity. Payload is JSON so
 * command-specific fields can evolve without a schema bump per command kind.
 */
@Entity(tableName = "queued_commands")
data class QueuedCommandEntity(
    @PrimaryKey val id: String,
    @ColumnInfo(name = "kind") val kind: String,
    @ColumnInfo(name = "payload_json") val payloadJson: String,
    @ColumnInfo(name = "enqueued_at") val enqueuedAtMillis: Long,
    @ColumnInfo(name = "attempts") val attempts: Int,
)

// ── DAOs ────────────────────────────────────────────────────────────

@Dao
interface SessionDao {
    @Query("SELECT * FROM sessions ORDER BY is_pinned DESC, updated_at DESC")
    fun observeAll(): Flow<List<SessionEntity>>

    @Query("SELECT * FROM sessions WHERE id = :id LIMIT 1")
    suspend fun get(id: String): SessionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(session: SessionEntity)

    @Query("DELETE FROM sessions WHERE id = :id")
    suspend fun delete(id: String)

    @Query("UPDATE sessions SET is_pinned = :pinned WHERE id = :id")
    suspend fun setPinned(id: String, pinned: Boolean)

    @Query("SELECT * FROM messages WHERE session_id = :sessionId ORDER BY created_at ASC")
    fun observeMessages(sessionId: String): Flow<List<MessageEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMessage(message: MessageEntity)

    @Query("DELETE FROM messages WHERE session_id = :sessionId")
    suspend fun deleteMessagesFor(sessionId: String)
}

@Dao
interface MemoryDao {
    @Query("SELECT * FROM memories ORDER BY saved_at DESC LIMIT :limit")
    fun observeRecent(limit: Int = 100): Flow<List<MemoryEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(memory: MemoryEntity)

    @Query("DELETE FROM memories WHERE id = :id")
    suspend fun delete(id: String)

    @Query("SELECT * FROM memories WHERE content LIKE '%' || :query || '%' ORDER BY saved_at DESC")
    suspend fun search(query: String): List<MemoryEntity>
}

@Dao
interface PairedDeviceDao {
    @Query("SELECT * FROM paired_devices ORDER BY last_used_at DESC")
    fun observeAll(): Flow<List<PairedDeviceEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(device: PairedDeviceEntity)

    @Query("DELETE FROM paired_devices WHERE pairingId = :id")
    suspend fun delete(id: String)
}

@Dao
interface QueuedCommandDao {
    @Query("SELECT * FROM queued_commands ORDER BY enqueued_at ASC")
    fun observeAll(): Flow<List<QueuedCommandEntity>>

    @Query("SELECT COUNT(*) FROM queued_commands")
    fun observeDepth(): Flow<Int>

    @Query("SELECT * FROM queued_commands ORDER BY enqueued_at ASC")
    suspend fun all(): List<QueuedCommandEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(command: QueuedCommandEntity)

    @Query("UPDATE queued_commands SET attempts = attempts + 1 WHERE id = :id")
    suspend fun incrementAttempts(id: String)

    @Query("DELETE FROM queued_commands WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM queued_commands")
    suspend fun purge()
}

// ── Database ────────────────────────────────────────────────────────

/**
 * The single Room database for the WOTANN app.
 *
 * Bump `version` and add a Migration object whenever an entity
 * schema changes; never edit the existing migration list.
 */
@Database(
    entities = [
        SessionEntity::class,
        MessageEntity::class,
        MemoryEntity::class,
        PairedDeviceEntity::class,
        QueuedCommandEntity::class,
    ],
    version = 2,
    exportSchema = true,
)
abstract class WotannDatabase : RoomDatabase() {
    abstract fun sessionDao(): SessionDao
    abstract fun memoryDao(): MemoryDao
    abstract fun pairedDeviceDao(): PairedDeviceDao
    abstract fun queuedCommandDao(): QueuedCommandDao

    companion object {
        const val DB_NAME = "wotann.db"
    }
}
