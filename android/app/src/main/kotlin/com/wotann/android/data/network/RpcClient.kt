/*
 * RpcClient.kt — V9 FT.3.3 desktop bridge client.
 *
 * WHAT: The transport-layer client that talks to the desktop WOTANN
 *   engine over WebSocket. Wraps OkHttp's WebSocket API with a
 *   JSON-RPC envelope (request id + method + params, response result +
 *   error, plus method-less events for streaming).
 *
 * WHY: V9 §FT.3.3 mandates that the Android app talks to the
 *   desktop bridge over a stable, encrypted WebSocket. OkHttp's
 *   WebSocket is the canonical Android implementation —
 *   battle-tested, fast, and shipped with TLS / cert pinning.
 *
 * WHERE: Constructed by Hilt's AppModule. Consumed by all repository
 *   implementations. Should NEVER be referenced directly from a
 *   Composable.
 *
 * HOW:
 *   - Public `interface RpcClient` defines the surface that the rest
 *     of the app depends on. Interfaces stay tight; the concrete class
 *     `OkHttpRpcClient` carries the full OkHttp wiring.
 *   - Concrete impl lives in OkHttpRpcClient.kt (sibling file).
 *   - `UnavailableRpcClient` is retained for tests / DI fallback. Production
 *     code wires through `OkHttpRpcClient`.
 *
 *   Wire shape (mirrors ios/WOTANN/Networking/RPCClient.swift):
 *     request:  { "jsonrpc": "2.0", "id": <int>, "method": <str>, "params": <obj> }
 *     response: { "jsonrpc": "2.0", "id": <int>, "result": <any> }
 *               { "jsonrpc": "2.0", "id": <int>, "error": { code, message, data? } }
 *     event:    { "jsonrpc": "2.0", "method": <str>, "params": <any> }   // no id
 */
package com.wotann.android.data.network

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

/**
 * Connection state for the bridge. Mirrors the iOS WebSocketClient.State
 * enum so cross-surface UI strings can stay aligned.
 */
enum class BridgeConnectionState {
    Disconnected,   // Not connected; not trying
    Connecting,     // Handshake in progress
    Connected,      // Healthy
    Reconnecting,   // Lost connection, trying to recover
    Failed,         // Permanent failure; user action required
}

/**
 * Configuration for the bridge connection. Loaded from the pairing
 * token at app start. `derivedKeyBase64` is the AEAD key for the
 * post-pairing encrypted channel (HKDF-derived from the ECDH shared
 * secret).
 */
data class BridgeConfig(
    val websocketUrl: String,        // wss://desktop:port/bridge
    val derivedKeyBase64: String,    // ECDH-derived per-pair key (HKDF-SHA256, 32 bytes)
    val pairingId: String,           // Identifies this phone↔desktop pair
    val pinnedCertSha256: String?,   // Optional cert pin (sha256/<base64>)
    // Session auth token minted by the daemon's pair.local handler
    // (companion-server.ts:1953). Persisted alongside the pairing so a
    // relaunched app stays authorized without re-pairing — mirrors iOS
    // keychain token persistence (ConnectionManager.swift:355/368
    // `storeAuthToken`). Nullable + defaulted so pre-token persisted
    // configs and existing call sites keep deserializing/compiling.
    val authToken: String? = null,
    // Server-issued session lifetime metadata. Stored with the token so
    // mobile can rotate proactively instead of discovering expiry only
    // after an RPC fails.
    val authTokenExpiresAt: String? = null,
    val authTokenRotationDueAt: String? = null,
)

/**
 * Generic RPC error surfaced to callers. Matches the JSON-RPC 2.0
 * `error` object shape:  { code, message, data? }.
 */
data class RpcError(
    val code: Int,
    override val message: String,
    val data: String?,
) : RuntimeException(message)

/**
 * Public RPC client interface. Implementations live in the same
 * package (`OkHttpRpcClient` for production, `UnavailableRpcClient` for
 * tests / DI fallback).
 *
 * Design notes:
 *   - `call` is suspend and returns the raw JSON `result` string so
 *     callers can decode with their own typed Moshi adapter. Mirrors
 *     the iOS `RPCClient.send(method:params:)` shape.
 *   - `subscribe` returns a Flow of raw JSON event payload strings.
 *     The Flow completes when the subscription ends (either side).
 *   - `connect` is idempotent — calling it twice with the same config
 *     is a no-op. Calling with a different config triggers a
 *     reconnect.
 */
interface RpcClient {

    /**
     * Session auth token. `null` until a pairing handshake mints one
     * (PairingHandshake sets it after a successful `pair.local`). Once
     * set, the transport threads it into every non-bootstrap-exempt
     * request so the desktop's CompanionServer accepts the session
     * (companion-server.ts AUTH_EXEMPT_METHODS). `connect()` rehydrates
     * it from a persisted [BridgeConfig.authToken] so a relaunched app
     * stays paired. Mirrors iOS `RPCClient.swift:27`.
     */
    var authToken: String?

    /** Stream of connection states for the UI status bar. */
    fun observeConnectionState(): Flow<BridgeConnectionState>

    /**
     * Open the connection. Returns once Connected or Failed. The
     * underlying connection then maintains itself with exponential
     * backoff reconnects.
     *
     * @throws RpcError on permanent failure (cert pinning mismatch,
     *   pairing token rejected). Transient network failures surface
     *   as state transitions, not exceptions.
     */
    suspend fun connect(config: BridgeConfig)

    /**
     * Send a one-shot request and await the response. Throws
     * [RpcError] on RPC-layer error and [java.io.IOException]
     * (typically [java.net.SocketTimeoutException]) on transport
     * failure.
     */
    suspend fun call(method: String, paramsJson: String): String

    /**
     * Subscribe to a server-pushed stream. The Flow completes when
     * the subscription ends (either side).
     */
    fun subscribe(method: String, paramsJson: String): Flow<String>

    /** Close the connection and clean up. Idempotent. */
    suspend fun disconnect()
}

/**
 * Failing client used by tests / DI when no bridge is configured.
 * Every call throws so production wiring errors surface immediately.
 */
class UnavailableRpcClient : RpcClient {
    override var authToken: String? = null

    override fun observeConnectionState(): Flow<BridgeConnectionState> = flow {
        emit(BridgeConnectionState.Disconnected)
    }

    override suspend fun connect(config: BridgeConfig) {
        throw RpcError(
            code = -32000,
            message = "RpcClient is unavailable. Wire OkHttpRpcClient in AppModule.",
            data = null,
        )
    }

    override suspend fun call(method: String, paramsJson: String): String {
        throw RpcError(
            code = -32000,
            message = "RpcClient is unavailable. method=$method",
            data = null,
        )
    }

    override fun subscribe(method: String, paramsJson: String): Flow<String> = flow {
        throw RpcError(
            code = -32000,
            message = "RpcClient is unavailable. method=$method",
            data = null,
        )
    }

    override suspend fun disconnect() {
        // No-op on the stub.
    }
}
