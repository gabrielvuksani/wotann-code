/**
 * Verifier engine — types and contracts.
 *
 * The verifier is a SECONDARY model that audits the PRIMARY model's
 * output (text, tool call, plan) and returns one of:
 *   - `pass`           — output is fine, continue
 *   - `needs-revision` — output should be reworked once
 *   - `rejected`       — output should be hard-blocked (or surfaced as warning)
 *
 * KEY INSIGHT (round 63 architect's design): WOTANN already has THREE
 * overlapping critic implementations — Guardian, PreCompletionVerifier,
 * CoVe. They share an `LlmQuery` shape but no common dispatch surface.
 * This engine UNIFIES them as named strategy plugins rather than adding
 * a fourth critic.
 *
 * Vendor-agnostic by construction: the JudgeAdapter wraps any
 * ProviderAdapter, so any of WOTANN's 22 providers can be the verifier
 * (set via VerifierConfig.verifierProvider). Threads
 * `flow: LLMFlow.CRITIC_REVIEW` through every call so cost-tracker
 * groups verifier spend separately.
 *
 * Insertion: hybrid — verifierMiddleware after the pipeline (text
 * turns) + a runtime branch before tool dispatch (tool-call turns).
 * Both paths call VerifierEngine.judge() with the appropriate artifact.
 */

import type { ProviderName } from "../core/types.js";

// ── Verdicts ────────────────────────────────────────────────

/**
 * Final outcome of a verification round. Three states only —
 * binary "valid/invalid" loses the "fix-it-once" middle ground that
 * makes Critique-style loops work (Constitutional AI, Reflexion).
 */
export type VerifierVerdict = "pass" | "needs-revision" | "rejected";

/**
 * What the engine is auditing. Built by the runtime / middleware
 * layer at the moment of dispatch and passed read-only to every
 * strategy. Keep all fields optional EXCEPT userTask + primaryResponse +
 * sessionId + turnId — those are the minimum any strategy needs.
 */
export interface VerificationArtifact {
  readonly userTask: string;
  readonly primaryResponse: string;
  readonly toolCalls?: readonly { readonly name: string; readonly input: unknown }[];
  /** Plan announced earlier in this session; used by plan-action-match. */
  readonly plan?: string;
  /** Retrieved context (RAG hits, file reads); used by faithfulness. */
  readonly retrievedContext?: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** Optional assembled diff (for code turns). */
  readonly diff?: string;
  /**
   * Active model id when the artifact was produced. When set, the engine
   * applies the model-size amplifier profile to the sampling rate —
   * tiny/small models get more verification coverage automatically
   * (a 4B local Gemma at the same `samplingRate` config gets verified
   * more often than a claude-opus-4-7 turn). Optional so existing
   * callers don't need to thread a model id through.
   */
  readonly modelId?: string;
}

/**
 * Verdict from a single strategy. The aggregator combines per-strategy
 * verdicts into the final AggregateVerdict.
 *
 * `judgeError` carries the QB#3 honest-stub signal: when the underlying
 * judge call failed (timeout, parse error, bad-subscriber), the strategy
 * MUST set `verdict: "pass"` + `judgeError: <reason>` so the engine
 * never auto-rejects on a verifier failure. This matches Guardian's
 * existing `unknown:true` pattern.
 */
export interface StrategyVerdict {
  readonly strategy: string;
  readonly verdict: VerifierVerdict;
  /** 0..1 — confidence. Aggregator weights by this. */
  readonly confidence: number;
  readonly reasoning: string;
  readonly concerns: readonly string[];
  readonly suggestedRevision?: string;
  readonly durationMs: number;
  /** Set when the judge call failed; verdict MUST be "pass" in that case. */
  readonly judgeError?: string;
}

/**
 * Combined verdict across all enabled strategies. The engine returns
 * this from `judge()`; the action policy maps it to a runtime action.
 */
export interface AggregateVerdict {
  readonly verdict: VerifierVerdict;
  /** 0..1 — combined score (mean confidence over agreeing strategies). */
  readonly score: number;
  readonly perStrategy: readonly StrategyVerdict[];
  readonly suggestedRevision?: string;
  /** True when sampler decided to skip verification this turn. */
  readonly bypassed: boolean;
  readonly totalDurationMs: number;
}

/**
 * What the runtime should DO with a verdict. Mapped from AggregateVerdict
 * by the ActionPolicy module. Three actions:
 *   - `surface` — show a warning to the user but don't block (cheap)
 *   - `revise-once` — re-query primary with the suggested revision
 *   - `block` — hard-stop the stream, return failure
 *   - `noop` — verification passed or was bypassed
 */
export type VerifierAction =
  | { readonly kind: "surface"; readonly warningText: string }
  | { readonly kind: "revise-once"; readonly correctionPrompt: string }
  | { readonly kind: "block"; readonly reason: string }
  | { readonly kind: "noop" };

// ── Strategy contract ───────────────────────────────────────

/**
 * A verification strategy. Each is a self-contained checker:
 *   - `applies(artifact)` — gate (e.g. faithfulness only fires when
 *      retrievedContext is present; plan-action-match only when both
 *      a plan AND a tool_call are present)
 *   - `buildPrompt(artifact)` — assemble the LLM judge prompt
 *   - `parse(rawJudgeOutput)` — extract a StrategyVerdict from the LLM's
 *      reply. MUST honor QB#3 (return verdict:"pass" + judgeError on
 *      parse failure)
 *
 * Strategies are stateless; they own no per-call data. The engine
 * passes a fresh artifact per call.
 */
export interface VerifierStrategy {
  readonly name: VerifierCheckName;
  applies(artifact: VerificationArtifact): boolean;
  buildPrompt(artifact: VerificationArtifact): string;
  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs">;
}

// ── Configuration ───────────────────────────────────────────

export type VerifierMode = "off" | "fast" | "balanced" | "deep" | "factual";

export type VerifierCheckName =
  | "faithfulness"
  | "safety"
  | "format"
  | "plan-action-match"
  | "hallucination"
  | "guardian"
  | "four-perspective"
  | "cove";

export type VerifierRiskGate = "off" | "high-only" | "medium-and-up";

export type VerifierActionOnReject = "surface" | "revise-once" | "block";

/**
 * User-facing config for the verifier engine. Defaults are
 * "fail-quiet": disabled by default; opt-in via WOTANN_VERIFIER=1
 * env var or `--verify=fast` CLI flag.
 *
 * Cost guardrails: samplingRate (don't verify EVERY turn), riskGate
 * (only verify high-risk turns when set), costCapUsdPerTurn (hard cap),
 * perStrategyTimeoutMs (per-call cap), maxRevisions (revise loop cap).
 */
export interface VerifierConfig {
  readonly enabled: boolean;
  readonly mode: VerifierMode;
  readonly checks: readonly VerifierCheckName[];
  readonly verifierProvider?: ProviderName;
  readonly verifierModel?: string;
  /** 0..1 — fraction of turns to verify when no risk gate triggers. */
  readonly samplingRate: number;
  readonly riskGate: VerifierRiskGate;
  /** Pass/fail cutoff; below = needs-revision/rejected per aggregator. */
  readonly threshold: number;
  readonly actionOnReject: VerifierActionOnReject;
  /** Hard cap on revise loops to prevent infinite cycles. */
  readonly maxRevisions: number;
  readonly perStrategyTimeoutMs: number;
  readonly costCapUsdPerTurn?: number;
}

/**
 * Built-in default — verifier OFF unless explicitly enabled. When
 * env var WOTANN_VERIFIER=1 is set, mode defaults to "fast" with
 * 30% sampling on high-risk turns only — cheap enough for free-tier.
 */
export const DEFAULT_VERIFIER_CONFIG: VerifierConfig = Object.freeze({
  enabled: false,
  mode: "fast",
  checks: ["faithfulness", "safety", "format"] as const,
  samplingRate: 0.3,
  riskGate: "high-only",
  threshold: 0.6,
  actionOnReject: "surface",
  maxRevisions: 1,
  perStrategyTimeoutMs: 8000,
});

// ── Engine contract ─────────────────────────────────────────

/**
 * The composition root. Owns sampler, strategies, judge adapter,
 * aggregator, action policy.
 *
 * `shouldVerify(artifact)` — read sampler decision (rate + risk gate).
 * `judge(artifact)` — run all enabled strategies in parallel, aggregate.
 * `decide(verdict)` — map AggregateVerdict to VerifierAction.
 *
 * Singleton per runtime; per-call state lives in the
 * VerificationArtifact each method receives.
 */
export interface VerifierEngine {
  shouldVerify(artifact: VerificationArtifact): boolean;
  judge(artifact: VerificationArtifact): Promise<AggregateVerdict>;
  decide(verdict: AggregateVerdict): VerifierAction;
}

/**
 * Adapter that turns a ProviderAdapter into the LLM-as-judge call shape:
 *   `(prompt: string, opts?: { timeoutMs }) => Promise<string>`
 *
 * Drains the streaming chunks into a string. Threads
 * `flow: LLMFlow.CRITIC_REVIEW` so cost-tracker attributes spend.
 * Honors timeoutMs by aborting the underlying generator.
 *
 * QB#3 honest stub: timeouts and errors propagate as a thrown error;
 * strategies catch and return verdict:"pass" + judgeError so the
 * engine never auto-rejects on verifier failure.
 */
export interface JudgeAdapter {
  query(prompt: string, opts?: { readonly timeoutMs?: number }): Promise<string>;
  /** The provider/model the adapter resolved to (for debug + cost-tracker). */
  readonly providerLabel: string;
}
