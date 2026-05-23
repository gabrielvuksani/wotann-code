/*
 * PairingHandshake.kt — framework-free Android↔desktop pairing protocol.
 *
 * WHAT: The pure-Kotlin orchestration of the desktop pairing handshake,
 *   extracted out of [PairingViewModel] so the wire contract is
 *   unit-testable on a plain JVM (this module's unit-test environment
 *   has no Android SDK / Robolectric — see OkHttpRpcClientTest.kt:22).
 *
 * WHY: Android pairing was DEAD. The daemon's `pair.local` was
 *   security-hardened (companion-server.ts:1904-1969, "SB-1"): it no
 *   longer does a single-call key exchange. The current contract —
 *   verified against the iOS reference (ios/WOTANN/Networking/
 *   ConnectionManager.swift:326-399 + :726-799) — is THREE steps:
 *
 *     1. pair.offer            → { requestId, pin }   (LAN bootstrap;
 *                                  rate-limited, one-time, 5-min expiry —
 *                                  this is the daemon's local-pair
 *                                  security model, NOT a human PIN, so
 *                                  no PIN-entry UI is required)
 *     2. pair.local            { requestId, pin, deviceName, deviceId }
 *                              → { success, sessionId, authToken }
 *     3. security.keyExchange  { publicKey, deviceId }
 *                              → { success, publicKey|serverPublicKey }
 *                                 (best-effort ECDH; the daemon returns
 *                                  unencryptedAllowed:true on failure and
 *                                  iOS continues over plaintext — we do
 *                                  the same: pairing must NOT fail just
 *                                  because encrypted framing didn't come
 *                                  up).
 *
 *   The old Android code sent pair.local{clientPublicKey} expecting
 *   {serverPublicKey} — a protocol that no longer exists — so every
 *   pairing attempt got -32602 invalid_params.
 *
 * WHERE: Driven by [PairingViewModel]; consumes the [RpcClient]
 *   transport (which threads the minted authToken into every
 *   non-bootstrap-exempt call thereafter).
 *
 * QB#6 honest fallback: a missing requestId/pin, a non-success
 * pair.local, or a missing authToken FAIL CLOSED with the real server
 * error. Only the ECDH step is best-effort, exactly mirroring iOS.
 */
package com.wotann.android.ui.pairing

import com.wotann.android.data.network.BridgeConfig
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.security.ECDHManager
import com.wotann.android.data.security.KeychainManager
import org.json.JSONObject

/** Outcome of a successful handshake. */
data class PairingOutcome(
    /** Stable local label for this phone↔desktop pair. */
    val pairingId: String,
    /** True iff `security.keyExchange` succeeded and an encrypted
     *  channel key was derived; false means paired-but-plaintext
     *  (still a fully usable pairing — mirrors iOS). */
    val encrypted: Boolean,
)

/**
 * Stateless per-run orchestrator. Inject the transport + crypto + the
 * base64 codec (production passes `android.util.Base64`; tests pass
 * `java.util.Base64`) so this core carries zero `android.*` imports and
 * runs under plain JUnit.
 */
class PairingHandshake(
    private val rpcClient: RpcClient,
    private val ecdh: ECDHManager,
    private val keychain: KeychainManager,
    private val base64Encode: (ByteArray) -> String,
    private val base64Decode: (String) -> ByteArray,
    private val deviceName: String,
) {
    /**
     * Run the full handshake against the desktop at [url].
     *
     * @param pairingIdHint optional stable label from NSD discovery; if
     *   blank the device id is used (the daemon keys sessions by
     *   deviceId regardless — this is only the local storage label).
     * @param onStatus optional progress sink for the UI (stage labels).
     * @throws IllegalStateException with the real server error on any
     *   non-best-effort step (QB#6 — no silent success).
     */
    suspend fun run(
        url: String,
        pairingIdHint: String?,
        onStatus: (String) -> Unit = {},
    ): PairingOutcome {
        // Ephemeral P-256 keypair up front — needed for step 3.
        onStatus("Generating ephemeral key…")
        val ourPublicKey = ecdh.generateEphemeralKeypair()

        // Stable per-install identity. The daemon's device roster is
        // keyed by this (companion-server.ts upsertDeviceSession), so it
        // must outlive unpair/re-pair.
        val deviceId = keychain.getOrCreateDeviceId()

        // Tokenless bootstrap connect. pair.offer/pair.local/
        // security.keyExchange are all BOOTSTRAP_EXEMPT, so no token is
        // needed yet; clearing it first guarantees the exempt path.
        onStatus("Connecting to $url…")
        rpcClient.authToken = null
        rpcClient.connect(
            BridgeConfig(
                websocketUrl = url,
                derivedKeyBase64 = "",
                pairingId = pairingIdHint ?: "",
                pinnedCertSha256 = null,
                authToken = null,
            ),
        )

        // 1. pair.offer -> fresh { requestId, pin, nonce } (one-time, 5-min).
        onStatus("Requesting pairing offer…")
        val offerJson = rpcClient.call("pair.offer", "{}")
        val offer = JSONObject(offerJson)
        val requestId = offer.optString("requestId")
        val pin = offer.optString("pin")
        val nonce = offer.optString("nonce")
        if (requestId.isEmpty() || pin.isEmpty() || nonce.isEmpty()) {
            throw IllegalStateException(
                "pair.offer returned no requestId/pin/nonce (got: $offerJson)",
            )
        }

        // 2. pair.local PIN auth → { success, sessionId, authToken }.
        onStatus("Verifying pairing…")
        val pairParams = JSONObject()
            .put("requestId", requestId)
            .put("pin", pin)
            .put("nonce", nonce)
            .put("deviceName", deviceName)
            .put("deviceId", deviceId)
            .toString()
        val pairJson = rpcClient.call("pair.local", pairParams)
        val pairResult = JSONObject(pairJson)
        if (!pairResult.optBoolean("success", false)) {
            throw IllegalStateException(
                "pair.local rejected: ${pairResult.optString("error", pairJson)}",
            )
        }
        val authToken = pairResult.optString("authToken")
        val authTokenExpiresAt = pairResult.optString("authTokenExpiresAt").takeIf { it.isNotEmpty() }
        val authTokenRotationDueAt = pairResult.optString("authTokenRotationDueAt").takeIf { it.isNotEmpty() }
        if (authToken.isEmpty()) {
            throw IllegalStateException(
                "pair.local succeeded but returned no authToken (got: $pairJson)",
            )
        }
        // Authorize every subsequent non-exempt call.
        rpcClient.authToken = authToken

        // 3. security.keyExchange — best-effort ECDH (mirrors iOS
        //    ConnectionManager.swift:726-799: on any failure the daemon
        //    permits plaintext (unencryptedAllowed) and iOS continues;
        //    pairing has ALREADY succeeded — do not throw here).
        onStatus("Exchanging keys…")
        var derivedKeyBase64 = ""
        var encrypted = false
        try {
            val keyExchangeParams = JSONObject()
                .put("publicKey", base64Encode(ourPublicKey))
                .put("deviceId", deviceId)
                .toString()
            val keyExchangeJson = rpcClient.call("security.keyExchange", keyExchangeParams)
            val keyExchange = JSONObject(keyExchangeJson)
            val peerKeyBase64 = keyExchange.optString("serverPublicKey")
                .ifEmpty { keyExchange.optString("publicKey") }
            if (keyExchange.optBoolean("success", peerKeyBase64.isNotEmpty()) &&
                peerKeyBase64.isNotEmpty()
            ) {
                val derived = ecdh.deriveKeys(base64Decode(peerKeyBase64))
                derivedKeyBase64 = base64Encode(derived.sendKey)
                encrypted = true
            }
        } catch (_: Throwable) {
            // Best-effort only — keep the pairing, run plaintext.
        }

        // Persist so a relaunched app stays paired without re-pairing
        // (mirrors iOS keychain token persistence).
        onStatus("Storing pairing token…")
        val pairingId = pairingIdHint?.takeIf { it.isNotBlank() } ?: deviceId
        keychain.storeBridgeConfig(
            BridgeConfig(
                websocketUrl = url,
                derivedKeyBase64 = derivedKeyBase64,
                pairingId = pairingId,
                pinnedCertSha256 = null,
                authToken = authToken,
                authTokenExpiresAt = authTokenExpiresAt,
                authTokenRotationDueAt = authTokenRotationDueAt,
            ),
        )

        return PairingOutcome(pairingId = pairingId, encrypted = encrypted)
    }
}
