/**
 * Effort-cascade provider probe.
 *
 * Port of huggingface/ml-intern's "intern-cascade" pattern. The idea:
 * start with the cheapest/fastest model and only escalate to a more
 * capable one if the cheap one's output fails a confidence threshold
 * or the caller explicitly demands more reasoning.
 *
 * COMPOSITION
 *   - effort-cascade  → "which tier should we try first / next?" (cost-aware)
 *   - fallback-chain  → "this provider is rate-limited, who else has the same model?" (reliability)
 *   - budget-downgrader → "we're at 80% of budget, downgrade preferred model" (spend-aware)
 *
 * The three rings nest cleanly: cascade picks the *tier*, fallback-chain
 * picks the *provider* inside that tier, budget-downgrader caps the
 * highest tier we'll attempt.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — tiers point at *capability classes*, not
 *     specific providers. Caller maps tier → (provider, model).
 *   - QB#7 Per-call state — `cascadeProbe` is pure relative to inputs;
 *     no module-level mutation.
 *   - QB#11 Heuristics > LLM-as-judge — classifyEffort runs in <1ms
 *     on the request thread, never makes a network call.
 */

// ── Effort tier ────────────────────────────────────────────────

export type EffortTier = "minimal" | "low" | "medium" | "high";

export const EFFORT_ORDER: readonly EffortTier[] = ["minimal", "low", "medium", "high"];

const ORDER_INDEX: Readonly<Record<EffortTier, number>> = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
};

export function nextTier(current: EffortTier): EffortTier | null {
  const i = ORDER_INDEX[current];
  return i + 1 < EFFORT_ORDER.length ? (EFFORT_ORDER[i + 1] ?? null) : null;
}

export function tierAtLeast(a: EffortTier, b: EffortTier): boolean {
  return ORDER_INDEX[a] >= ORDER_INDEX[b];
}

// ── Prompt classification ──────────────────────────────────────

/**
 * Heuristic-only prompt classifier. No LLM call. Tuned to the prompts
 * we see most: short edits → minimal/low, deep reasoning → high. Caller
 * can pass `hints` to bias the result (e.g. an editor surface
 * always wants `low` minimum because the user is editing live code).
 */
export interface ClassifyHints {
  /** Promote the floor. Result tier will be ≥ this value. */
  readonly minTier?: EffortTier;
  /** Cap the ceiling. Result tier will be ≤ this value. */
  readonly maxTier?: EffortTier;
  /** When true, automatically bump by one tier (e.g. retry after low confidence). */
  readonly bump?: boolean;
}

const HIGH_EFFORT_KEYWORDS: readonly string[] = [
  "prove",
  "derive",
  "research",
  "design system",
  "architecture",
  "optimize",
  "benchmark",
  "compare deeply",
  "trade-off",
  "step by step",
  "chain of thought",
  "reasoning",
  "implementation plan",
  "from scratch",
  "exhaustive",
];

const MEDIUM_EFFORT_KEYWORDS: readonly string[] = [
  "refactor",
  "fix the bug",
  "explain why",
  "tradeoffs",
  "compare",
  "diff",
  "review",
  "audit",
  "implement",
  "design",
  "schema",
  "migration",
  "plan",
];

const MINIMAL_EFFORT_KEYWORDS: readonly string[] = [
  "rename",
  "format",
  "spelling",
  "typo",
  "add comment",
  "import",
  "export",
];

function clampTier(t: EffortTier, hints?: ClassifyHints): EffortTier {
  let out = t;
  if (hints?.minTier && ORDER_INDEX[out] < ORDER_INDEX[hints.minTier]) out = hints.minTier;
  if (hints?.maxTier && ORDER_INDEX[out] > ORDER_INDEX[hints.maxTier]) out = hints.maxTier;
  if (hints?.bump) {
    const next = nextTier(out);
    if (next) out = clampTier(next, { ...hints, bump: false });
  }
  return out;
}

/**
 * Returns the recommended starting tier for a prompt. Heuristic-only
 * (length + keyword bag). Empty / very short prompts → minimal; long or
 * keyword-rich prompts → medium/high.
 */
export function classifyEffort(prompt: string, hints?: ClassifyHints): EffortTier {
  const text = (prompt ?? "").trim();
  const lower = text.toLowerCase();
  if (text.length === 0) return clampTier("minimal", hints);

  const hitsHigh = countHits(lower, HIGH_EFFORT_KEYWORDS);
  if (hitsHigh >= 1) return clampTier("high", hints);

  const hitsMid = countHits(lower, MEDIUM_EFFORT_KEYWORDS);
  if (hitsMid >= 2) return clampTier("medium", hints);

  if (text.length > 1200) return clampTier("medium", hints);
  if (hitsMid === 1) return clampTier("medium", hints);

  const hitsMinimal = countHits(lower, MINIMAL_EFFORT_KEYWORDS);
  if (hitsMinimal >= 1 && text.length < 200) return clampTier("minimal", hints);

  // Tight cutoff for the minimal tier: only very short prompts with no
  // keyword signal go straight to minimal. Short questions like
  // "how do I read a file in node?" (≈30 chars) belong on the low tier.
  if (text.length < 25) return clampTier("minimal", hints);
  return clampTier("low", hints);
}

function countHits(lower: string, keywords: readonly string[]): number {
  let count = 0;
  for (const k of keywords) {
    if (lower.includes(k)) count++;
  }
  return count;
}

// ── Cascade probe ──────────────────────────────────────────────

export interface ProbeAttempt<TResponse> {
  readonly tier: EffortTier;
  readonly ok: boolean;
  readonly response: TResponse | null;
  readonly confidence: number;
  readonly error: string | null;
  readonly elapsedMs: number;
}

export interface ProbeResult<TResponse> {
  /** Tier the cascade started with (after hints applied). */
  readonly startingTier: EffortTier;
  /** Tier of the successful attempt, or last attempted on failure. */
  readonly finalTier: EffortTier;
  /** Final response, or null when every tier failed. */
  readonly response: TResponse | null;
  /** True when the cascade returned an acceptable response. */
  readonly ok: boolean;
  /** All attempts in order. The last entry's `tier` equals `finalTier`. */
  readonly attempts: readonly ProbeAttempt<TResponse>[];
}

export interface CascadeOptions {
  /** Optional explicit starting tier; overrides classifier. */
  readonly tier?: EffortTier;
  /**
   * Stop escalating once an attempt's confidence ≥ this. Default 0.7.
   * Pass 0 to accept the first non-error attempt regardless of confidence.
   */
  readonly confidenceThreshold?: number;
  /**
   * Cap the highest tier the cascade will attempt. Useful when the
   * budget-downgrader has already capped to "fast".
   */
  readonly maxTier?: EffortTier;
}

export type ProbeCallback<TResponse> = (tier: EffortTier) => Promise<{
  readonly ok: boolean;
  readonly response: TResponse | null;
  readonly confidence?: number;
  readonly error?: string | null;
}>;

/**
 * Walk the effort ladder calling `tryCallback(tier)` until one returns
 * an `ok` response with confidence ≥ threshold. Lower-tier failures are
 * recorded as attempts; the result reports the full trace plus the final
 * outcome. Designed to be wrapped by callers that map (tier) → (model,
 * provider) — this module is provider-agnostic.
 *
 * Pass either a prompt string (the cascade will classify) or `null`
 * combined with `options.tier` (caller-supplied starting tier).
 */
export async function cascadeProbe<TResponse>(
  prompt: string | null,
  options: CascadeOptions,
  tryCallback: ProbeCallback<TResponse>,
): Promise<ProbeResult<TResponse>> {
  const threshold =
    typeof options.confidenceThreshold === "number" ? options.confidenceThreshold : 0.7;
  const startTier =
    options.tier ??
    (typeof prompt === "string"
      ? classifyEffort(prompt, options.maxTier ? { maxTier: options.maxTier } : undefined)
      : "low");

  const attempts: ProbeAttempt<TResponse>[] = [];
  let tier: EffortTier | null = clampTier(
    startTier,
    options.maxTier ? { maxTier: options.maxTier } : undefined,
  );
  let lastResponse: TResponse | null = null;
  let lastTier: EffortTier = tier;
  let okFinal = false;

  while (tier !== null) {
    const start = Date.now();
    const reply = await tryCallback(tier);
    const elapsed = Date.now() - start;
    const conf =
      typeof reply.confidence === "number" && reply.confidence >= 0 && reply.confidence <= 1
        ? reply.confidence
        : reply.ok
          ? 1.0
          : 0;
    const attempt: ProbeAttempt<TResponse> = {
      tier,
      ok: reply.ok,
      response: reply.response,
      confidence: conf,
      error: reply.error ?? null,
      elapsedMs: elapsed,
    };
    attempts.push(attempt);
    lastTier = tier;

    if (reply.ok && conf >= threshold) {
      lastResponse = reply.response;
      okFinal = true;
      break;
    }

    // Even on partial success (ok but low confidence), keep the response
    // so the caller can still see the best-so-far value if higher tiers
    // also fail.
    if (reply.ok && reply.response !== null) {
      lastResponse = reply.response;
    }

    if (options.maxTier && !tierAtLeast(options.maxTier, tier)) break;
    tier = nextTier(tier);
    if (tier && options.maxTier && !tierAtLeast(options.maxTier, tier)) break;
  }

  return {
    startingTier: startTier,
    finalTier: lastTier,
    response: lastResponse,
    ok: okFinal,
    attempts: Object.freeze(attempts),
  };
}

// ── Tier mappings (default profile) ────────────────────────────

/**
 * Default tier → model-class mapping. Callers that want to override
 * (e.g. local-only, or self-hosted aliasing) pass their own map. The
 * "class" string aligns with budget-downgrader's `ModelTierLevel`
 * (frontier > fast > small > free) so the two modules can converge on
 * the same model resolution function.
 *
 * The mapping is intentionally one-to-many — the cascade picks the
 * first available class member; concrete provider/model resolution is
 * the caller's responsibility.
 */
export const DEFAULT_TIER_CLASSES: Readonly<Record<EffortTier, readonly string[]>> = {
  minimal: ["small", "free"],
  low: ["fast", "small"],
  medium: ["fast", "frontier"],
  high: ["frontier"],
} as const;
