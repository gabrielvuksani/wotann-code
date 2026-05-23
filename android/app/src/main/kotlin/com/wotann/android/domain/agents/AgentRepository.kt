package com.wotann.android.domain.agents

import com.wotann.android.data.network.RpcClient
import com.wotann.android.domain.offline.OfflineQueue
import com.wotann.android.domain.offline.QueuedCommand
import com.wotann.android.domain.offline.QueuedCommandId
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.util.UUID

/**
 * Identifier for a single agent task. ULID-formatted (sortable by
 * creation time). Generated on the desktop and synced to the phone.
 */
@JvmInline
value class AgentTaskId(val value: String)

/**
 * The ladder rung the agent picked for this task. Maps 1:1 to the
 * desktop's provider-ladder rungs.
 */
enum class ProviderRung {
    Free,         // Gemma / Ollama / local
    Bargain,      // Cost-optimised cloud
    Workhorse,    // Default cloud (Sonnet, Haiku, mini-class)
    Frontier,     // Top of the line (Opus, GPT-4 class)
    Thinking,     // Extended thinking modes
}

/**
 * Immutable snapshot of an agent task. Returned by `getStatus()` and
 * emitted on the events Flow.
 */
data class AgentTask(
    val id: AgentTaskId,
    val title: String,
    val status: AgentRunStatus,
    val rung: ProviderRung,
    val startedAtMillis: Long,
    val completedAtMillis: Long?,
    val tokensIn: Long,
    val tokensOut: Long,
    val costUsd: Double,
)

/**
 * Lifecycle state of an agent run.
 */
enum class AgentRunStatus {
    Pending,      // Queued, not yet started
    Running,      // Actively iterating
    AwaitingUser, // Paused for user input / approval
    Completed,    // Finished successfully
    Failed,       // Errored out
    Cancelled,    // User-cancelled
}

/**
 * Streaming event from the agent. Used by the live-update UI to
 * render intermediate steps (tool calls, thoughts) in real time.
 */
sealed interface AgentEvent {
    val taskId: AgentTaskId
    val timestampMillis: Long

    data class TextChunk(
        override val taskId: AgentTaskId,
        override val timestampMillis: Long,
        val text: String,
    ) : AgentEvent

    data class ToolCall(
        override val taskId: AgentTaskId,
        override val timestampMillis: Long,
        val toolName: String,
        val argumentsJson: String,
    ) : AgentEvent

    data class ToolResult(
        override val taskId: AgentTaskId,
        override val timestampMillis: Long,
        val toolName: String,
        val outputSnippet: String,
    ) : AgentEvent

    data class StatusChanged(
        override val taskId: AgentTaskId,
        override val timestampMillis: Long,
        val newStatus: AgentRunStatus,
    ) : AgentEvent
}

interface AgentRepository {
    /**
     * Stream of all known tasks, in reverse-chronological order.
     * Emits the current snapshot eagerly, then per-task updates.
     */
    fun observeTasks(): Flow<List<AgentTask>>

    /**
     * Stream of events for a single task. Useful for the Chat surface
     * to render streaming tokens.
     */
    fun observeEvents(taskId: AgentTaskId): Flow<AgentEvent>

    /**
     * Kick off a new agent task. Returns the new task's id once the
     * desktop engine has accepted the request.
     */
    suspend fun startTask(title: String, prompt: String, rung: ProviderRung?): AgentTaskId

    /**
     * Cancel an in-flight task. Best-effort — the engine may have
     * already completed by the time the cancel reaches it.
     */
    suspend fun cancelTask(taskId: AgentTaskId)

    /**
     * Retry a failed task with the same prompt. Returns a new
     * AgentTaskId — the failed task is preserved as history.
     */
    suspend fun retryTask(taskId: AgentTaskId): AgentTaskId
}

class BridgeAgentRepository(
    private val rpcClient: RpcClient,
    private val offlineQueue: OfflineQueue,
) : AgentRepository {
    private val tasks = MutableStateFlow<List<AgentTask>>(emptyList())
    private val events = MutableSharedFlow<AgentEvent>(extraBufferCapacity = 64)

    override fun observeTasks(): Flow<List<AgentTask>> = tasks.asStateFlow()

    override fun observeEvents(taskId: AgentTaskId): Flow<AgentEvent> = events.asSharedFlow()

    override suspend fun startTask(title: String, prompt: String, rung: ProviderRung?): AgentTaskId {
        val now = System.currentTimeMillis()
        val localId = AgentTaskId(UUID.randomUUID().toString())
        val task = AgentTask(
            id = localId,
            title = title.ifBlank { "Untitled task" },
            status = AgentRunStatus.Pending,
            rung = rung ?: ProviderRung.Workhorse,
            startedAtMillis = now,
            completedAtMillis = null,
            tokensIn = 0,
            tokensOut = 0,
            costUsd = 0.0,
        )
        tasks.value = listOf(task) + tasks.value
        val params = JSONObject()
            .put("title", task.title)
            .put("prompt", prompt)
            .put("rung", task.rung.name.lowercase())
            .put("clientTaskId", localId.value)
            .toString()
        return try {
            val result = rpcClient.call("agent.start", params)
            val remoteId = parseTaskId(result) ?: localId
            replaceTask(localId, task.copy(id = remoteId, status = AgentRunStatus.Running))
            events.tryEmit(
                AgentEvent.StatusChanged(remoteId, System.currentTimeMillis(), AgentRunStatus.Running),
            )
            remoteId
        } catch (error: Throwable) {
            offlineQueue.enqueue(
                QueuedCommand.StartWorkshopTask(
                    id = QueuedCommandId(UUID.randomUUID().toString()),
                    enqueuedAtMillis = now,
                    attempts = 0,
                    title = task.title,
                    prompt = prompt,
                ),
            )
            replaceTask(localId, task.copy(status = AgentRunStatus.Pending))
            localId
        }
    }

    override suspend fun cancelTask(taskId: AgentTaskId) {
        val now = System.currentTimeMillis()
        try {
            rpcClient.call("agent.cancel", JSONObject().put("taskId", taskId.value).toString())
            updateStatus(taskId, AgentRunStatus.Cancelled)
        } catch (error: Throwable) {
            offlineQueue.enqueue(
                QueuedCommand.CancelTask(
                    id = QueuedCommandId(UUID.randomUUID().toString()),
                    enqueuedAtMillis = now,
                    attempts = 0,
                    taskId = taskId.value,
                ),
            )
            updateStatus(taskId, AgentRunStatus.Cancelled)
        }
    }

    override suspend fun retryTask(taskId: AgentTaskId): AgentTaskId {
        val original = tasks.value.firstOrNull { it.id == taskId }
        return startTask(original?.title ?: "Retried task", "Retry task ${taskId.value}", original?.rung)
    }

    private fun replaceTask(oldId: AgentTaskId, updated: AgentTask) {
        tasks.value = tasks.value.map { if (it.id == oldId) updated else it }
    }

    private fun updateStatus(taskId: AgentTaskId, status: AgentRunStatus) {
        val now = System.currentTimeMillis()
        tasks.value = tasks.value.map {
            if (it.id == taskId) {
                it.copy(
                    status = status,
                    completedAtMillis = if (status in terminalStatuses) now else it.completedAtMillis,
                )
            } else {
                it
            }
        }
        events.tryEmit(AgentEvent.StatusChanged(taskId, now, status))
    }
}

private val terminalStatuses = setOf(
    AgentRunStatus.Completed,
    AgentRunStatus.Failed,
    AgentRunStatus.Cancelled,
)

private fun parseTaskId(resultJson: String): AgentTaskId? =
    try {
        val trimmed = resultJson.trim()
        val value = if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
            JSONObject("{\"v\":$trimmed}").optString("v")
        } else {
            val obj = JSONObject(trimmed)
            obj.optString("taskId").ifEmpty { obj.optString("id") }
        }
        value.takeIf { it.isNotBlank() }?.let(::AgentTaskId)
    } catch (_: Throwable) {
        null
    }
