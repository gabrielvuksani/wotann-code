/**
 * Auto-compaction floor — ported from Hmbown/DeepSeek-TUI's compaction.rs
 * (the `MINIMUM_AUTO_COMPACTION_TOKENS` constant + per-model gating).
 *
 * WHAT: A token floor below which automatic compaction is refused regardless
 *   of any percentage threshold. `shouldCompact(tokensUsed, opts)` returns
 *   `false` until the floor is crossed; once crossed, it defers to
 *   `opts.threshold`.
 *
 * WHY: V4-class providers (Claude Sonnet 4.5+ / 4.6 / 4.7 with 1M context)
 *   benefit enormously from prefix-cache hits. Compaction rewrites the
 *   stable conversation prefix, which destroys the KV cache. At low token
 *   counts the prefix cache is healthy and compaction's cost (full
 *   re-prefill at miss prices) dwarfs its benefit (a tiny budget reclaim).
 *   Above the floor compaction can still be net-positive — cache is already
 *   pressured, the prefix has drifted, and freeing budget matters.
 *
 *   The 500K floor for 1M-window models matches Hmbown/DeepSeek-TUI's
 *   v0.8.11 finding: compacting before 500K used (i.e. before 50% of the
 *   window) consistently loses more on the cache miss than it gains in
 *   budget. Smaller models (Haiku, Gemma, etc.) have proportionally smaller
 *   floors.
 *
 * WHERE: Wire into the auto-compaction trigger. Before deciding to compact
 *   on tokens-used % threshold-percentage, call `shouldCompact()` to gate
 *   the decision. Manual `/compact` should bypass this floor — it's an
 *   explicit user agency override.
 *
 * HOW: Look up the model's floor in `PROVIDER_COMPACTION_FLOORS`. If the
 *   model isn't found, fall back to `default` (100K). If `tokensUsed`
 *   is below the floor, return `false`. Otherwise, return whether
 *   `tokensUsed >= opts.threshold`.
 *
 * NOTE: This module is pure data + a single function. It has no IO and no
 *   state. The compaction engine is responsible for wiring it into the
 *   real trigger path; this module only encodes the policy.
 */

/**
 * Hard floor for automatic compaction on V4-class providers (Claude Sonnet
 * 4.5+ with 1M context). Below 500K used tokens, auto-compaction is refused
 * because rewriting the prefix destroys the V4 prefix cache for negative ROI.
 *
 * Manual `/compact` bypasses this floor with explicit user agency.
 */
export const MINIMUM_AUTO_COMPACTION_TOKENS = 500_000;

/** The mandatory entries every floor table must carry. */
interface ProviderFloorTable {
  readonly "claude-opus-4-7": number;
  // Sonnet 4-6 (pre-V4) kept for back-compat with callers that still
  // ship the old slug; 4-7 (current) is the canonical key per
  // PROVIDER_DEFAULTS. Both map to the same floor.
  readonly "claude-sonnet-4-6": number;
  readonly "claude-sonnet-4-7": number;
  readonly "claude-haiku-4-5": number;
  readonly default: number;
  readonly [provider: string]: number;
}

/**
 * Per-provider compaction floor table.
 *
 * Keys are provider/model identifiers as they appear in
 * `src/providers/*` registration. The fallback `default` covers any
 * model not explicitly listed; it conservatively assumes a small (~128K)
 * context window.
 *
 * Frozen at the module level so callers can't mutate the table.
 */
export const PROVIDER_COMPACTION_FLOORS: ProviderFloorTable = Object.freeze({
  // V4 / 1M-context Claude models — 500K floor.
  "claude-opus-4-7": MINIMUM_AUTO_COMPACTION_TOKENS,
  // Canonical Sonnet 4 series — both slugs accepted; 4-7 is current,
  // 4-6 is the pre-V4 alias still emitted by older clients.
  "claude-sonnet-4-7": MINIMUM_AUTO_COMPACTION_TOKENS,
  "claude-sonnet-4-6": MINIMUM_AUTO_COMPACTION_TOKENS,
  // V3.5-class (200K context) — proportionally lower floor.
  "claude-haiku-4-5": 200_000,
  // Anything else — assume ~128K, set floor at ~80% of that.
  default: 100_000,
});

/** Options for `shouldCompact`. */
export interface ShouldCompactOptions {
  /**
   * The compaction threshold the engine wants to apply once the floor is
   * crossed. Typically a percentage of the model's context window — e.g.
   * `0.6 * windowTokens` for "compact at 60%". Pass as raw token count.
   */
  readonly threshold: number;
  /**
   * Provider / model key for looking up the floor in
   * `PROVIDER_COMPACTION_FLOORS`. If absent or not in the table, the
   * `default` floor is used.
   */
  readonly provider?: string;
}

/**
 * Decide whether to auto-compact given current token usage and the engine's
 * configured threshold.
 *
 * Returns `false` whenever `tokensUsed < floor(provider)`, even if the
 * threshold would otherwise fire. Once `tokensUsed >= floor`, returns
 * `tokensUsed >= threshold`.
 *
 * Manual compaction must NOT call this function — it should bypass the
 * floor with explicit user intent.
 */
export function shouldCompact(tokensUsed: number, opts: ShouldCompactOptions): boolean {
  const floor = floorFor(opts.provider);
  if (tokensUsed < floor) return false;
  return tokensUsed >= opts.threshold;
}

/**
 * Look up the compaction floor for a provider key.
 *
 * Returns the `default` floor if the provider is missing or unrecognised.
 * Exposed so callers can pre-compute the floor for telemetry / UI.
 */
export function floorFor(provider: string | undefined): number {
  if (provider === undefined) return PROVIDER_COMPACTION_FLOORS["default"];
  const explicit = PROVIDER_COMPACTION_FLOORS[provider];
  return explicit !== undefined ? explicit : PROVIDER_COMPACTION_FLOORS["default"];
}
