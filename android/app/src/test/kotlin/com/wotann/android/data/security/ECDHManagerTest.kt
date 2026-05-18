/*
 * ECDHManagerTest.kt — unit tests for ECDH key exchange + HKDF.
 *
 * These tests run on pure JVM (no Android Context, no BouncyCastle
 * — JCE's built-in EC suffices). They verify:
 *   - generateEphemeralKeypair returns a 65-byte uncompressed point
 *   - The first byte is 0x04 (uncompressed indicator)
 *   - Two peers running deriveKeys against each other arrive at
 *     bit-identical secrets, and sendKey == receiveKey (the daemon
 *     uses ONE empty-info key bidirectionally — see #8)
 *   - Android's HKDF is byte-identical to the Node daemon's
 *     (cross-implementation known-answer vector — guards #8 interop)
 *   - Calling deriveKeys without first generating throws
 *   - Malformed peer keys throw SecurityException
 */
package com.wotann.android.data.security

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ECDHManagerTest {

    /**
     * The public key is encoded as iOS x963 (0x04 || X || Y).
     * Total length is 1 + 32 + 32 = 65 bytes. The desktop peer
     * (which speaks the same iOS shape) MUST receive exactly this
     * encoding — anything else would be a wire-format break.
     */
    @Test
    fun `generateEphemeralKeypair returns 65-byte x963 encoding`() = runBlocking {
        val ecdh = JceECDHManager()
        val pub = ecdh.generateEphemeralKeypair()
        assertEquals(65, pub.size)
        assertEquals(0x04.toByte(), pub[0])
    }

    /**
     * Two parties running the same protocol arrive at the same
     * shared secret, and — per the cross-surface contract (#8) —
     * deriveKeys yields ONE empty-info key used bidirectionally:
     * sendKey == receiveKey. PairingHandshake sends base64(sendKey)
     * and the daemon (kairos-rpc.ts security.keyExchange) derives
     * HKDF-SHA256(salt="wotann-v1", info=∅, 32) as a single
     * derivedKey, comparing keyFingerprint. The pre-fix code used
     * directional non-empty info ("wotann-android-send/-receive"),
     * so sendKey != receiveKey AND neither matched the daemon →
     * silent plaintext fallback. The sendKey==receiveKey assertion
     * below is the regression guard: it FAILS on the old code.
     */
    @Test
    fun `two peers derive matching single bidirectional key`() = runBlocking {
        val alice = JceECDHManager(pairingIdProvider = { "PAIR-FIXED" })
        val bob = JceECDHManager(pairingIdProvider = { "PAIR-FIXED" })

        val alicePub = alice.generateEphemeralKeypair()
        val bobPub = bob.generateEphemeralKeypair()

        val aliceDerived = alice.deriveKeys(bobPub)
        val bobDerived = bob.deriveKeys(alicePub)

        // Both peers compute the same HKDF over the same shared
        // secret + salt + (empty) info → identical key bytes.
        assertArrayEquals(aliceDerived.sendKey, bobDerived.sendKey)
        assertArrayEquals(aliceDerived.receiveKey, bobDerived.receiveKey)
        // #8 contract: single empty-info key, used both directions.
        // (Old directional-info code derived send != receive → FAILS.)
        assertArrayEquals(aliceDerived.sendKey, aliceDerived.receiveKey)
        assertEquals("PAIR-FIXED", aliceDerived.pairingId)
    }

    /**
     * Cross-implementation known-answer vector. The Node daemon
     * (src/daemon/kairos-rpc.ts:9870) derives the session key as
     * `hkdfSync("sha256", ikm, Buffer.from("wotann-v1"), Buffer.alloc(0), 32)`.
     * For a fixed IKM, Android's HKDF MUST produce byte-identical
     * output — otherwise encrypted-framing interop is broken (#8).
     * EXPECT was generated from the authoritative Node implementation:
     *   ikm    = sha256("wotann-ecdh-test-vector")
     *   key    = HKDF-SHA256(salt="wotann-v1", info=∅, len=32)
     */
    @Test
    fun `Android HKDF matches the Node daemon byte-for-byte`() {
        fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
        fun unhex(s: String) =
            ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

        val ikm = unhex(
            "58b06dd161d7456371119858e5a6bfa9e4029492284720866a8107cc3556da11",
        )
        val expect =
            "f4d0aca2a730f2a4e2b5d0db641a289b916b7344a109d668cf5fc0d9054c7ed1"

        val out = JceECDHManager().hkdf(
            ikm,
            "wotann-v1".toByteArray(Charsets.UTF_8),
            ByteArray(0),
            32,
        )
        assertEquals(expect, hex(out))
    }

    /**
     * Calling deriveKeys before generateEphemeralKeypair must throw
     * — the caller's protocol is broken and we don't want to
     * silently fall through with a null key (QB#6).
     */
    @Test
    fun `deriveKeys without keypair throws`() = runBlocking {
        val ecdh = JceECDHManager()
        try {
            ecdh.deriveKeys(ByteArray(65).also { it[0] = 0x04 })
            fail("Expected SecurityException")
        } catch (e: SecurityException) {
            assertTrue(e.message?.contains("generateEphemeralKeypair") == true)
        }
    }

    /**
     * A malformed peer key (e.g. wrong length, wrong prefix byte)
     * surfaces as SecurityException with a clear message, NOT a
     * stack trace leak or a silent fallback to a weaker curve.
     */
    @Test
    fun `malformed peer key throws SecurityException`() = runBlocking {
        val ecdh = JceECDHManager()
        ecdh.generateEphemeralKeypair()
        try {
            ecdh.deriveKeys(byteArrayOf(0x05, 0x01, 0x02)) // wrong prefix, wrong length
            fail("Expected SecurityException")
        } catch (e: SecurityException) {
            // pass — message should describe expected encoding
            assertTrue(
                "Error should mention expected encoding",
                e.message?.contains("Invalid peer", ignoreCase = true) == true,
            )
        }
    }

    /**
     * Two fresh ECDHManager instances generate different ephemeral
     * keypairs — the curve is randomized properly. This guards
     * against a bug where SecureRandom is mis-seeded and we end
     * up with deterministic (and therefore guessable) keypairs.
     */
    @Test
    fun `consecutive ephemeral keypairs differ`() = runBlocking {
        val a = JceECDHManager().generateEphemeralKeypair()
        val b = JceECDHManager().generateEphemeralKeypair()
        assertNotEquals("Two ephemeral keypairs must differ", a.toList(), b.toList())
    }
}
