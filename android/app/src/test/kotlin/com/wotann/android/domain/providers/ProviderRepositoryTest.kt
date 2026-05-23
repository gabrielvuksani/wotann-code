package com.wotann.android.domain.providers

import com.wotann.android.data.network.BridgeConfig
import com.wotann.android.data.network.BridgeConnectionState
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.network.RpcError
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProviderRepositoryTest {
    @Test
    fun `parseProviderSnapshot maps active configured and credential-needed providers`() {
        val state = BridgeProviderRepository.parseProviderSnapshot(
            """
            {
              "active": {"provider": "openai", "model": "gpt-5"},
              "lastRefreshedAt": 42,
              "providers": [
                {
                  "id": "openai",
                  "name": "OpenAI",
                  "tier": "frontier",
                  "configured": true,
                  "credentialMethod": "apiKey",
                  "credentialSource": "keychain",
                  "models": [{"id": "gpt-5", "name": "GPT-5", "contextWindow": 128000, "costPerMTokInput": 1.25}],
                  "defaultModel": "gpt-5",
                  "envKeys": ["OPENAI_API_KEY"],
                  "docsUrl": "https://platform.openai.com"
                },
                {
                  "id": "gemini",
                  "name": "Google Gemini",
                  "tier": "free",
                  "configured": false,
                  "models": [],
                  "defaultModel": "gemini-3.1-pro",
                  "lastError": null,
                  "envKeys": ["GEMINI_API_KEY"],
                  "docsUrl": "https://ai.google.dev"
                }
              ]
            }
            """.trimIndent(),
        )

        assertEquals("openai", state.activeProvider)
        assertEquals("gpt-5", state.activeModel)
        assertEquals(42L, state.lastRefreshedAt)
        assertEquals(ProviderAuthStatus.Active, state.providers[0].status)
        assertEquals(ProviderAuthStatus.NeedsCredential, state.providers[1].status)
        assertEquals(listOf("GEMINI_API_KEY"), state.providers[1].envKeys)
        assertEquals(128000L, state.providers[0].models.single().contextWindowTokens)
    }

    @Test
    fun `selectProvider sends provider and default model then refreshes`() = runBlocking {
        val rpc = RecordingRpcClient(
            responses = mutableMapOf(
                "providers.snapshot" to snapshot(activeProvider = "openai", activeModel = "gpt-5"),
                "providers.switch" to """{"success":true}""",
            ),
        )
        val repository = BridgeProviderRepository(rpc)

        repository.refresh()
        rpc.responses["providers.snapshot"] = snapshot(activeProvider = "gemini", activeModel = "gemini-3.1-pro")
        repository.selectProvider("gemini")

        assertEquals(
            """{"provider":"gemini","model":"gemini-3.1-pro"}""",
            rpc.calls.first { it.first == "providers.switch" }.second,
        )
        assertEquals("gemini", repository.observeState().first().activeProvider)
    }

    @Test
    fun `selectProvider surfaces switch errors`() = runBlocking {
        val rpc = RecordingRpcClient(
            responses = mutableMapOf("providers.snapshot" to snapshot()),
            failingMethods = setOf("providers.switch"),
        )
        val repository = BridgeProviderRepository(rpc)

        repository.refresh()
        repository.selectProvider("gemini")

        assertTrue(repository.observeState().first().error!!.contains("providers.switch"))
    }
}

private fun snapshot(
    activeProvider: String = "openai",
    activeModel: String = "gpt-5",
): String =
    """
    {
      "active": {"provider": "$activeProvider", "model": "$activeModel"},
      "lastRefreshedAt": 42,
      "providers": [
        {
          "id": "openai",
          "name": "OpenAI",
          "tier": "frontier",
          "configured": true,
          "models": [{"id": "gpt-5", "name": "GPT-5"}],
          "defaultModel": "gpt-5",
          "envKeys": ["OPENAI_API_KEY"]
        },
        {
          "id": "gemini",
          "name": "Google Gemini",
          "tier": "free",
          "configured": true,
          "models": [{"id": "gemini-3.1-pro", "name": "Gemini 3.1 Pro"}],
          "defaultModel": "gemini-3.1-pro",
          "envKeys": ["GEMINI_API_KEY"]
        }
      ]
    }
    """.trimIndent()

private class RecordingRpcClient(
    val responses: MutableMap<String, String> = mutableMapOf(),
    private val failingMethods: Set<String> = emptySet(),
) : RpcClient {
    override var authToken: String? = null
    val calls = mutableListOf<Pair<String, String>>()

    override fun observeConnectionState(): Flow<BridgeConnectionState> =
        flowOf(BridgeConnectionState.Disconnected)

    override suspend fun connect(config: BridgeConfig) = Unit

    override suspend fun call(method: String, paramsJson: String): String {
        calls += method to paramsJson
        if (method in failingMethods) {
            throw RpcError(-32000, "bridge unavailable: $method", null)
        }
        return responses[method] ?: "{}"
    }

    override fun subscribe(method: String, paramsJson: String): Flow<String> = flowOf()

    override suspend fun disconnect() = Unit
}
