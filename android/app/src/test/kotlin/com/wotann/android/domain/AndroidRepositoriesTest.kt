package com.wotann.android.domain

import com.wotann.android.data.db.MessageEntity
import com.wotann.android.data.db.QueuedCommandDao
import com.wotann.android.data.db.QueuedCommandEntity
import com.wotann.android.data.db.SessionDao
import com.wotann.android.data.db.SessionEntity
import com.wotann.android.data.network.BridgeConfig
import com.wotann.android.data.network.BridgeConnectionState
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.network.RpcError
import com.wotann.android.domain.agents.AgentRepository
import com.wotann.android.domain.agents.AgentRunStatus
import com.wotann.android.domain.agents.BridgeAgentRepository
import com.wotann.android.domain.agents.ProviderRung
import com.wotann.android.domain.conversations.ConversationRepository
import com.wotann.android.domain.conversations.MessageRole
import com.wotann.android.domain.conversations.RoomConversationRepository
import com.wotann.android.domain.offline.OfflineQueue
import com.wotann.android.domain.offline.QueuedCommand
import com.wotann.android.domain.offline.RoomOfflineQueue
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidRepositoriesTest {
    @Test
    fun `offline queue drains successful commands in FIFO order`() = runBlocking {
        val dao = FakeQueuedCommandDao()
        val rpc = RecordingRpcClient()
        val queue = RoomOfflineQueue(dao, rpc)

        queue.enqueue(
            QueuedCommand.SendMessage(
                id = com.wotann.android.domain.offline.QueuedCommandId("m1"),
                enqueuedAtMillis = 1L,
                attempts = 0,
                conversationId = "c1",
                text = "hello",
            ),
        )
        queue.enqueue(
            QueuedCommand.StartWorkshopTask(
                id = com.wotann.android.domain.offline.QueuedCommandId("a1"),
                enqueuedAtMillis = 2L,
                attempts = 0,
                title = "Build",
                prompt = "ship it",
            ),
        )

        assertEquals(2, queue.observeQueueDepth().first())
        assertEquals(2, queue.drain())
        assertEquals(listOf("chat.send", "agent.start"), rpc.calls.map { it.first })
        assertEquals(0, queue.observeQueueDepth().first())
    }

    @Test
    fun `offline queue keeps failed command and increments attempts`() = runBlocking {
        val dao = FakeQueuedCommandDao()
        val rpc = RecordingRpcClient(failingMethods = setOf("chat.send"))
        val queue = RoomOfflineQueue(dao, rpc)

        queue.enqueue(
            QueuedCommand.SendMessage(
                id = com.wotann.android.domain.offline.QueuedCommandId("m1"),
                enqueuedAtMillis = 1L,
                attempts = 0,
                conversationId = "c1",
                text = "hello",
            ),
        )

        assertEquals(0, queue.drain())
        assertEquals(1, dao.all().single().attempts)
        assertEquals(1, queue.observeQueueDepth().first())
    }

    @Test
    fun `conversation repository persists user message and queues failed bridge send`() = runBlocking {
        val sessionDao = FakeSessionDao()
        val offlineQueue = RecordingOfflineQueue()
        val repository: ConversationRepository = RoomConversationRepository(
            sessionDao = sessionDao,
            rpcClient = RecordingRpcClient(failingMethods = setOf("chat.send")),
            offlineQueue = offlineQueue,
        )

        val conversationId = repository.createConversation("Android")
        repository.sendMessage(conversationId, "hello from phone")

        val messages = repository.observeMessages(conversationId).first()
        assertEquals(1, messages.size)
        assertEquals(MessageRole.User, messages.single().role)
        assertEquals("hello from phone", messages.single().content)
        assertTrue(offlineQueue.commands.single() is QueuedCommand.SendMessage)
    }

    @Test
    fun `agent repository uses bridge id on success`() = runBlocking {
        val repository: AgentRepository = BridgeAgentRepository(
            rpcClient = RecordingRpcClient(responses = mapOf("agent.start" to """{"taskId":"remote-1"}""")),
            offlineQueue = RecordingOfflineQueue(),
        )

        val id = repository.startTask("Build", "ship", ProviderRung.Workhorse)
        val task = repository.observeTasks().first().single()

        assertEquals("remote-1", id.value)
        assertEquals("remote-1", task.id.value)
        assertEquals(AgentRunStatus.Running, task.status)
    }

    @Test
    fun `agent repository queues start and cancel when bridge fails`() = runBlocking {
        val offlineQueue = RecordingOfflineQueue()
        val repository: AgentRepository = BridgeAgentRepository(
            rpcClient = RecordingRpcClient(failingMethods = setOf("agent.start", "agent.cancel")),
            offlineQueue = offlineQueue,
        )

        val id = repository.startTask("Build", "ship", ProviderRung.Workhorse)
        repository.cancelTask(id)

        assertEquals(AgentRunStatus.Cancelled, repository.observeTasks().first().single().status)
        assertTrue(offlineQueue.commands[0] is QueuedCommand.StartWorkshopTask)
        assertTrue(offlineQueue.commands[1] is QueuedCommand.CancelTask)
    }
}

private class RecordingRpcClient(
    private val responses: Map<String, String> = emptyMap(),
    private val failingMethods: Set<String> = emptySet(),
) : RpcClient {
    override var authToken: String? = null
    val calls = mutableListOf<Pair<String, String>>()

    override fun observeConnectionState(): Flow<BridgeConnectionState> =
        flowOf(BridgeConnectionState.Disconnected)

    override suspend fun connect(config: BridgeConfig) = Unit

    override suspend fun call(method: String, paramsJson: String): String {
        calls += method to paramsJson
        if (method in failingMethods) {
            throw RpcError(-32000, "bridge unavailable: $method", null)
        }
        return responses[method] ?: "{}"
    }

    override fun subscribe(method: String, paramsJson: String): Flow<String> = flowOf()

    override suspend fun disconnect() = Unit
}

private class RecordingOfflineQueue : OfflineQueue {
    val commands = mutableListOf<QueuedCommand>()
    private val depth = MutableStateFlow(0)

    override fun observeQueueDepth(): Flow<Int> = depth

    override suspend fun enqueue(command: QueuedCommand) {
        commands += command
        depth.value = commands.size
    }

    override suspend fun drain(): Int {
        val drained = commands.size
        commands.clear()
        depth.value = 0
        return drained
    }

    override suspend fun purge() {
        commands.clear()
        depth.value = 0
    }
}

private class FakeQueuedCommandDao : QueuedCommandDao {
    private val commands = mutableListOf<QueuedCommandEntity>()
    private val depth = MutableStateFlow(0)

    override fun observeAll(): Flow<List<QueuedCommandEntity>> = flowOf(commands.sortedBy { it.enqueuedAtMillis })

    override fun observeDepth(): Flow<Int> = depth

    override suspend fun all(): List<QueuedCommandEntity> = commands.sortedBy { it.enqueuedAtMillis }

    override suspend fun upsert(command: QueuedCommandEntity) {
        commands.removeAll { it.id == command.id }
        commands += command
        depth.value = commands.size
    }

    override suspend fun incrementAttempts(id: String) {
        val index = commands.indexOfFirst { it.id == id }
        if (index >= 0) {
            commands[index] = commands[index].copy(attempts = commands[index].attempts + 1)
        }
    }

    override suspend fun delete(id: String) {
        commands.removeAll { it.id == id }
        depth.value = commands.size
    }

    override suspend fun purge() {
        commands.clear()
        depth.value = 0
    }
}

private class FakeSessionDao : SessionDao {
    private val sessions = mutableListOf<SessionEntity>()
    private val messages = mutableListOf<MessageEntity>()
    private val sessionFlow = MutableStateFlow<List<SessionEntity>>(emptyList())
    private val messageFlows = mutableMapOf<String, MutableStateFlow<List<MessageEntity>>>()

    override fun observeAll(): Flow<List<SessionEntity>> = sessionFlow

    override suspend fun get(id: String): SessionEntity? = sessions.firstOrNull { it.id == id }

    override suspend fun upsert(session: SessionEntity) {
        sessions.removeAll { it.id == session.id }
        sessions += session
        sessionFlow.value = sessions.sortedWith(compareByDescending<SessionEntity> { it.isPinned }.thenByDescending { it.updatedAtMillis })
    }

    override suspend fun delete(id: String) {
        sessions.removeAll { it.id == id }
        sessionFlow.value = sessions
    }

    override suspend fun setPinned(id: String, pinned: Boolean) {
        val existing = sessions.firstOrNull { it.id == id } ?: return
        upsert(existing.copy(isPinned = pinned))
    }

    override fun observeMessages(sessionId: String): Flow<List<MessageEntity>> =
        messageFlows.getOrPut(sessionId) { MutableStateFlow(emptyList()) }

    override suspend fun upsertMessage(message: MessageEntity) {
        messages.removeAll { it.id == message.id }
        messages += message
        messageFlows.getOrPut(message.sessionId) { MutableStateFlow(emptyList()) }.value =
            messages.filter { it.sessionId == message.sessionId }.sortedBy { it.createdAtMillis }
    }

    override suspend fun deleteMessagesFor(sessionId: String) {
        messages.removeAll { it.sessionId == sessionId }
        messageFlows.getOrPut(sessionId) { MutableStateFlow(emptyList()) }.value = emptyList()
    }
}
