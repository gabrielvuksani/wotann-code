package com.wotann.android.domain.providers

import com.wotann.android.data.network.RpcClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject

enum class ProviderAuthStatus {
    Active,
    Configured,
    NeedsCredential,
    Error,
}

data class ProviderModelOption(
    val id: String,
    val name: String,
    val contextWindowTokens: Long?,
    val inputCostPerMillionTokens: Double?,
)

data class ProviderChoice(
    val id: String,
    val name: String,
    val tier: String,
    val configured: Boolean,
    val status: ProviderAuthStatus,
    val defaultModel: String,
    val credentialMethod: String?,
    val credentialSource: String?,
    val credentialLabel: String?,
    val envKeys: List<String>,
    val docsUrl: String?,
    val lastError: String?,
    val models: List<ProviderModelOption>,
)

data class ProviderPickerState(
    val loading: Boolean = false,
    val providers: List<ProviderChoice> = emptyList(),
    val activeProvider: String? = null,
    val activeModel: String? = null,
    val lastRefreshedAt: Long? = null,
    val error: String? = null,
)

interface ProviderRepository {
    fun observeState(): StateFlow<ProviderPickerState>
    suspend fun refresh(force: Boolean = false)
    suspend fun selectProvider(providerId: String, modelId: String? = null)
}

class BridgeProviderRepository(
    private val rpcClient: RpcClient,
) : ProviderRepository {
    private val state = MutableStateFlow(ProviderPickerState())

    override fun observeState(): StateFlow<ProviderPickerState> = state.asStateFlow()

    override suspend fun refresh(force: Boolean) {
        state.value = state.value.copy(loading = true, error = null)
        try {
            val params = JSONObject().put("force", force).toString()
            val raw = rpcClient.call("providers.snapshot", params)
            state.value = parseProviderSnapshot(raw)
        } catch (error: Throwable) {
            state.value = state.value.copy(
                loading = false,
                error = error.message ?: error::class.java.simpleName,
            )
        }
    }

    override suspend fun selectProvider(providerId: String, modelId: String?) {
        val current = state.value
        val provider = current.providers.firstOrNull { it.id == providerId }
        val selectedModel = modelId ?: provider?.defaultModel
        if (selectedModel.isNullOrBlank()) {
            state.value = current.copy(error = "No default model available for $providerId")
            return
        }
        try {
            val params = JSONObject()
                .put("provider", providerId)
                .put("model", selectedModel)
                .toString()
            rpcClient.call("providers.switch", params)
            refresh(force = true)
        } catch (error: Throwable) {
            state.value = state.value.copy(
                loading = false,
                error = error.message ?: error::class.java.simpleName,
            )
        }
    }

    companion object {
        fun parseProviderSnapshot(raw: String): ProviderPickerState {
            val root = JSONObject(raw)
            val active = root.optJSONObject("active")
            val activeProvider = active?.optNullableString("provider")
            val activeModel = active?.optNullableString("model")
            val providersJson = root.optJSONArray("providers")
            val providers = buildList {
                if (providersJson != null) {
                    for (index in 0 until providersJson.length()) {
                        val provider = providersJson.getJSONObject(index)
                        val id = provider.getString("id")
                        val configured = provider.optBoolean("configured", false)
                        val lastError = provider.optNullableString("lastError")
                        val modelsJson = provider.optJSONArray("models")
                        val models = buildList {
                            if (modelsJson != null) {
                                for (modelIndex in 0 until modelsJson.length()) {
                                    val model = modelsJson.getJSONObject(modelIndex)
                                    add(
                                        ProviderModelOption(
                                            id = model.optString("id"),
                                            name = model.optString("name", model.optString("id")),
                                            contextWindowTokens = model.optNullableLong("contextWindow"),
                                            inputCostPerMillionTokens = model.optNullableDouble("costPerMTokInput"),
                                        ),
                                    )
                                }
                            }
                        }
                        val status = when {
                            lastError != null -> ProviderAuthStatus.Error
                            id == activeProvider -> ProviderAuthStatus.Active
                            configured -> ProviderAuthStatus.Configured
                            else -> ProviderAuthStatus.NeedsCredential
                        }
                        add(
                            ProviderChoice(
                                id = id,
                                name = provider.optString("name", id),
                                tier = provider.optString("tier", "unknown"),
                                configured = configured,
                                status = status,
                                defaultModel = provider.optString("defaultModel", ""),
                                credentialMethod = provider.optNullableString("credentialMethod"),
                                credentialSource = provider.optNullableString("credentialSource"),
                                credentialLabel = provider.optNullableString("credentialLabel"),
                                envKeys = provider.optStringArray("envKeys"),
                                docsUrl = provider.optNullableString("docsUrl"),
                                lastError = lastError,
                                models = models,
                            ),
                        )
                    }
                }
            }
            return ProviderPickerState(
                loading = false,
                providers = providers,
                activeProvider = activeProvider,
                activeModel = activeModel,
                lastRefreshedAt = root.optNullableLong("lastRefreshedAt"),
                error = null,
            )
        }
    }
}

private fun JSONObject.optNullableString(name: String): String? =
    if (!has(name) || isNull(name)) null else optString(name).takeIf { it.isNotBlank() }

private fun JSONObject.optNullableLong(name: String): Long? =
    if (!has(name) || isNull(name)) null else optLong(name)

private fun JSONObject.optNullableDouble(name: String): Double? =
    if (!has(name) || isNull(name)) null else optDouble(name)

private fun JSONObject.optStringArray(name: String): List<String> {
    val array = optJSONArray(name) ?: return emptyList()
    return buildList {
        for (index in 0 until array.length()) {
            val value = array.optString(index)
            if (value.isNotBlank()) add(value)
        }
    }
}
