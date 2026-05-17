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
 *   - On `pair(advert)` / `pairManual(url)`: delegate the wire protocol
 *     to [PairingHandshake] (pair.offer → pair.local → security.
 *     keyExchange — the daemon's current SB-1 contract). This VM only
 *     owns the Android shell: coroutine scoping, UI state, and the
 *     android.util.Base64 codec handed to the framework-free core.
 *   - Progress + errors surface in [PairingUiState].
 *
 * QB#6 honest fallback: the handshake fails closed with the real
 * server error on any non-best-effort step; the VM surfaces it to
 * the UI. We do NOT silently succeed.
 */
package com.wotann.android.ui.pairing

import android.os.Build
import android.util.Base64
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.wotann.android.data.discovery.DesktopAdvert
import com.wotann.android.data.discovery.NsdDiscovery
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.security.ECDHManager
import com.wotann.android.data.security.KeychainManager
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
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
                status = "Starting…",
                success = null,
                error = null,
            )
            try {
                val handshake = PairingHandshake(
                    rpcClient = rpcClient,
                    ecdh = ecdhManager,
                    keychain = keychain,
                    base64Encode = { Base64.encodeToString(it, Base64.NO_WRAP) },
                    base64Decode = { Base64.decode(it, Base64.DEFAULT) },
                    deviceName = Build.MODEL,
                )
                val outcome = handshake.run(url, pairingIdHint) { stage ->
                    _uiState.value = _uiState.value.copy(status = stage)
                }
                _uiState.value = _uiState.value.copy(
                    isHandshaking = false,
                    status = null,
                    success = outcome.pairingId,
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
