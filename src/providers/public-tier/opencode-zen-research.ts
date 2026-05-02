/**
 * OpenCode Zen — research metadata only (NOT an adapter).
 *
 * Web research evidence (verified 2026-05-01):
 *   Sources:
 *     - https://opencode.ai/zen
 *     - https://opencode.ai/docs/zen/
 *     - https://opencode.ai/docs/providers/
 *
 *   Verbatim from the docs: "You sign in to OpenCode Zen, add your
 *   billing details, and copy your API key." — and: "You are charged
 *   per request and you can add credits to your account."
 *
 *   So OpenCode Zen REQUIRES signup + billing + API key. It is NOT an
 *   anonymous tier. There is no path for WOTANN to proxy these models
 *   without each user creating their own OpenCode account.
 *
 *   The "free models" mentioned in marketing copy (e.g. Big-P, MiMo V2
 *   Pro Free, MiniMax M2.5 Free) are FREE-TO-USE-ONCE-AUTHENTICATED,
 *   not free-without-signup.
 *
 *   Endpoints (all require Bearer token):
 *     - https://opencode.ai/zen/v1/responses          (OpenAI Responses API)
 *     - https://opencode.ai/zen/v1/messages           (Anthropic Messages API)
 *     - https://opencode.ai/zen/v1/chat/completions   (OpenAI chat-completions)
 *     - https://opencode.ai/zen/v1/models/{id}        (Google models)
 *
 * Why this file exists:
 *   The user asked us to investigate OpenCode Zen as a candidate for the
 *   no-key public tier. The investigation said NO — it's signup-gated.
 *   This module captures the finding so future PRs can decide whether
 *   to add a SIGNUP-GATED OpenCode Zen adapter (parallel to OpenRouter)
 *   without re-doing the research.
 *
 *   Pure data — exports a typed metadata record. No fs, no network, no
 *   adapter. Imported only by tests and by the documentation generator.
 */

export interface PublicTierResearchEntry {
  /** Stable id for cross-referencing in PRs and audits. */
  readonly id: string;
  /** Human label. */
  readonly label: string;
  /** Marketing/docs URL the research is sourced from. */
  readonly sourceUrl: string;
  /** Date the research was last verified (ISO date). */
  readonly verifiedOn: string;
  /** Whether the service offers a no-signup, no-key anonymous tier. */
  readonly anonymousTier: boolean;
  /** When `anonymousTier` is false, why we can't proxy. */
  readonly reason: string;
  /** Endpoint URLs surfaced in the docs (for future authenticated adapter). */
  readonly endpoints: readonly string[];
  /** Models or model families surfaced in the docs. */
  readonly knownModels: readonly string[];
  /** Where a future adapter would live, if added. */
  readonly futureAdapterPath: string;
}

export const OPENCODE_ZEN_RESEARCH: PublicTierResearchEntry = {
  id: "opencode-zen",
  label: "OpenCode Zen",
  sourceUrl: "https://opencode.ai/docs/zen/",
  verifiedOn: "2026-05-01",
  anonymousTier: false,
  reason:
    "OpenCode Zen requires signup, billing details, and an API key. " +
    "Free-tier models (e.g. Big-P, MiMo V2 Pro Free, MiniMax M2.5 Free) " +
    "are free-after-signup, not free-without-signup. We cannot proxy " +
    "without each user creating their own account.",
  endpoints: [
    "https://opencode.ai/zen/v1/responses",
    "https://opencode.ai/zen/v1/messages",
    "https://opencode.ai/zen/v1/chat/completions",
    "https://opencode.ai/zen/v1/models",
  ],
  knownModels: ["big-p", "mimo-v2-pro-free", "minimax-m2.5-free"],
  futureAdapterPath: "src/providers/opencode-zen-adapter.ts",
};
