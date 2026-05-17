/*
 * NsdDiscovery.kt — V9 FT.3.3 LAN discovery via NSD / Bonjour.
 *
 * WHAT: Wraps Android's `NsdManager` to discover desktop WOTANN
 *   instances on the same Wi-Fi network. Used by the pairing
 *   wizard to give the user a list of "Pair with Mike's MacBook"
 *   instead of forcing them to type a hostname.
 *
 * WHY: V9 §FT.3.3 mandates a 3-step pairing UX. Step 1 is
 *   "discover desktops on the network". NSD (Network Service
 *   Discovery) is the right Android primitive — it speaks
 *   mDNS/DNS-SD, which is what the desktop already advertises.
 *
 * WHERE: Used by PairingScreen. NOT used by the steady-state bridge
 *   client (RpcClient connects to the configured URL directly).
 *
 * HOW:
 *   - Acquire a multicast lock so the OS doesn't drop multicast
 *     packets when the screen is off
 *   - Register an `NsdManager.DiscoveryListener` for service type
 *     `_wotann._tcp` — same service name the desktop advertises
 *   - On `onServiceFound`, kick off a resolve to get IP + port + TXT
 *   - On `onResolveSucceeded`, emit a `DesktopAdvert`
 *   - On Flow cancellation, stop discovery and release the lock
 *
 * QB#6 (honest fallback): if NSD is unavailable (no Wi-Fi, no
 * multicast), the Flow emits an empty list and completes without
 * throwing. The PairingScreen surfaces a "manual URL entry" fallback.
 */
package com.wotann.android.data.discovery

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.callbackFlow
import java.util.concurrent.ConcurrentHashMap

/**
 * One discovered desktop instance. The pairing wizard renders these
 * as a tappable list.
 */
data class DesktopAdvert(
    val displayName: String,    // "Mike's MacBook"
    val host: String,           // "192.168.1.42" or "fe80::…"
    val port: Int,              // The desktop's advertised pairing port
    val pairingId: String?,     // Optional ULID broadcast in TXT record
    val proto: String,          // "ws" or "wss"
)

/**
 * NSD facade.
 */
interface NsdDiscovery {
    /**
     * Stream of discovered desktops. Emits the current set on
     * collection and updates as services come and go. Cancelling
     * the Flow stops the underlying NSD discovery and releases the
     * multicast lock.
     */
    fun discover(): Flow<List<DesktopAdvert>>
}

/**
 * Production implementation backed by [NsdManager]. Threadsafe per
 * Flow collector; multiple concurrent collectors each spin up their
 * own discovery session.
 *
 * @param context Application context (NOT Activity — we don't want
 *   the discovery scope to be tied to a single screen).
 * @param serviceType DNS-SD service type. Defaults to `_wotann._tcp.`
 */
class NsdManagerNsdDiscovery(
    context: Context,
    private val serviceType: String = DEFAULT_SERVICE_TYPE,
) : NsdDiscovery {

    private val appContext: Context = context.applicationContext

    override fun discover(): Flow<List<DesktopAdvert>> = callbackFlow {
        val nsd = appContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
            ?: run {
                // QB#6 honest fallback: no NSD available — emit empty
                // and let the UI fall through to manual URL entry.
                trySend(emptyList())
                close()
                return@callbackFlow
            }

        // Multicast lock — required on Wi-Fi to receive mDNS packets
        // reliably when the screen is dimmed or off.
        val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val multicastLock = wifi?.createMulticastLock(MULTICAST_LOCK_TAG)?.apply {
            setReferenceCounted(true)
            acquire()
        }

        // Per-service-name resolved cache; emit the snapshot every
        // time it changes.
        val resolved = ConcurrentHashMap<String, DesktopAdvert>()

        fun emitSnapshot() {
            trySend(resolved.values.toList())
        }

        val discoveryListener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                // Surface as empty list — let the UI fall through to
                // manual entry.
                trySend(emptyList())
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                // No-op — we're tearing down anyway.
            }

            override fun onDiscoveryStarted(serviceType: String) {
                emitSnapshot()
            }

            override fun onDiscoveryStopped(serviceType: String) { /* no-op */ }

            override fun onServiceFound(service: NsdServiceInfo) {
                // Resolve to fetch IP + port + TXT record.
                val resolveListener = object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        // Skip — partial discoveries are normal on
                        // unstable Wi-Fi. We'll retry on the next
                        // onServiceFound.
                    }

                    override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                        val host = serviceInfo.host?.hostAddress ?: return
                        val attrs: Map<String, ByteArray> = try {
                            // Available on API 21+; same shape as
                            // serviceInfo.getAttributes().
                            serviceInfo.attributes
                        } catch (_: Throwable) {
                            emptyMap()
                        }
                        val pairingId = attrs["pairingId"]?.toString(Charsets.UTF_8)
                        val proto = attrs["proto"]?.toString(Charsets.UTF_8) ?: "ws"
                        val advert = DesktopAdvert(
                            displayName = serviceInfo.serviceName,
                            host = host,
                            port = serviceInfo.port,
                            pairingId = pairingId,
                            proto = proto,
                        )
                        resolved[serviceInfo.serviceName] = advert
                        emitSnapshot()
                    }
                }
                try {
                    nsd.resolveService(service, resolveListener)
                } catch (_: Throwable) {
                    // resolveService can throw IllegalArgumentException
                    // if a resolve is already in-flight; safe to skip.
                }
            }

            override fun onServiceLost(service: NsdServiceInfo) {
                resolved.remove(service.serviceName)
                emitSnapshot()
            }
        }

        try {
            nsd.discoverServices(
                serviceType,
                NsdManager.PROTOCOL_DNS_SD,
                discoveryListener,
            )
        } catch (_: Throwable) {
            // No discovery available — empty stream.
            trySend(emptyList())
            close()
            return@callbackFlow
        }

        awaitClose {
            try {
                nsd.stopServiceDiscovery(discoveryListener)
            } catch (_: Throwable) {
                // Already stopped — fine.
            }
            try {
                multicastLock?.release()
            } catch (_: Throwable) {
                // Already released — fine.
            }
        }
    }

    companion object {
        const val DEFAULT_SERVICE_TYPE = "_wotann._tcp."
        private const val MULTICAST_LOCK_TAG = "wotann.nsd.discovery"
    }
}

/**
 * Test-only stub. Emits a single empty list and completes — the
 * default for unit tests that don't exercise discovery.
 */
class StubNsdDiscovery : NsdDiscovery {
    override fun discover(): Flow<List<DesktopAdvert>> = flow {
        emit(emptyList())
    }
}
