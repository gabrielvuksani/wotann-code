/*
 * KeychainManager.kt — V9 FT.3.3 secure storage for the pairing token.
 *
 * WHAT: Stores the ECDH-derived pairing key (plus the bridge URL and
 *   pairing id) in Android's hardware-backed EncryptedSharedPreferences
 *   so it survives reboots without leaking on disk.
 *
 * WHY: V9 §FT.3.3 mandates biometric-protected storage of the pairing
 *   token. Android Keychain (via security-crypto) is the right
 *   primitive — backed by Android Keystore on the hardware-backed
 *   side (StrongBox when available).
 *
 * WHERE: Written by PairingScreen on successful ECDH handshake. Read
 *   by RpcClient on app start (to rebuild the BridgeConfig). The
 *   biometric prompt is wired at the PairingScreen level — this layer
 *   just stores and returns bytes.
 *
 * HOW:
 *   - MasterKey is generated with AES256_GCM via MasterKey.Builder.
 *     StrongBox is enabled where the hardware supports it.
 *   - EncryptedSharedPreferences uses AES256_SIV for key encryption
 *     and AES256_GCM for value encryption.
 *   - All blocking IO is hoisted onto Dispatchers.IO.
 *
 * QB#6 (honest fallback): If the user denies the storage permission or
 * the keystore is unavailable (rare — hardware/OS bug), the call
 * throws [SecurityException] with a clear message. Callers must catch
 * and surface in the UI.
 */
package com.wotann.android.data.security

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.wotann.android.data.network.BridgeConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Secure-storage facade for the pairing token. Narrow interface —
 * there is exactly one secret per device, lifecycle is "store on
 * pair, read on unlock, clear on unpair".
 */
interface KeychainManager {
    /**
     * Persist a fresh pairing token. Overwrites any existing token.
     * Throws on Keystore failure (out of slots, hardware error).
     */
    suspend fun storeBridgeConfig(config: BridgeConfig)

    /**
     * Read the pairing token. Returns null if no token has been
     * stored. Throws [SecurityException] if the keystore is
     * unavailable.
     */
    suspend fun readBridgeConfig(): BridgeConfig?

    /**
     * Wipe the stored token. Used on user-initiated unpair, or on
     * detected tampering. Idempotent.
     */
    suspend fun clearBridgeConfig()

    /**
     * Return a stable, per-install device identifier, creating and
     * persisting one on first call. The daemon keys its paired-device
     * roster by this id (companion-server.ts `upsertDeviceSession`), so
     * it MUST survive app restarts and re-pairs — otherwise every
     * relaunch registers a "new" device and trips the maxDevices cap.
     * Mirrors iOS `keychainManager.getDeviceId()`.
     */
    suspend fun getOrCreateDeviceId(): String
}

/**
 * Production implementation. Uses EncryptedSharedPreferences backed
 * by Android Keystore. Hardware-backed where the device supports it.
 *
 * Thread-safety: SharedPreferences is documented thread-safe, but
 * all access is hoisted to Dispatchers.IO to avoid blocking the
 * main thread on first-use key generation.
 *
 * @param context An Application context (NOT an Activity context — we
 *   don't want this object to leak the Activity).
 * @param prefsFileName The SharedPreferences file. Override for tests.
 */
class EncryptedKeychainManager(
    context: Context,
    private val prefsFileName: String = DEFAULT_PREFS_FILE,
) : KeychainManager {

    private val appContext: Context = context.applicationContext

    // Lazy so the first-call cost of MasterKey generation happens off
    // the UI thread via the suspend wrappers below.
    private val masterKey: MasterKey by lazy {
        val builder = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        // StrongBox where supported (Pixel 3+ and most flagships
        // since 2019). Falls back automatically on devices without
        // a dedicated secure-element.
        builder.setRequestStrongBoxBacked(true)
        try {
            builder.build()
        } catch (e: Throwable) {
            // StrongBox unavailable — retry without it. Don't crash
            // the app on older hardware (QB#6 honest fallback).
            MasterKey.Builder(appContext)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
        }
    }

    private val prefs: SharedPreferences by lazy {
        EncryptedSharedPreferences.create(
            appContext,
            prefsFileName,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    override suspend fun storeBridgeConfig(config: BridgeConfig) = withContext(Dispatchers.IO) {
        val editor = prefs.edit()
            .putString(KEY_WEBSOCKET_URL, config.websocketUrl)
            .putString(KEY_DERIVED_KEY, config.derivedKeyBase64)
            .putString(KEY_PAIRING_ID, config.pairingId)
        if (config.pinnedCertSha256 != null) {
            editor.putString(KEY_PINNED_CERT, config.pinnedCertSha256)
        } else {
            editor.remove(KEY_PINNED_CERT)
        }
        if (config.authToken != null) {
            editor.putString(KEY_AUTH_TOKEN, config.authToken)
        } else {
            editor.remove(KEY_AUTH_TOKEN)
        }
        if (config.authTokenExpiresAt != null) {
            editor.putString(KEY_AUTH_TOKEN_EXPIRES_AT, config.authTokenExpiresAt)
        } else {
            editor.remove(KEY_AUTH_TOKEN_EXPIRES_AT)
        }
        if (config.authTokenRotationDueAt != null) {
            editor.putString(KEY_AUTH_TOKEN_ROTATION_DUE_AT, config.authTokenRotationDueAt)
        } else {
            editor.remove(KEY_AUTH_TOKEN_ROTATION_DUE_AT)
        }
        val ok = editor.commit()
        if (!ok) {
            throw SecurityException("EncryptedSharedPreferences.commit returned false")
        }
        Unit
    }

    override suspend fun readBridgeConfig(): BridgeConfig? = withContext(Dispatchers.IO) {
        val url = prefs.getString(KEY_WEBSOCKET_URL, null) ?: return@withContext null
        val key = prefs.getString(KEY_DERIVED_KEY, null) ?: return@withContext null
        val pid = prefs.getString(KEY_PAIRING_ID, null) ?: return@withContext null
        BridgeConfig(
            websocketUrl = url,
            derivedKeyBase64 = key,
            pairingId = pid,
            pinnedCertSha256 = prefs.getString(KEY_PINNED_CERT, null),
            authToken = prefs.getString(KEY_AUTH_TOKEN, null),
            authTokenExpiresAt = prefs.getString(KEY_AUTH_TOKEN_EXPIRES_AT, null),
            authTokenRotationDueAt = prefs.getString(KEY_AUTH_TOKEN_ROTATION_DUE_AT, null),
        )
    }

    override suspend fun clearBridgeConfig() = withContext(Dispatchers.IO) {
        // NOTE: KEY_DEVICE_ID is intentionally NOT cleared. The device
        // identity must remain stable across unpair/re-pair so the
        // daemon recognizes the same device rather than minting a new
        // roster entry on every re-pair (companion-server.ts maxDevices).
        prefs.edit()
            .remove(KEY_WEBSOCKET_URL)
            .remove(KEY_DERIVED_KEY)
            .remove(KEY_PAIRING_ID)
            .remove(KEY_PINNED_CERT)
            .remove(KEY_AUTH_TOKEN)
            .remove(KEY_AUTH_TOKEN_EXPIRES_AT)
            .remove(KEY_AUTH_TOKEN_ROTATION_DUE_AT)
            .apply()
        Unit
    }

    override suspend fun getOrCreateDeviceId(): String = withContext(Dispatchers.IO) {
        prefs.getString(KEY_DEVICE_ID, null)?.let { return@withContext it }
        // First call on this install — mint a stable random id and
        // persist it. java.util.UUID is sufficient: the daemon only
        // needs a stable opaque identifier, not a hardware id (and
        // hardware ids are privacy-sensitive + unavailable without
        // extra permissions on modern Android).
        val fresh = java.util.UUID.randomUUID().toString()
        val ok = prefs.edit().putString(KEY_DEVICE_ID, fresh).commit()
        if (!ok) {
            throw SecurityException("EncryptedSharedPreferences.commit returned false persisting device id")
        }
        fresh
    }

    companion object {
        const val DEFAULT_PREFS_FILE = "wotann.pairing.prefs"
        private const val KEY_WEBSOCKET_URL = "websocket_url"
        private const val KEY_DERIVED_KEY = "derived_key_b64"
        private const val KEY_PAIRING_ID = "pairing_id"
        private const val KEY_PINNED_CERT = "pinned_cert_sha256"
        private const val KEY_AUTH_TOKEN = "auth_token"
        private const val KEY_AUTH_TOKEN_EXPIRES_AT = "auth_token_expires_at"
        private const val KEY_AUTH_TOKEN_ROTATION_DUE_AT = "auth_token_rotation_due_at"
        private const val KEY_DEVICE_ID = "device_id"
    }
}

/**
 * Test-only / DI-fallback stub. Stores the config in an in-process
 * map — fine for unit tests, NOT acceptable in production.
 *
 * The stub is retained at the same class name as before
 * (StubKeychainManager) so existing DI bindings keep compiling.
 */
class StubKeychainManager : KeychainManager {
    private var stored: BridgeConfig? = null
    private var deviceId: String? = null
    override suspend fun storeBridgeConfig(config: BridgeConfig) { stored = config }
    override suspend fun readBridgeConfig(): BridgeConfig? = stored
    override suspend fun clearBridgeConfig() { stored = null }
    override suspend fun getOrCreateDeviceId(): String =
        deviceId ?: java.util.UUID.randomUUID().toString().also { deviceId = it }
}
