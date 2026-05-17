/*
 * ChatViewModel.kt — V9 FT.3.3 Chat surface viewmodel.
 *
 * WHAT: ViewModel for [ChatScreen]. Owns the per-session UI state,
 *   dispatches `chat.send` RPCs to the desktop bridge, and writes
 *   the resulting messages to Room.
 *
 * WHY: V9 §FT.3.3 declares Chat as the most-used surface. The
 *   ViewModel exists so the Composable can stay pure (no
 *   side-effects in composition) and so the chat state survives
 *   process death via SavedStateHandle (TODO future).
 *
 * WHERE: Injected by Hilt into [ChatScreen] via `hiltViewModel()`.
 *
 * HOW:
 *   - Observes the active session's messages from Room as a Flow
 *   - Exposes a single [ChatUiState] StateFlow
 *   - `send(text)` writes the user message immediately, fires
 *     `chat.send` on the bridge, and appends the assistant reply
 *     when the response returns
 *
 * QB#6 honest fallback: when the bridge call fails, the error
 * message is surfaced via [ChatUiState.error] so the UI can show
 * a snackbar. We do NOT silently retry — that's the bridge's job
 * (exp-backoff reconnect).
 */
package com.wotann.android.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.wotann.android.data.db.MessageEntity
import com.wotann.android.data.db.SessionDao
import com.wotann.android.data.db.SessionEntity
import com.wotann.android.data.network.BridgeConnectionState
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.network.RpcError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.UUID
import javax.inject.Inject
import kotlinx.coroutines.ExperimentalCoroutinesApi

/**
 * UI state for the Chat surface. Immutable — `update` produces a new
 * instance per the Coding Style rule on mutation.
 */
data class ChatUiState(
    val activeSessionId: String? = null,
    val messages: List<MessageEntity> = emptyList(),
    val isSending: Boolean = false,
    val connection: BridgeConnectionState = BridgeConnectionState.Disconnected,
    val error: String? = null,
)

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class ChatViewModel @Inject constructor(
    private val rpcClient: RpcClient,
    private val sessionDao: SessionDao,
) : ViewModel() {

    private val activeSessionId = MutableStateFlow<String?>(null)
    private val isSending = MutableStateFlow(false)
    private val error = MutableStateFlow<String?>(null)

    private val messagesFlow = activeSessionId.flatMapLatest { id ->
        if (id == null) flowOf(emptyList()) else sessionDao.observeMessages(id)
    }

    val uiState: StateFlow<ChatUiState> = combine5(
        activeSessionId,
        messagesFlow,
        isSending,
        rpcClient.observeConnectionState(),
        error,
    ) { id, messages, sending, conn, err ->
        ChatUiState(
            activeSessionId = id,
            messages = messages,
            isSending = sending,
            connection = conn,
            error = err,
        )
    }.stateIn(
        viewModelScope,
        SharingStarted.WhileSubscribed(5_000L),
        ChatUiState(),
    )

    /**
     * Create a new session and make it active.
     */
    fun newSession(title: String = "New chat") {
        viewModelScope.launch {
            val id = UUID.randomUUID().toString()
            sessionDao.upsert(
                SessionEntity(
                    id = id,
                    title = title,
                    createdAtMillis = System.currentTimeMillis(),
                    updatedAtMillis = System.currentTimeMillis(),
                    provider = "",
                    model = "auto",
                    isPinned = false,
                ),
            )
            activeSessionId.value = id
        }
    }

    /**
     * Switch the visible session.
     */
    fun selectSession(id: String) {
        activeSessionId.value = id
    }

    /**
     * Send a user message. Appends the user turn locally, fires
     * `chat.send` on the bridge, then appends the assistant turn
     * when the response returns.
     *
     * @return Job for callers that want to await completion (tests).
     */
    fun send(text: String) {
        if (text.isBlank()) return
        val sessionId = activeSessionId.value ?: run {
            // No active session — auto-create one so the user's first
            // tap actually does something.
            newSession()
            return
        }
        viewModelScope.launch {
            val now = System.currentTimeMillis()
            val userMessage = MessageEntity(
                id = UUID.randomUUID().toString(),
                sessionId = sessionId,
                role = "user",
                content = text,
                createdAtMillis = now,
            )
            sessionDao.upsertMessage(userMessage)

            isSending.value = true
            error.value = null
            try {
                val params = buildString {
                    append('{')
                    append("\"conversationId\":")
                    append(JSONObject.quote(sessionId))
                    append(",\"content\":")
                    append(JSONObject.quote(text))
                    append('}')
                }
                val resultJson = rpcClient.call("chat.send", params)
                // The daemon may return either a plain string result
                // (legacy shape) or an object with a `content` /
                // `text` field. Try both.
                val replyText = extractReplyText(resultJson)
                val assistantMessage = MessageEntity(
                    id = UUID.randomUUID().toString(),
                    sessionId = sessionId,
                    role = "assistant",
                    content = replyText,
                    createdAtMillis = System.currentTimeMillis(),
                )
                sessionDao.upsertMessage(assistantMessage)
                // Touch session updatedAt so it sorts to the top.
                sessionDao.get(sessionId)?.let { session ->
                    sessionDao.upsert(session.copy(updatedAtMillis = System.currentTimeMillis()))
                }
            } catch (e: RpcError) {
                error.value = "Send failed: ${e.message}"
            } catch (e: Throwable) {
                error.value = "Send failed: ${e.message ?: e::class.java.simpleName}"
            } finally {
                isSending.value = false
            }
        }
    }

    /**
     * Dismiss the current error banner.
     */
    fun acknowledgeError() {
        error.value = null
    }

    /**
     * Parse the daemon's `chat.send` response into displayable text.
     * Handles three shapes:
     *   1. JSON string  → return as-is (legacy)
     *   2. Object with `content` field
     *   3. Object with `text` field (some adapters)
     */
    private fun extractReplyText(resultJson: String): String {
        // Bare string?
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
}

/**
 * Combine helper for 5 Flows. The stdlib only ships `combine` for
 * up to 5 sources but typed signatures get noisy; this helper keeps
 * the ViewModel readable. Internal — not exposed to other ViewModels.
 */
private fun <T1, T2, T3, T4, T5, R> combine5(
    f1: kotlinx.coroutines.flow.Flow<T1>,
    f2: kotlinx.coroutines.flow.Flow<T2>,
    f3: kotlinx.coroutines.flow.Flow<T3>,
    f4: kotlinx.coroutines.flow.Flow<T4>,
    f5: kotlinx.coroutines.flow.Flow<T5>,
    transform: suspend (T1, T2, T3, T4, T5) -> R,
): kotlinx.coroutines.flow.Flow<R> =
    kotlinx.coroutines.flow.combine(f1, f2, f3, f4, f5, transform)
