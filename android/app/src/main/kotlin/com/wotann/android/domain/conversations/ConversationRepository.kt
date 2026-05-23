package com.wotann.android.domain.conversations

import com.wotann.android.data.db.MessageEntity
import com.wotann.android.data.db.SessionDao
import com.wotann.android.data.db.SessionEntity
import com.wotann.android.data.network.RpcClient
import com.wotann.android.domain.offline.OfflineQueue
import com.wotann.android.domain.offline.QueuedCommand
import com.wotann.android.domain.offline.QueuedCommandId
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import org.json.JSONObject
import java.util.UUID

/**
 * Identifier for a conversation thread. ULID-shaped.
 */
@JvmInline
value class ConversationId(val value: String)

/**
 * Identifier for a single message within a conversation. ULID-shaped.
 */
@JvmInline
value class MessageId(val value: String)

/**
 * Author of a message.
 */
enum class MessageRole {
    User,
    Assistant,
    Tool,        // Tool call or tool result
    System,      // System prompt — typically hidden
}

/**
 * Immutable message record. Tool calls are encoded as Tool messages
 * with structured content; the Compose layer decodes the structure.
 */
data class Message(
    val id: MessageId,
    val conversationId: ConversationId,
    val role: MessageRole,
    val content: String,                  // Markdown for User/Assistant, JSON for Tool
    val createdAtMillis: Long,
    val tokensIn: Long,
    val tokensOut: Long,
    val costUsd: Double,
    val isStreaming: Boolean,             // True while the assistant is still streaming
)

/**
 * Conversation metadata snapshot.
 */
data class ConversationSummary(
    val id: ConversationId,
    val title: String,
    val lastMessagePreview: String,
    val lastUpdatedMillis: Long,
    val messageCount: Int,
    val totalCostUsd: Double,
    val isPinned: Boolean,
)

interface ConversationRepository {
    /**
     * All conversations, sorted by last-updated descending.
     */
    fun observeConversations(): Flow<List<ConversationSummary>>

    /**
     * All messages in a single conversation, in chronological order.
     */
    fun observeMessages(conversationId: ConversationId): Flow<List<Message>>

    /**
     * Create a new (empty) conversation. Returns the new id.
     */
    suspend fun createConversation(title: String): ConversationId

    /**
     * Append a user message and trigger an agent response. The
     * returned MessageId is for the user message; the assistant
     * reply will appear in the observe flow once the agent responds.
     */
    suspend fun sendMessage(
        conversationId: ConversationId,
        userText: String,
    ): MessageId

    /**
     * Pin / unpin a conversation. Pinned conversations sort to the
     * top of the list.
     */
    suspend fun setPinned(conversationId: ConversationId, isPinned: Boolean)

    /**
     * Delete a conversation. Soft-delete on local + bridge — the
     * desktop preserves history for compliance even when the phone
     * marks something deleted.
     */
    suspend fun deleteConversation(conversationId: ConversationId)
}

class RoomConversationRepository(
    private val sessionDao: SessionDao,
    private val rpcClient: RpcClient,
    private val offlineQueue: OfflineQueue,
) : ConversationRepository {
    override fun observeConversations(): Flow<List<ConversationSummary>> =
        sessionDao.observeAll().map { sessions ->
            sessions.map { session ->
                ConversationSummary(
                    id = ConversationId(session.id),
                    title = session.title,
                    lastMessagePreview = "${session.provider.ifBlank { "auto" }} · ${session.model}",
                    lastUpdatedMillis = session.updatedAtMillis,
                    messageCount = 0,
                    totalCostUsd = 0.0,
                    isPinned = session.isPinned,
                )
            }
        }

    override fun observeMessages(conversationId: ConversationId): Flow<List<Message>> =
        sessionDao.observeMessages(conversationId.value).map { messages -> messages.map { it.toDomain() } }

    override suspend fun createConversation(title: String): ConversationId {
        val now = System.currentTimeMillis()
        val id = ConversationId(UUID.randomUUID().toString())
        sessionDao.upsert(
            SessionEntity(
                id = id.value,
                title = title.ifBlank { "New chat" },
                createdAtMillis = now,
                updatedAtMillis = now,
                provider = "",
                model = "auto",
            ),
        )
        return id
    }

    override suspend fun sendMessage(conversationId: ConversationId, userText: String): MessageId {
        val now = System.currentTimeMillis()
        val messageId = MessageId(UUID.randomUUID().toString())
        sessionDao.upsertMessage(
            MessageEntity(
                id = messageId.value,
                sessionId = conversationId.value,
                role = "user",
                content = userText,
                createdAtMillis = now,
            ),
        )
        sessionDao.get(conversationId.value)?.let {
            sessionDao.upsert(it.copy(updatedAtMillis = now))
        }
        val params = JSONObject()
            .put("conversationId", conversationId.value)
            .put("content", userText)
            .toString()
        try {
            val result = rpcClient.call("chat.send", params)
            sessionDao.upsertMessage(
                MessageEntity(
                    id = UUID.randomUUID().toString(),
                    sessionId = conversationId.value,
                    role = "assistant",
                    content = extractReplyText(result),
                    createdAtMillis = System.currentTimeMillis(),
                ),
            )
        } catch (error: Throwable) {
            offlineQueue.enqueue(
                QueuedCommand.SendMessage(
                    id = QueuedCommandId(UUID.randomUUID().toString()),
                    enqueuedAtMillis = now,
                    attempts = 0,
                    conversationId = conversationId.value,
                    text = userText,
                ),
            )
        }
        return messageId
    }

    override suspend fun setPinned(conversationId: ConversationId, isPinned: Boolean) {
        sessionDao.setPinned(conversationId.value, isPinned)
    }

    override suspend fun deleteConversation(conversationId: ConversationId) {
        sessionDao.deleteMessagesFor(conversationId.value)
        sessionDao.delete(conversationId.value)
    }
}

private fun MessageEntity.toDomain(): Message =
    Message(
        id = MessageId(id),
        conversationId = ConversationId(sessionId),
        role = when (role.lowercase()) {
            "assistant" -> MessageRole.Assistant
            "tool" -> MessageRole.Tool
            "system" -> MessageRole.System
            else -> MessageRole.User
        },
        content = content,
        createdAtMillis = createdAtMillis,
        tokensIn = tokensIn,
        tokensOut = tokensOut,
        costUsd = costUsd,
        isStreaming = false,
    )

private fun extractReplyText(resultJson: String): String {
    val trimmed = resultJson.trim()
    if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
        return JSONObject("{\"v\":$trimmed}").optString("v", trimmed)
    }
    return try {
        val obj = JSONObject(trimmed)
        obj.optString("content")
            .ifEmpty { obj.optString("text") }
            .ifEmpty { obj.optString("reply") }
            .ifEmpty { trimmed }
    } catch (_: Throwable) {
        trimmed
    }
}
