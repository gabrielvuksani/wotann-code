/*
 * OkHttpRpcClient.kt — V9 FT.3.3 concrete RPC client backed by OkHttp.
 *
 * WHAT: Production implementation of [RpcClient]. Speaks JSON-RPC 2.0
 *   over an OkHttp WebSocket against the desktop WOTANN bridge.
 *
 * WHY: Phone↔Desktop bridge needs:
 *     - low-latency duplex framing (WebSocket)
 *     - multiplexed in-flight calls (single socket, many request ids)
 *     - server-pushed event streams (chat.send streams chunks back)
 *     - cert pinning (the desktop's self-signed cert)
 *     - exp-backoff reconnect on transient failure
 *   OkHttp gives us all five primitives. We layer the RPC envelope on
 *   top.
 *
 * WHERE: Provided by Hilt's AppModule in production builds. Tests use
 *   StubRpcClient or a fake driven by MockWebServer.
 *
 * HOW:
 *   - One OkHttp WebSocket per BridgeConfig
 *   - Per-call CompletableDeferred<String> in pendingRequests, keyed
 *     by request id (monotonically increasing AtomicInteger)
 *   - Per-method Flow channels in subscriptions for streaming events
 *   - Reconnect with exponential backoff (1s, 2s, 4s … cap 60s)
 *   - Cert pinning configured via OkHttp's CertificatePinner when
 *     pinnedCertSha256 is set
 *   - Auth token threaded into every non-exempt request (mirrors iOS
 *     bootstrap-exempt list)
 *
 * QB#6 (honest fallback): connection errors surface as state
 * transitions to [BridgeConnectionState.Reconnecting] or `.Failed`.
 * RPC errors throw [RpcError]. No silent retries beyond the
 * exponential backoff.
 */
package com.wotann.android.data.network

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.CertificatePinner
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min
import kotlin.math.pow

/**
 * Production implementation of [RpcClient]. Thread-safe.
 *
 * @param defaultTimeoutMillis Per-call timeout. Mirrors the iOS 30s
 *   default at ios/WOTANN/Networking/RPCClient.swift:149.
 */
class OkHttpRpcClient(
    private val httpClient: OkHttpClient = defaultClient(),
    private val defaultTimeoutMillis: Long = 30_000L,
) : RpcClient {

    // ── State ────────────────────────────────────────────────────────

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val connectionState = MutableStateFlow(BridgeConnectionState.Disconnected)
    private val nextId = AtomicInteger(1)

    // Per-id pending request map. Threadsafe; touched from socket
    // listener (any thread) and call-site coroutines.
    private val pendingRequests = ConcurrentHashMap<Int, CompletableDeferred<String>>()

    // Per-method subscription buffer. SharedFlow with replay=0 so
    // subscribers only see events emitted after they subscribe.
    private val subscriptionEvents = MutableSharedFlow<EventEnvelope>(
        replay = 0,
        extraBufferCapacity = 64,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    @Volatile private var webSocket: WebSocket? = null
    @Volatile private var currentConfig: BridgeConfig? = null
    @Volatile private var reconnectJob: Job? = null
    @Volatile private var manualDisconnect: Boolean = false

    /**
     * Session auth token (set after `auth.handshake` succeeds).
     * Mirrors RPCClient.swift:27. Threaded into every non-exempt
     * request so the desktop's CompanionServer can validate the
     * session. Volatile because it's read on the call coroutine and
     * written on the auth-handshake completion.
     */
    @Volatile override var authToken: String? = null

    // ── Public API ───────────────────────────────────────────────────

    override fun observeConnectionState(): Flow<BridgeConnectionState> =
        connectionState.asStateFlow()

    override suspend fun connect(config: BridgeConfig) {
        manualDisconnect = false
        currentConfig = config
        // Rehydrate the session token from a persisted pairing so a
        // relaunched app stays authorized without re-pairing (mirrors
        // the iOS connect path). A tokenless bootstrap connect — used by
        // PairingHandshake BEFORE pair.local mints the token — must NOT
        // wipe an already-live token, so only adopt a non-null one.
        config.authToken?.let { authToken = it }
        // Cancel any inflight reconnect attempts; we're starting fresh.
        reconnectJob?.cancel()
        reconnectJob = null
        openSocket(config)
        // Wait until we reach a terminal state or timeout — caller
        // can rely on connect() returning only when the socket is
        // either healthy or definitively failed.
        val terminal = withTimeoutOrNull(defaultTimeoutMillis) {
            connectionState.first { state ->
                state == BridgeConnectionState.Connected ||
                    state == BridgeConnectionState.Failed
            }
        }
        if (terminal == BridgeConnectionState.Failed) {
            throw RpcError(
                code = -32001,
                message = "Bridge connection failed: ${config.websocketUrl}",
                data = null,
            )
        }
        if (terminal == null) {
            throw RpcError(
                code = -32002,
                message = "Bridge connection timed out after ${defaultTimeoutMillis}ms",
                data = null,
            )
        }
    }

    override suspend fun call(method: String, paramsJson: String): String {
        val id = nextId.getAndIncrement()
        val pending = CompletableDeferred<String>()
        pendingRequests[id] = pending

        val params = augmentParamsWithAuthToken(method, paramsJson)
        val envelope = buildString {
            append("{\"jsonrpc\":\"2.0\",\"id\":")
            append(id)
            append(",\"method\":")
            append(JSONObject.quote(method))
            append(",\"params\":")
            append(params)
            append('}')
        }

        val sock = webSocket
            ?: run {
                pendingRequests.remove(id)
                throw RpcError(
                    code = -32003,
                    message = "Bridge not connected — call connect() first",
                    data = null,
                )
            }
        if (!sock.send(envelope)) {
            pendingRequests.remove(id)
            throw IOException("OkHttp WebSocket.send returned false for method=$method")
        }
        return try {
            withTimeoutOrNull(defaultTimeoutMillis) { pending.await() }
                ?: run {
                    pendingRequests.remove(id)
                    throw RpcError(
                        code = -32002,
                        message = "RPC call timed out: $method (${defaultTimeoutMillis}ms)",
                        data = null,
                    )
                }
        } finally {
            pendingRequests.remove(id)
        }
    }

    override fun subscribe(method: String, paramsJson: String): Flow<String> = callbackFlow {
        val params = augmentParamsWithAuthToken(method, paramsJson)
        // Tell the server we want to subscribe.
        val envelope = "{\"jsonrpc\":\"2.0\",\"method\":${JSONObject.quote(method)},\"params\":$params}"
        webSocket?.send(envelope) ?: run {
            close(
                RpcError(
                    code = -32003,
                    message = "Bridge not connected — call connect() first",
                    data = null,
                ),
            )
            return@callbackFlow
        }
        // Filter the shared event flow to this method's events.
        val collector = scope.launch {
            subscriptionEvents.collect { event ->
                if (event.method == method) {
                    trySend(event.params)
                }
            }
        }
        awaitClose { collector.cancel() }
    }

    override suspend fun disconnect() {
        manualDisconnect = true
        reconnectJob?.cancel()
        reconnectJob = null
        val sock = webSocket
        webSocket = null
        sock?.close(1000, "client disconnect")
        // Drain any pending requests so callers see a clean failure.
        val snapshot = pendingRequests.toMap()
        pendingRequests.clear()
        snapshot.forEach { (_, deferred) ->
            deferred.completeExceptionally(
                RpcError(code = -32004, message = "Disconnected", data = null),
            )
        }
        connectionState.value = BridgeConnectionState.Disconnected
    }

    // ── Internals ────────────────────────────────────────────────────

    private fun augmentParamsWithAuthToken(method: String, paramsJson: String): String {
        // Skip injection for bootstrap-exempt methods (mirrors iOS:151-158).
        if (method in BOOTSTRAP_EXEMPT) return paramsJson
        val token = authToken ?: return paramsJson
        // Parse only when we have a token. Most calls take the path
        // above and pay no JSON cost.
        return try {
            val obj = JSONObject(paramsJson)
            if (!obj.has("authToken")) obj.put("authToken", token)
            obj.toString()
        } catch (_: Throwable) {
            // params wasn't an object; surface unchanged. The server
            // will reject if auth is required.
            paramsJson
        }
    }

    private fun openSocket(config: BridgeConfig) {
        connectionState.value = BridgeConnectionState.Connecting
        val builder = Request.Builder().url(config.websocketUrl)
        val client = if (config.pinnedCertSha256 != null) {
            // Use java.net.URI to extract the host from the ws:// /
            // wss:// URL; OkHttp's HttpUrl.parse only accepts
            // http/https. The host is what CertificatePinner pins.
            val host = try {
                java.net.URI(config.websocketUrl).host ?: config.websocketUrl
            } catch (_: Throwable) {
                config.websocketUrl
            }
            httpClient.newBuilder()
                .certificatePinner(
                    CertificatePinner.Builder()
                        .add(host, "sha256/${config.pinnedCertSha256}")
                        .build(),
                )
                .build()
        } else {
            httpClient
        }
        val ws = client.newWebSocket(builder.build(), Listener())
        webSocket = ws
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            connectionState.value = BridgeConnectionState.Connected
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            handleIncoming(text)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            handleIncoming(bytes.utf8())
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(code, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            this@OkHttpRpcClient.webSocket = null
            if (!manualDisconnect) {
                scheduleReconnect()
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            this@OkHttpRpcClient.webSocket = null
            // 401/403 — pairing token rejected. Don't loop forever.
            val code = response?.code() ?: 0
            if (code == HttpURLConnection.HTTP_UNAUTHORIZED || code == HttpURLConnection.HTTP_FORBIDDEN) {
                connectionState.value = BridgeConnectionState.Failed
                failAllPending(
                    RpcError(
                        code = -32005,
                        message = "Bridge auth rejected (HTTP $code): ${t.message ?: "unknown"}",
                        data = null,
                    ),
                )
                return
            }
            if (!manualDisconnect) {
                scheduleReconnect()
            }
        }
    }

    private fun scheduleReconnect() {
        val cfg = currentConfig ?: return
        connectionState.value = BridgeConnectionState.Reconnecting
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            var attempt = 0
            while (!manualDisconnect && webSocket == null) {
                // Exponential backoff: 1s, 2s, 4s … cap 60s. Matches
                // the documented contract in RpcClient.kt:73.
                val delayMs = min(60_000L, 1000L * 2.0.pow(attempt.toDouble()).toLong())
                delay(delayMs)
                attempt += 1
                try {
                    openSocket(cfg)
                } catch (e: Throwable) {
                    // openSocket itself rarely throws; OkHttp surfaces
                    // failure async via onFailure. Keep looping.
                    if (attempt > 10) {
                        connectionState.value = BridgeConnectionState.Failed
                        failAllPending(
                            RpcError(
                                code = -32006,
                                message = "Reconnect exhausted after $attempt attempts: ${e.message}",
                                data = null,
                            ),
                        )
                        return@launch
                    }
                }
            }
        }
    }

    private fun failAllPending(error: RpcError) {
        val snapshot = pendingRequests.toMap()
        pendingRequests.clear()
        snapshot.forEach { (_, deferred) -> deferred.completeExceptionally(error) }
    }

    private fun handleIncoming(text: String) {
        val obj = try {
            JSONObject(text)
        } catch (_: Throwable) {
            // Malformed frame; ignore.
            return
        }
        // Response path: object has an `id`.
        if (obj.has("id") && !obj.isNull("id")) {
            val id = obj.optInt("id", -1)
            if (id < 0) return
            val deferred = pendingRequests.remove(id) ?: return
            if (obj.has("error") && !obj.isNull("error")) {
                val err = obj.optJSONObject("error")
                deferred.completeExceptionally(
                    RpcError(
                        code = err?.optInt("code") ?: -32000,
                        message = err?.optString("message") ?: "RPC error",
                        data = err?.opt("data")?.toString(),
                    ),
                )
            } else {
                // Result may be any JSON value — pass as-is for the
                // caller to decode with their typed adapter.
                val result = obj.opt("result")
                deferred.complete(result?.toString() ?: "null")
            }
            return
        }
        // Event path: object has `method` but no `id`.
        if (obj.has("method")) {
            val method = obj.optString("method", "")
            val params = obj.opt("params")?.toString() ?: "null"
            scope.launch {
                subscriptionEvents.emit(EventEnvelope(method = method, params = params))
            }
        }
    }

    /** Internal SharedFlow envelope so we can demux by method. */
    private data class EventEnvelope(val method: String, val params: String)

    companion object {
        /** Methods that run before the auth.handshake completes. Mirrors iOS:151-158. */
        private val BOOTSTRAP_EXEMPT = setOf(
            "pair",
            "pair.offer",
            "pair.local",
            "security.keyExchange",
            "ping",
            "auth.handshake",
        )

        /** Default OkHttp client tuned for bridge use. */
        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS) // 0 = no read timeout (WebSocket idles forever)
            .pingInterval(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}
