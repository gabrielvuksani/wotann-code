package com.wotann.android.domain.providers

import com.wotann.android.domain.agents.ProviderRung

/**
 * A single provider model — e.g. Anthropic's claude-sonnet-4 or
 * OpenAI's gpt-4o. Pulled from the desktop's catalog over the
 * bridge, NOT hardcoded here.
 */
data class ProviderModel(
    val provider: String,           // "anthropic", "openai", "google", …
    val modelId: String,            // "claude-sonnet-4", "gpt-4o-mini", …
    val displayName: String,        // "Claude Sonnet 4"
    val rung: ProviderRung,         // Bargain / Workhorse / Frontier / …
    val contextWindowTokens: Long,  // 200_000, 1_000_000, …
    val inputCostPerMillionTokens: Double,
    val outputCostPerMillionTokens: Double,
    val supportsStreaming: Boolean,
    val supportsTools: Boolean,
    val supportsVision: Boolean,
    val supportsThinking: Boolean,
)

/**
 * The full ladder snapshot. Refreshed on connection to the desktop
 * and cached locally for offline rendering.
 */
data class ProviderLadder(
    val models: List<ProviderModel>,
    val refreshedAtMillis: Long,
)

data class FeatureRungChoice(
    val feature: String,            // "chat", "workshop", "review", …
    val defaultRung: ProviderRung,
    val userOverride: ProviderRung?,
)
