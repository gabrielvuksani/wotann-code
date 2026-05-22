package com.wotann.android.domain.offline

import com.wotann.android.data.db.QueuedCommandDao
import com.wotann.android.data.db.QueuedCommandEntity
import com.wotann.android.data.network.RpcClient
import kotlinx.coroutines.flow.Flow
import org.json.JSONObject

/**
 * Identifier for a queued command. Locally generated (UUID).
 */
@JvmInline
value class QueuedCommandId(val value: String)

/**
 * A single queued command. Each kind is a distinct sealed subtype
 * so the drain handler can pattern-match safely.
 */
sealed interface QueuedCommand {
    val id: QueuedCommandId
    val enqueuedAtMillis: Long
    val attempts: Int

    /** Send a chat message. */
    data class SendMessage(
        override val id: QueuedCommandId,
        override val enqueuedAtMillis: Long,
        override val attempts: Int,
        val conversationId: String,
        val text: String,
    ) : QueuedCommand

    /** Start a Workshop task. */
    data class StartWorkshopTask(
        override val id: QueuedCommandId,
        override val enqueuedAtMillis: Long,
        override val attempts: Int,
        val title: String,
        val prompt: String,
    ) : QueuedCommand

    /** Cancel an in-flight task. */
    data class CancelTask(
        override val id: QueuedCommandId,
        override val enqueuedAtMillis: Long,
        override val attempts: Int,
        val taskId: String,
    ) : QueuedCommand
}

interface OfflineQueue {
    /** Stream of queued commands (for the Settings "queued" badge). */
    fun observeQueueDepth(): Flow<Int>

    /** Add a command to the queue. */
    suspend fun enqueue(command: QueuedCommand)

    /**
     * Drain the queue against the bridge. Caller schedules this via
     * WorkManager when connectivity returns. Returns the count of
     * successfully drained commands.
     */
    suspend fun drain(): Int

    /** Empty the queue (user-initiated, "abandon queued"). */
    suspend fun purge()
}

class RoomOfflineQueue(
    private val dao: QueuedCommandDao,
    private val rpcClient: RpcClient,
) : OfflineQueue {
    override fun observeQueueDepth(): Flow<Int> = dao.observeDepth()

    override suspend fun enqueue(command: QueuedCommand) {
        dao.upsert(command.toEntity())
    }

    override suspend fun drain(): Int {
        var drained = 0
        for (entity in dao.all()) {
            val command = entity.toCommand()
            val methodAndParams = command.toRpc()
            try {
                rpcClient.call(methodAndParams.first, methodAndParams.second)
                dao.delete(entity.id)
                drained += 1
            } catch (error: Throwable) {
                dao.incrementAttempts(entity.id)
                break
            }
        }
        return drained
    }

    override suspend fun purge() {
        dao.purge()
    }
}

private fun QueuedCommand.toEntity(): QueuedCommandEntity =
    when (this) {
        is QueuedCommand.SendMessage -> QueuedCommandEntity(
            id = id.value,
            kind = "send_message",
            payloadJson = JSONObject()
                .put("conversationId", conversationId)
                .put("text", text)
                .toString(),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
        )
        is QueuedCommand.StartWorkshopTask -> QueuedCommandEntity(
            id = id.value,
            kind = "start_workshop_task",
            payloadJson = JSONObject()
                .put("title", title)
                .put("prompt", prompt)
                .toString(),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
        )
        is QueuedCommand.CancelTask -> QueuedCommandEntity(
            id = id.value,
            kind = "cancel_task",
            payloadJson = JSONObject()
                .put("taskId", taskId)
                .toString(),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
        )
    }

private fun QueuedCommandEntity.toCommand(): QueuedCommand {
    val payload = JSONObject(payloadJson)
    return when (kind) {
        "send_message" -> QueuedCommand.SendMessage(
            id = QueuedCommandId(id),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
            conversationId = payload.getString("conversationId"),
            text = payload.getString("text"),
        )
        "start_workshop_task" -> QueuedCommand.StartWorkshopTask(
            id = QueuedCommandId(id),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
            title = payload.getString("title"),
            prompt = payload.getString("prompt"),
        )
        "cancel_task" -> QueuedCommand.CancelTask(
            id = QueuedCommandId(id),
            enqueuedAtMillis = enqueuedAtMillis,
            attempts = attempts,
            taskId = payload.getString("taskId"),
        )
        else -> error("Unknown queued command kind: $kind")
    }
}

private fun QueuedCommand.toRpc(): Pair<String, String> =
    when (this) {
        is QueuedCommand.SendMessage -> "chat.send" to JSONObject()
            .put("conversationId", conversationId)
            .put("content", text)
            .toString()
        is QueuedCommand.StartWorkshopTask -> "agent.start" to JSONObject()
            .put("title", title)
            .put("prompt", prompt)
            .toString()
        is QueuedCommand.CancelTask -> "agent.cancel" to JSONObject()
            .put("taskId", taskId)
            .toString()
    }
