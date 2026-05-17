/*
 * PairingViewModel.kt — V9 FT.3.3 pairing wizard viewmodel.
 *
 * WHAT: Orchestrates the NSD discovery → ECDH handshake → Keychain
 *   persistence pipeline. Surfaces a single [PairingUiState] for
 *   [PairingScreen] to render.
 *
 * WHY: The pairing flow has multiple async steps (mDNS discovery,
 *   public-key exchange via `pair.local` RPC, key derivation,
 *   secure-storage write). Keeping all of them in a ViewModel lets
 *   the Composable stay pure.
 *
 * WHERE: Injected into [PairingScreen] via `hiltViewModel()`.
 *
 * HOW:
 *   - On init, observe [NsdDiscovery.discover] → state.discovered
 *   - On `pair(advert)`:
 *       1. ecdh.generateEphemeralKeypair() → local pub bytes
 *       2. rpcClient.connect() against the desktop's ws URL
 *       3. rpcClient.call("pair.local", { ourPub }) → desktop pub
 *       4. ecdh.deriveKeys(desktopPub) → DerivedKeys
 *       5. keychain.storeBridgeConfig(BridgeConfig(...))
 *       6. emit success
 *   - Errors at any step surface in state.error with the exception
 *     message.
 *
 * QB#6 honest fallback: every step is wrapped in try/catch and
 * surfaces the actual error to the UI. We do NOT silently
 * succeed.
 */
package com.wotann.android.ui.pairing

import android.util.Base64
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.wotann.android.data.discovery.DesktopAdvert
import com.wotann.android.data.discovery.NsdDiscovery
import com.wotann.android.data.network.BridgeConfig
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.security.ECDHManager
import com.wotann.android.data.security.KeychainManager
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import javax.inject.Inject

data class PairingUiState(
    val discovered: List<DesktopAdvert> = emptyList(),
    val isHandshaking: Boolean = false,
    val status: String? = null,
    val success: String? = null,           // pairingId on success
    val error: String? = null,
)

@HiltViewModel
class PairingViewModel @Inject constructor(
    private val nsdDiscovery: NsdDiscovery,
    private val ecdhManager: ECDHManager,
    private val keychain: KeychainManager,
    private val rpcClient: RpcClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(PairingUiState())
    val uiState: StateFlow<PairingUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            nsdDiscovery.discover().collect { adverts ->
                _uiState.value = _uiState.value.copy(discovered = adverts)
            }
        }
    }

    /**
     * Pair with the desktop at `advert.host:port` using the
     * advertised pairing id.
     */
    fun pair(advert: DesktopAdvert) {
        val url = "${advert.proto}://${advert.host}:${advert.port}"
        runHandshake(url, advert.pairingId)
    }

    /**
     * Pair with a manually-entered URL. No pairing id available —
     * the daemon will generate one and return it in `pair.local`.
     */
    fun pairManual(url: String) {
        runHandshake(url, pairingIdHint = null)
    }

    private fun runHandshake(url: String, pairingIdHint: String?) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isHandshaking = true,
                status = "Generating ephemeral key…",
                success = null,
                error = null,
            )
            try {
                // 1. Local keypair
                val ourPub = ecdhManager.generateEphemeralKeypair()

                // 2. Connect to bridge (no token yet — pair.local
                //    is bootstrap-exempt)
                _uiState.value = _uiState.value.copy(status = "Connecting to $url…")
                rpcClient.connect(
                    BridgeConfig(
                        websocketUrl = url,
                        derivedKeyBase64 = "",      // not derived yet
                        pairingId = pairingIdHint ?: "",
                        pinnedCertSha256 = null,
                    ),
                )

                // 3. Exchange public keys via pair.local RPC
                _uiState.value = _uiState.value.copy(status = "Exchanging keys…")
                val ourPubB64 = Base64.encodeToString(ourPub, Base64.NO_WRAP)
                val params = "{\"clientPublicKey\":${JSONObject.quote(ourPubB64)}}"
                val resultJson = rpcClient.call("pair.local", params)
                val resultObj = JSONObject(resultJson)
                val desktopPubB64 = resultObj.optString("serverPublicKey")
                    .ifEmpty { resultObj.optString("publicKey") }
                if (desktopPubB64.isEmpty()) {
                    throw IllegalStateException(
                        "pair.local returned no serverPublicKey in $resultJson",
                    )
                }
                val desktopPub = Base64.decode(desktopPubB64, Base64.DEFAULT)

                // 4. Derive shared keys
                _uiState.value = _uiState.value.copy(status = "Deriving shared keys…")
                val derived = ecdhManager.deriveKeys(desktopPub)
                val pairingId = pairingIdHint
                    ?: resultObj.optString("pairingId").ifEmpty { derived.pairingId }

                // 5. Persist to Keychain
                _uiState.value = _uiState.value.copy(status = "Storing pairing token…")
                val config = BridgeConfig(
                    websocketUrl = url,
                    derivedKeyBase64 = Base64.encodeToString(derived.sendKey, Base64.NO_WRAP),
                    pairingId = pairingId,
                    pinnedCertSha256 = resultObj.optString("pinnedCertSha256")
                        .takeIf { it.isNotEmpty() },
                )
                keychain.storeBridgeConfig(config)

                _uiState.value = _uiState.value.copy(
                    isHandshaking = false,
                    status = null,
                    success = pairingId,
                    error = null,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(
                    isHandshaking = false,
                    status = null,
                    success = null,
                    error = "Pairing failed: ${e.message ?: e::class.java.simpleName}",
                )
            }
        }
    }
}
