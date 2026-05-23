package com.wotann.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.wotann.android.domain.providers.ProviderAuthStatus
import com.wotann.android.domain.providers.ProviderChoice
import com.wotann.android.domain.providers.ProviderPickerState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    providerPickerViewModel: ProviderPickerViewModel = hiltViewModel(),
) {
    val providerState by providerPickerViewModel.state.collectAsStateWithLifecycle()
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("You") },
                actions = {
                    TextButton(onClick = { providerPickerViewModel.refresh(force = true) }) {
                        Text("Refresh")
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            Text("Connection")
            SettingsRow("Pairing", "Not paired. Open desktop WOTANN and scan a QR code.")
            Text("Controls")
            ProviderPickerSection(
                state = providerState,
                onSelect = { provider -> providerPickerViewModel.selectProvider(provider.id, provider.defaultModel) },
            )
            SettingsRow("Daily cost cap", "No mobile override set.")
            SettingsRow("Privacy", "Telemetry is off until explicitly enabled.")
            SettingsRow("Voice", "Push-to-talk service available from Chat.")
        }
    }
}

@Composable
private fun SettingsRow(title: String, subtitle: String) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(title)
            Text(subtitle)
        }
    }
}

@Composable
private fun ProviderPickerSection(
    state: ProviderPickerState,
    onSelect: (ProviderChoice) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Default model")
            if (state.loading) {
                CircularProgressIndicator()
            }
        }
        state.error?.let { SettingsRow("Provider sync failed", it) }
        if (state.providers.isEmpty() && !state.loading) {
            SettingsRow("Providers", "Connect to desktop WOTANN to load provider defaults and auth status.")
        }
        state.providers.forEach { provider ->
            ProviderCard(
                provider = provider,
                activeModel = state.activeModel,
                onSelect = { onSelect(provider) },
            )
        }
    }
}

@Composable
private fun ProviderCard(
    provider: ProviderChoice,
    activeModel: String?,
    onSelect: () -> Unit,
) {
    val canSelect = provider.configured && provider.status != ProviderAuthStatus.Active
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(provider.name)
                Text(statusLabel(provider.status))
            }
            Text("Tier: ${provider.tier}")
            Text("Default: ${provider.defaultModel.ifBlank { "desktop decides" }}")
            if (provider.status == ProviderAuthStatus.Active) {
                Text("Active model: ${activeModel ?: provider.defaultModel}")
            }
            provider.credentialMethod?.let { method ->
                Text("Auth: $method${provider.credentialSource?.let { " via $it" } ?: ""}")
            }
            if (!provider.configured) {
                val envHint = provider.envKeys.takeIf { it.isNotEmpty() }?.joinToString(", ")
                    ?: "Configure from desktop provider settings."
                Text("Needs credential: $envHint")
                provider.docsUrl?.let { Text("Docs: $it") }
            }
            provider.lastError?.let { Text("Last error: $it") }
            val modelCount = provider.models.size
            if (modelCount > 0) {
                Text("$modelCount model${if (modelCount == 1) "" else "s"} available")
            }
            Button(
                onClick = onSelect,
                enabled = canSelect,
            ) {
                Text(if (provider.status == ProviderAuthStatus.Active) "Active" else "Use provider")
            }
        }
    }
}

private fun statusLabel(status: ProviderAuthStatus): String =
    when (status) {
        ProviderAuthStatus.Active -> "Active"
        ProviderAuthStatus.Configured -> "Configured"
        ProviderAuthStatus.NeedsCredential -> "Needs credential"
        ProviderAuthStatus.Error -> "Error"
    }
