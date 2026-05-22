/*
 * PairingHandshakeTest.kt — pins the Android↔desktop pairing wire
 * contract so the #138 regression (Android sent the removed
 * pair.local{clientPublicKey} shape → -32602 → pairing dead) can never
 * silently return. Closes the 2/10 RPC-types audit's "zero schema
 * fixtures" gap for the pairing path.
 *
 * Pure JVM: a recording fake [RpcClient] + the existing Stub crypto/
 * keychain, java.util.Base64 for the codec. No Android SDK / Robolectric
 * required (this module's unit-test env has neither — see
 * OkHttpRpcClientTest.kt:22). Real org.json is on the test classpath
 * via build.gradle.kts.
 */
package com.wotann.android.ui.pairing

import com.wotann.android.data.network.BridgeConfig
import com.wotann.android.data.network.BridgeConnectionState
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.network.RpcError
import com.wotann.android.data.security.StubECDHManager
import com.wotann.android.data.security.StubKeychainManager
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Records every call + canned-responds per method. `call` returns the
 * raw JSON `result` string (matching OkHttpRpcClient's contract:
 * deferred.complete(result.toString()) at OkHttpRpcClient.kt:390) or
 * throws [RpcError] when [errorMethods] names the method (mirrors the
 * envelope-error path at OkHttpRpcClient.kt:377-380).
 */
private class RecordingRpcClient(
    private val responses: Map<String, String>,
    private val errorMethods: Set<String> = emptySet(),
) : RpcClient {
    override var authToken: String? = null
    val calls = mutableListOf<Pair<String, String>>()
    var connectedConfig: BridgeConfig? = null

    override fun observeConnectionState(): Flow<BridgeConnectionState> =
        flow { emit(BridgeConnectionState.Connected) }

    override suspend fun connect(config: BridgeConfig) {
        connectedConfig = config
    }

    override suspend fun call(method: String, paramsJson: String): String {
        calls += method to paramsJson
        if (method in errorMethods) {
            throw RpcError(code = -32603, message = "$method exploded", data = null)
        }
        return responses[method]
            ?: throw RpcError(code = -32601, message = "no canned response for $method", data = null)
    }

    override fun subscribe(method: String, paramsJson: String): Flow<String> = flow {}

    override suspend fun disconnect() {}
}

private fun b64(bytes: ByteArray): String = java.util.Base64.getEncoder().encodeToString(bytes)
private fun unb64(s: String): ByteArray = java.util.Base64.getDecoder().decode(s)

class PairingHandshakeTest {

    private fun handshake(client: RecordingRpcClient, keychain: StubKeychainManager) =
        PairingHandshake(
            rpcClient = client,
            ecdh = StubECDHManager(),
            keychain = keychain,
            base64Encode = ::b64,
            base64Decode = ::unb64,
            deviceName = "Pixel-Test",
        )

    @Test
    fun `happy path runs offer then pair_local then keyExchange in order`() = runBlocking {
        val serverPub = b64(ByteArray(65).also { it[0] = 0x04 })
        val client = RecordingRpcClient(
            responses = mapOf(
                "pair.offer" to """{"requestId":"req-1","pin":"ABC123","nonce":"NONCE-1"}""",
                "pair.local" to """{"success":true,"sessionId":"sess-1","authToken":"TOKEN-XYZ","authTokenExpiresAt":"2026-05-22T00:00:00Z","authTokenRotationDueAt":"2026-05-21T00:00:00Z"}""",
                "security.keyExchange" to """{"success":true,"serverPublicKey":"$serverPub"}""",
            ),
        )
        val keychain = StubKeychainManager()

        val outcome = handshake(client, keychain).run("ws://desk:7777/bridge", "hint-pair")

        // Exact ordered wire sequence — this is the contract #138 broke.
        assertEquals(
            listOf("pair.offer", "pair.local", "security.keyExchange"),
            client.calls.map { it.first },
        )

        // pair.local MUST carry PIN-auth shape, NOT the dead
        // {clientPublicKey} shape.
        val pairParams = JSONObject(client.calls.first { it.first == "pair.local" }.second)
        assertEquals("req-1", pairParams.getString("requestId"))
        assertEquals("ABC123", pairParams.getString("pin"))
        assertEquals("NONCE-1", pairParams.getString("nonce"))
        assertEquals("Pixel-Test", pairParams.getString("deviceName"))
        assertTrue("deviceId must be present", pairParams.optString("deviceId").isNotEmpty())
        assertFalse(
            "regression: must not send the removed clientPublicKey shape",
            pairParams.has("clientPublicKey"),
        )

        // security.keyExchange carries {publicKey, deviceId}.
        val kxParams = JSONObject(client.calls.first { it.first == "security.keyExchange" }.second)
        assertTrue(kxParams.optString("publicKey").isNotEmpty())
        assertTrue(kxParams.optString("deviceId").isNotEmpty())

        // Minted token is set on the transport for subsequent calls…
        assertEquals("TOKEN-XYZ", client.authToken)
        // …and persisted so a relaunch stays paired.
        val stored = keychain.readBridgeConfig()
        assertNotNull(stored)
        assertEquals("TOKEN-XYZ", stored!!.authToken)
        assertEquals("2026-05-22T00:00:00Z", stored.authTokenExpiresAt)
        assertEquals("2026-05-21T00:00:00Z", stored.authTokenRotationDueAt)
        assertTrue("ECDH succeeded → derived key stored", stored.derivedKeyBase64.isNotEmpty())
        assertTrue(outcome.encrypted)
        assertEquals("hint-pair", outcome.pairingId)
    }

    @Test
    fun `pair_local rejection fails closed without setting or persisting token`() = runBlocking {
        val client = RecordingRpcClient(
            responses = mapOf(
                "pair.offer" to """{"requestId":"r","pin":"p","nonce":"n"}""",
                "pair.local" to """{"success":false,"error":"Invalid PIN"}""",
            ),
        )
        val keychain = StubKeychainManager()
        try {
            handshake(client, keychain).run("ws://desk:7777/bridge", null)
            fail("Expected IllegalStateException on rejected pair.local")
        } catch (e: IllegalStateException) {
            assertTrue(e.message!!.contains("Invalid PIN"))
        }
        assertNull("token must NOT be set on a failed pair", client.authToken)
        assertNull("nothing persisted on a failed pair", keychain.readBridgeConfig())
    }

    @Test
    fun `keyExchange failure is best-effort — pairing still succeeds over plaintext`() = runBlocking {
        val client = RecordingRpcClient(
            responses = mapOf(
                "pair.offer" to """{"requestId":"r","pin":"p","nonce":"n"}""",
                "pair.local" to """{"success":true,"sessionId":"s","authToken":"TK"}""",
            ),
            errorMethods = setOf("security.keyExchange"),
        )
        val keychain = StubKeychainManager()

        val outcome = handshake(client, keychain).run("ws://desk:7777/bridge", "label")

        // Pairing is NOT failed by an ECDH failure (mirrors iOS).
        assertEquals("TK", client.authToken)
        assertFalse(outcome.encrypted)
        val stored = keychain.readBridgeConfig()!!
        assertEquals("TK", stored.authToken)
        assertEquals("", stored.derivedKeyBase64)
    }

    @Test
    fun `pair_local without authToken fails closed`() = runBlocking {
        val client = RecordingRpcClient(
            responses = mapOf(
                "pair.offer" to """{"requestId":"r","pin":"p","nonce":"n"}""",
                "pair.local" to """{"success":true,"sessionId":"s"}""",
            ),
        )
        try {
            handshake(client, StubKeychainManager()).run("ws://d:1/b", null)
            fail("Expected IllegalStateException when authToken missing")
        } catch (e: IllegalStateException) {
            assertTrue(e.message!!.contains("authToken"))
        }
    }

    @Test
    fun `blank pairing hint falls back to the stable device id`() = runBlocking {
        val client = RecordingRpcClient(
            responses = mapOf(
                "pair.offer" to """{"requestId":"r","pin":"p","nonce":"n"}""",
                "pair.local" to """{"success":true,"sessionId":"s","authToken":"T"}""",
                "security.keyExchange" to """{"success":false,"unencryptedAllowed":true}""",
            ),
        )
        val keychain = StubKeychainManager()
        val deviceId = keychain.getOrCreateDeviceId() // memoized in the stub

        val outcome = handshake(client, keychain).run("ws://d:1/b", "   ")

        assertEquals(deviceId, outcome.pairingId)
    }
}
