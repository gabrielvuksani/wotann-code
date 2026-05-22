/*
 * ECDHManager.kt — V9 FT.3.3 elliptic-curve key exchange.
 *
 * WHAT: P-256 ECDH key agreement + HKDF-SHA256 expansion to derive
 *   per-direction AEAD keys between the phone and the desktop.
 *
 * WHY: V9 §FT.3.3 specifies ECDH-derived per-pair keys, NOT a
 *   pre-shared secret. The desktop's pairing handshake also runs
 *   P-256 ECDH (matches ios/WOTANN/Security/ECDHManager.swift:43,
 *   `P256.KeyAgreement.PrivateKey()`), so the Android peer MUST
 *   speak the same curve.
 *
 * WHERE: Used by PairingScreen and the bridge handshake. The
 *   resulting secret is handed to KeychainManager for biometric-
 *   protected storage.
 *
 * HOW:
 *   - JCE's `ECDH` algorithm + `secp256r1` (P-256) curve. Standard
 *     since Android API 23; no BouncyCastle dependency needed.
 *   - HKDF-SHA256 expansion with the same salt as iOS
 *     (from the shared RPC protocol manifest) to produce a 32-byte SymmetricKey.
 *   - X.509 SubjectPublicKeyInfo (DER) encoding for the public key,
 *     so the QR / PIN channel carries the same bytes the desktop
 *     expects.
 *
 *   The iOS reference at ios/WOTANN/Security/ECDHManager.swift:91
 *   uses x963 representation which is 0x04 || X || Y (65 bytes).
 *   We support both: if the peer's public key starts with 0x04 and
 *   is 65 bytes, decode as raw EC point. Otherwise decode as X.509
 *   DER. This is the same behavior as iOS:71-77.
 *
 * QB#6 (honest fallback): malformed peer keys throw
 * [SecurityException] with a clear message. We never silently
 * fall back to a weaker curve.
 */
package com.wotann.android.data.security

import com.wotann.android.generated.RpcProtocol
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Output of a successful ECDH exchange. The two keys are HKDF-derived
 * for use with XChaCha20-Poly1305 or AES-256-GCM (caller picks).
 */
data class DerivedKeys(
    val sendKey: ByteArray,        // 32 bytes
    val receiveKey: ByteArray,     // 32 bytes
    val pairingId: String,         // ULID-shaped
) {
    /**
     * Override equals because ByteArray uses reference equality —
     * two derivations yielding the same bytes should compare equal.
     */
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is DerivedKeys) return false
        if (!sendKey.contentEquals(other.sendKey)) return false
        if (!receiveKey.contentEquals(other.receiveKey)) return false
        return pairingId == other.pairingId
    }

    override fun hashCode(): Int {
        var result = sendKey.contentHashCode()
        result = 31 * result + receiveKey.contentHashCode()
        result = 31 * result + pairingId.hashCode()
        return result
    }
}

/**
 * ECDH facade. Stateful — `generateEphemeralKeypair` MUST be called
 * before `deriveKeys`, and the same instance is reused for one full
 * pairing session.
 */
interface ECDHManager {
    /**
     * Generate an ephemeral P-256 keypair. Returns the public-key
     * bytes in **uncompressed raw form** (0x04 || X || Y), which is
     * the iOS x963 representation. 65 bytes total.
     */
    suspend fun generateEphemeralKeypair(): ByteArray

    /**
     * Complete the handshake against the desktop's public key. The
     * peer key MUST be either:
     *   - 65-byte raw EC point starting with 0x04 (x963), or
     *   - X.509 SubjectPublicKeyInfo DER
     *
     * @throws SecurityException on malformed key, curve mismatch, or
     *   weak shared secret.
     */
    suspend fun deriveKeys(peerPublicKey: ByteArray): DerivedKeys
}

/**
 * Production implementation using JCE primitives. Threadsafe per
 * instance (uses a single keypair internally), but DO NOT share an
 * instance across concurrent pairing flows.
 *
 * @param pairingIdProvider Override for tests. Defaults to a random
 *   ULID-shaped identifier on every call.
 */
class JceECDHManager(
    private val pairingIdProvider: () -> String = { randomPairingId() },
) : ECDHManager {

    private val curve = ECGenParameterSpec(EC_CURVE_NAME)

    @Volatile private var keyPair: KeyPair? = null

    override suspend fun generateEphemeralKeypair(): ByteArray = withContext(Dispatchers.Default) {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(curve, SecureRandom())
        val kp = gen.generateKeyPair()
        keyPair = kp
        // Encode as uncompressed raw EC point (0x04 || X || Y, 65
        // bytes total). Matches iOS x963 representation so the
        // desktop pairing handshake can consume both surfaces
        // identically.
        encodeUncompressed(kp.public)
    }

    override suspend fun deriveKeys(peerPublicKey: ByteArray): DerivedKeys =
        withContext(Dispatchers.Default) {
            val kp = keyPair
                ?: throw SecurityException("generateEphemeralKeypair must be called first")
            val peerKey = decodePeerKey(peerPublicKey)
                ?: throw SecurityException("Invalid peer public key (expected x963 or X.509 DER)")

            val agreement = KeyAgreement.getInstance("ECDH")
            agreement.init(kp.private)
            agreement.doPhase(peerKey, true)
            val sharedSecret = agreement.generateSecret()

            // QB#6 honest fallback: reject degenerate (all-zero or
            // suspiciously short) shared secrets. ECDH on P-256
            // always yields 32 bytes; anything else is a curve or
            // implementation mismatch.
            if (sharedSecret.size < 32 || sharedSecret.all { it == 0.toByte() }) {
                throw SecurityException("Derived ECDH shared secret is weak or empty")
            }

            // Cross-surface contract: HKDF-SHA256(shared protocol salt,
            // info=EMPTY, len=32) → a SINGLE symmetric key used
            // bidirectionally. This MUST match, byte-for-byte:
            //   • daemon  src/daemon/kairos-rpc.ts:9870 (security.keyExchange)
            //   • desktop src/desktop/companion-server.ts:2512
            //   • iOS     ios/WOTANN/Security/ECDHManager.swift:88-92
            // Previously this derived TWO keys with non-empty directional
            // info ("wotann-android-send"/"-receive"); the daemon/iOS use
            // info=∅, so Android's keys never matched → keyFingerprint
            // mismatch → silent plaintext fallback (encrypted-framing
            // interop dead). The daemon uses one derivedKey for both
            // encrypt and decrypt, so sendKey == receiveKey here too.
            val key = hkdf(sharedSecret, SALT, ByteArray(0), 32)

            DerivedKeys(
                sendKey = key,
                receiveKey = key,
                pairingId = pairingIdProvider(),
            )
        }

    // ── HKDF-SHA256 (RFC 5869) ───────────────────────────────────────

    /**
     * HKDF-Extract + Expand. Matches CryptoKit's
     * `hkdfDerivedSymmetricKey(using: SHA256.self, salt: ..., info: ..., outputByteCount: ...)`.
     */
    // `internal` (not private) so ECDHManagerTest can pin a known-answer
    // cross-implementation vector against the Node daemon's HKDF output.
    // Not public API — module-visible only.
    internal fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        // Extract: PRK = HMAC-SHA256(salt, IKM)
        val prkMac = Mac.getInstance("HmacSHA256")
        prkMac.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = prkMac.doFinal(ikm)

        // Expand: T(N) = HMAC-SHA256(PRK, T(N-1) || info || N)
        val expandMac = Mac.getInstance("HmacSHA256")
        expandMac.init(SecretKeySpec(prk, "HmacSHA256"))
        val output = ByteArray(length)
        var t = ByteArray(0)
        var generated = 0
        var counter: Byte = 1
        while (generated < length) {
            expandMac.reset()
            expandMac.update(t)
            expandMac.update(info)
            expandMac.update(counter)
            t = expandMac.doFinal()
            val toCopy = minOf(t.size, length - generated)
            System.arraycopy(t, 0, output, generated, toCopy)
            generated += toCopy
            counter = (counter + 1).toByte()
        }
        return output
    }

    // ── Encoding helpers ─────────────────────────────────────────────

    /**
     * Encode an EC public key as uncompressed raw EC point:
     * 0x04 || X (32 bytes, big-endian) || Y (32 bytes, big-endian).
     */
    private fun encodeUncompressed(key: PublicKey): ByteArray {
        // JCE PublicKey for EC implements ECPublicKey
        val ec = key as java.security.interfaces.ECPublicKey
        val w = ec.w
        val out = ByteArray(65)
        out[0] = 0x04
        copyBigEndian(w.affineX, out, 1, 32)
        copyBigEndian(w.affineY, out, 33, 32)
        return out
    }

    /**
     * Copy `value` to `dest` in big-endian form, left-padded with
     * zeros to `length` bytes. BigInteger.toByteArray can return one
     * more byte than needed (sign byte) or fewer (leading zeros
     * stripped).
     */
    private fun copyBigEndian(value: BigInteger, dest: ByteArray, offset: Int, length: Int) {
        val raw = value.toByteArray()
        if (raw.size == length) {
            System.arraycopy(raw, 0, dest, offset, length)
            return
        }
        if (raw.size == length + 1 && raw[0] == 0.toByte()) {
            // Strip leading sign byte
            System.arraycopy(raw, 1, dest, offset, length)
            return
        }
        if (raw.size < length) {
            // Left-pad with zeros
            val pad = length - raw.size
            System.arraycopy(raw, 0, dest, offset + pad, raw.size)
            return
        }
        throw SecurityException("BigInteger size ${raw.size} exceeds expected $length")
    }

    /**
     * Decode the peer's public key. Supports:
     *   - 65-byte raw EC point (0x04 || X || Y) — iOS x963
     *   - X.509 SubjectPublicKeyInfo DER
     * Returns null on malformed input so the caller can throw a
     * single typed [SecurityException] with the right message.
     */
    private fun decodePeerKey(bytes: ByteArray): PublicKey? {
        // x963 raw point path
        if (bytes.size == 65 && bytes[0] == 0x04.toByte()) {
            return try {
                val xBytes = bytes.copyOfRange(1, 33)
                val yBytes = bytes.copyOfRange(33, 65)
                val params = AlgorithmParameters.getInstance("EC").apply {
                    init(curve)
                }
                val spec = params.getParameterSpec(ECParameterSpec::class.java)
                val point = ECPoint(BigInteger(1, xBytes), BigInteger(1, yBytes))
                val kf = KeyFactory.getInstance("EC")
                kf.generatePublic(ECPublicKeySpec(point, spec))
            } catch (_: Throwable) {
                null
            }
        }
        // X.509 DER path
        return try {
            KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(bytes))
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        /** SECG / NIST P-256. Same curve iOS uses. */
        private const val EC_CURVE_NAME = "secp256r1"

        /** HKDF salt shared through the cross-surface RPC protocol manifest. */
        private val SALT = RpcProtocol.HKDF_SALT.toByteArray(Charsets.UTF_8)

        /**
         * ULID-shaped (Crockford base-32, 26 chars) random id.
         * Deterministic length so the desktop can pin pairing-id
         * format.
         */
        fun randomPairingId(): String {
            val bytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
            // Take the first 16 random bytes, base32-encode. We
            // don't need real ULID time-prefix here since the
            // desktop just needs a stable opaque identifier.
            return base32Crockford(bytes)
        }

        private const val CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
        private fun base32Crockford(bytes: ByteArray): String {
            // 16 bytes (128 bits) → 26 chars at 5 bits/char. We pad
            // by reading a 130-bit big-endian value (top 2 bits = 0).
            val padded = ByteArray(17)
            System.arraycopy(bytes, 0, padded, 1, 16)
            val v = BigInteger(1, padded)
            val sb = StringBuilder(26)
            for (i in 0 until 26) {
                val shift = (25 - i) * 5
                val idx = v.shiftRight(shift).and(BigInteger.valueOf(31)).toInt()
                sb.append(CROCKFORD[idx])
            }
            return sb.toString()
        }
    }
}

/**
 * Test-only / DI-fallback stub. Returns a deterministic keypair so
 * tests can assert against fixed bytes.
 */
class StubECDHManager : ECDHManager {
    override suspend fun generateEphemeralKeypair(): ByteArray {
        return ByteArray(65).also { it[0] = 0x04 }
    }

    override suspend fun deriveKeys(peerPublicKey: ByteArray): DerivedKeys {
        // Deterministic: SHA-256 of the peer key produces the keys.
        val sha = MessageDigest.getInstance("SHA-256").digest(peerPublicKey)
        return DerivedKeys(
            sendKey = sha,
            receiveKey = sha,
            pairingId = "STUB-PAIRING-ID",
        )
    }
}
