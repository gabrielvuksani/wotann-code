/*
 * KeychainManagerTest.kt — unit tests for the Keychain facade.
 *
 * Exercises the StubKeychainManager path (in-process Map) since
 * EncryptedSharedPreferences requires a real Android Context that
 * we don't have in pure JVM tests. The integration tests for
 * EncryptedKeychainManager live in androidTest/.
 */
package com.wotann.android.data.security

import com.wotann.android.data.network.BridgeConfig
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeychainManagerTest {

    /**
     * Cold-start state: no token stored. The pairing screen relies on
     * this returning null so it can route the user to the pairing
     * wizard.
     */
    @Test
    fun `cold start returns null`() = runBlocking {
        val km = StubKeychainManager()
        assertNull(km.readBridgeConfig())
    }

    /**
     * Round-trip: store then read back the same config. Equal config
     * means BridgeConfig data class equality holds — the bridge can
     * trust readBridgeConfig() to return exactly what was stored.
     */
    @Test
    fun `store and read back`() = runBlocking {
        val km = StubKeychainManager()
        val cfg = BridgeConfig(
            websocketUrl = "ws://desktop:7777",
            derivedKeyBase64 = "AAAA",
            pairingId = "PID-1",
            pinnedCertSha256 = null,
        )
        km.storeBridgeConfig(cfg)
        assertEquals(cfg, km.readBridgeConfig())
    }

    /**
     * Last write wins — the pairing screen must overwrite the
     * previous token cleanly when the user re-pairs.
     */
    @Test
    fun `second store overwrites the first`() = runBlocking {
        val km = StubKeychainManager()
        val first = BridgeConfig("ws://a", "k1", "PID-1", null)
        val second = BridgeConfig("ws://b", "k2", "PID-2", "abcdef")
        km.storeBridgeConfig(first)
        km.storeBridgeConfig(second)
        assertEquals(second, km.readBridgeConfig())
    }

    /**
     * clearBridgeConfig wipes — the unpair button must leave NO
     * residual data. Reading after clear must return null.
     */
    @Test
    fun `clear leaves no residual config`() = runBlocking {
        val km = StubKeychainManager()
        km.storeBridgeConfig(BridgeConfig("ws://x", "k", "P", null))
        km.clearBridgeConfig()
        assertNull(km.readBridgeConfig())
    }

    /**
     * clear is idempotent — calling it on a fresh KM (or twice in a
     * row) must not throw. The UI's "unpair" button shouldn't have
     * to track local state to know whether a clear is safe.
     */
    @Test
    fun `clear is idempotent`() = runBlocking {
        val km = StubKeychainManager()
        km.clearBridgeConfig()
        km.clearBridgeConfig()
        assertNull(km.readBridgeConfig())
    }
}
