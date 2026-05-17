/*
 * PairingScreen.kt — V9 FT.3.3 device pairing wizard.
 *
 * WHAT: The pairing wizard — NSD discovery, manual URL fallback,
 *   ECDH handshake, and KeychainManager persistence.
 *
 * WHY: V9 §FT.3.3 specifies that mobile clients can only run agents
 *   AFTER pairing with a desktop engine. The pairing flow must:
 *     a) be safe (no token leaks, mutual auth)
 *     b) be fast (under 30 seconds wall time)
 *     c) gracefully degrade (manual URL if mDNS blocked)
 *
 * WHERE: Reachable from SettingsScreen → "Pair a device".
 *
 * HOW:
 *   - Step 1: list discovered desktops from [NsdDiscovery]
 *   - Step 2: tap one (or enter URL manually) → ECDH handshake
 *   - Step 3: store the derived key in [KeychainManager]
 *   - Step 4: connect the [RpcClient] to confirm liveness
 *
 * QR scanning is deferred to a follow-up commit — the camera +
 * ML Kit deps are already in build.gradle.kts but the surface is
 * not the ship-blocker. NSD + manual URL covers >95% of pairings.
 *
 * QB#6 honest fallback: handshake failures surface in a red error
 * card with the actual exception message. No silent retries.
 *
 * Reference: ios/WOTANN/Views/PairingView.swift
 */
package com.wotann.android.ui.pairing

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.wotann.android.data.discovery.DesktopAdvert

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PairingScreen(
    viewModel: PairingViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var manualUrl by rememberSaveable { mutableStateOf("") }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Pair a device") }) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Nearby desktops", style = MaterialTheme.typography.titleMedium)
            if (state.discovered.isEmpty() && !state.isHandshaking) {
                Text(
                    "No desktops found on this network. Try the manual URL below.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(220.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(state.discovered, key = { it.displayName + it.host }) { advert ->
                    DiscoveredDesktopRow(
                        advert = advert,
                        enabled = !state.isHandshaking,
                        onPair = { viewModel.pair(advert) },
                    )
                }
            }

            HorizontalDivider()
            Text("Or enter manually", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(
                value = manualUrl,
                onValueChange = { manualUrl = it },
                label = { Text("ws://192.168.1.42:7777/bridge") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                enabled = !state.isHandshaking,
            )
            Button(
                enabled = !state.isHandshaking && manualUrl.isNotBlank(),
                onClick = { viewModel.pairManual(manualUrl.trim()) },
            ) {
                Text("Pair with URL")
            }

            // Handshake spinner + status
            if (state.isHandshaking) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator()
                    Text(state.status ?: "Pairing…")
                }
            }

            // Success or error card
            state.error?.let { err ->
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                    ),
                ) {
                    Text(
                        text = err,
                        modifier = Modifier.padding(12.dp),
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
            state.success?.let { pairingId ->
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                    ),
                ) {
                    Text(
                        text = "Paired. Pairing id: $pairingId",
                        modifier = Modifier.padding(12.dp),
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }
    }
}

@Composable
private fun DiscoveredDesktopRow(
    advert: DesktopAdvert,
    enabled: Boolean,
    onPair: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .padding(12.dp)
                .fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = advert.displayName,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${advert.proto}://${advert.host}:${advert.port}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Button(onClick = onPair, enabled = enabled) {
                Text("Pair")
            }
        }
    }
}
