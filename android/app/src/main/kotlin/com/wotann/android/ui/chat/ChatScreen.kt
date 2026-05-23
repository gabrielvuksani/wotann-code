/*
 * ChatScreen.kt — V9 FT.3.3 Chat tab.
 *
 * WHAT: The Chat surface — message list, input bar, and an error
 *   snackbar driven by [ChatViewModel].
 *
 * WHY: V9 §FT.3.3 declares Chat as the most-used surface in the
 *   WOTANN Android app. The iOS app's `ChatView.swift` is the
 *   reference implementation; this port mirrors its surface 1:1
 *   for the core send/receive flow.
 *
 * WHERE: Composed by MainShell when the user selects the Home or
 *   Chat tab.
 *
 * HOW:
 *   - Hoist [ChatViewModel] via `hiltViewModel()`
 *   - Render the messages list in a `LazyColumn`
 *   - Sticky input bar with TextField + Send button
 *   - On submit, call `viewModel.send(text)` and reset the field
 *   - On error, surface via SnackbarHost
 *
 * QB#6 honest fallback: every error from the bridge surfaces here
 * as a snackbar with the explicit error text — no silent retries,
 * no fake "delivered" indicators.
 */
package com.wotann.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Send
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.wotann.android.data.db.MessageEntity
import com.wotann.android.data.network.BridgeConnectionState
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    initialPrompt: String? = null,
    viewModel: ChatViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val coroutineScope = rememberCoroutineScope()

    // QB#6 — surface errors as snackbars, with explicit error text.
    LaunchedEffect(state.error) {
        val err = state.error ?: return@LaunchedEffect
        coroutineScope.launch {
            snackbarHostState.showSnackbar(err)
            viewModel.acknowledgeError()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Chat")
                        Text(
                            text = connectionLabel(state.connection),
                            style = MaterialTheme.typography.labelSmall,
                            color = connectionColor(state.connection),
                        )
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            MessagesList(
                messages = state.messages,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            )
            ChatInputBar(
                initialPrompt = initialPrompt,
                enabled = !state.isSending,
                showProgress = state.isSending,
                onSend = viewModel::send,
            )
        }
    }
}

@Composable
private fun MessagesList(
    messages: List<MessageEntity>,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }
    LazyColumn(
        state = listState,
        modifier = modifier.padding(horizontal = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 12.dp),
    ) {
        items(messages, key = { it.id }) { message ->
            MessageBubble(message)
        }
    }
}

@Composable
private fun MessageBubble(message: MessageEntity) {
    val isUser = message.role == "user"
    val alignment = if (isUser) Alignment.End else Alignment.Start
    val bg = if (isUser) MaterialTheme.colorScheme.primaryContainer
    else MaterialTheme.colorScheme.surfaceVariant
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = alignment,
    ) {
        Box(
            modifier = Modifier
                .widthIn(max = 320.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(bg)
                .padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            Text(
                text = message.content,
                color = MaterialTheme.colorScheme.onSurface,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun ChatInputBar(
    initialPrompt: String?,
    enabled: Boolean,
    showProgress: Boolean,
    onSend: (String) -> Unit,
) {
    var text by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(initialPrompt) {
        if (!initialPrompt.isNullOrBlank() && text.isBlank()) {
            text = initialPrompt
        }
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it },
            modifier = Modifier.weight(1f),
            enabled = enabled,
            placeholder = { Text("Message…") },
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.Sentences,
                imeAction = ImeAction.Send,
            ),
            singleLine = false,
        )
        if (showProgress) {
            CircularProgressIndicator(modifier = Modifier.size(24.dp))
        } else {
            IconButton(
                onClick = {
                    val payload = text.trim()
                    if (payload.isNotEmpty()) {
                        onSend(payload)
                        text = ""
                    }
                },
                enabled = enabled && text.isNotBlank(),
            ) {
                Icon(Icons.Filled.Send, contentDescription = "Send")
            }
        }
    }
}

private fun connectionLabel(state: BridgeConnectionState): String = when (state) {
    BridgeConnectionState.Disconnected -> "Not connected"
    BridgeConnectionState.Connecting -> "Connecting…"
    BridgeConnectionState.Connected -> "Connected"
    BridgeConnectionState.Reconnecting -> "Reconnecting…"
    BridgeConnectionState.Failed -> "Connection failed"
}

@Composable
private fun connectionColor(state: BridgeConnectionState): androidx.compose.ui.graphics.Color = when (state) {
    BridgeConnectionState.Connected -> MaterialTheme.colorScheme.primary
    BridgeConnectionState.Failed -> MaterialTheme.colorScheme.error
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}
