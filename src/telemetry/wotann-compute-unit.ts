/**
 * WCU — WOTANN Compute Unit (Devin ACU equivalent).
 *
 * WHAT
 *   Devin and a few other agentic platforms bill in "ACUs" — a single
 *   normalized number that mixes input tokens, output tokens, tool
 *   calls, and wall-clock time. WCU is WOTANN's local equivalent: a
 *   pure function that returns a fractional number for any agent run.
 *
 * FORMULA (default weights — all configurable)
 *   1 WCU =
 *     1000 input tokens          (weighted by inputPerWcu)
 *   + 500 output tokens          (weighted by outputPerWcu)
 *   +   5 tool calls             (weighted by toolPerWcu)
 *   +  60 seconds wall-clock     (weighted by wallClockMsPerWcu)
 *   ✕ modelTier multiplier       (haiku 0.5x, sonnet 1.0x, opus 2.5x)
 *
 *   Returns a NUMBER (fractional WCU). Caller decides how to
 *   surface it (e.g. "0.42 WCU" in cost-preview, sum into daily total,
 *   etc.).
 *
 * THIS MODULE
 *   Pure. Total. No I/O. No process.env reads. The default weights
 *   are exported as `DEFAULT_WCU_WEIGHTS` so callers can override
 *   any subset.
 *
 * REFERENCE
 *   Round 58 competitor analysis — Devin WCU/ACU.
 */

// -- Types -------------------------------------------------------------------

export type ModelTier = "haiku" | "sonnet" | "opus" | "local";

export interface WcuInputs {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly toolCalls: number;
  readonly wallClockMs: number;
  readonly modelTier: ModelTier;
}

/**
 * Per-axis WCU weights. Each weight is "how many of this resource
 * equals 1 WCU" — so larger numbers mean cheaper.
 */
export interface WcuWeights {
  readonly inputPerWcu: number;
  readonly outputPerWcu: number;
  readonly toolPerWcu: number;
  readonly wallClockMsPerWcu: number;
}

/**
 * Default weights. The numbers are chosen so a typical 10k-input /
 * 2k-output / 8 tool-call / 90s Sonnet run lands near 1 WCU.
 */
export const DEFAULT_WCU_WEIGHTS: WcuWeights = Object.freeze({
  inputPerWcu: 1000,
  outputPerWcu: 500,
  toolPerWcu: 5,
  wallClockMsPerWcu: 60_000,
});

/**
 * Per-tier multipliers — Opus is heavier, Haiku and local are lighter.
 */
export const DEFAULT_TIER_MULTIPLIERS: Readonly<Record<ModelTier, number>> = Object.freeze({
  haiku: 0.5,
  sonnet: 1.0,
  opus: 2.5,
  local: 0.25,
});

// -- Pure helpers ------------------------------------------------------------

/**
 * Validate raw WCU inputs. Returns null on valid inputs, an error
 * string otherwise.
 */
export function validateWcuInputs(i: WcuInputs): string | null {
  if (!Number.isFinite(i.inputTokens) || i.inputTokens < 0)
    return "inputTokens must be a non-negative finite number";
  if (!Number.isFinite(i.outputTokens) || i.outputTokens < 0)
    return "outputTokens must be a non-negative finite number";
  if (!Number.isFinite(i.toolCalls) || i.toolCalls < 0)
    return "toolCalls must be a non-negative finite number";
  if (!Number.isFinite(i.wallClockMs) || i.wallClockMs < 0)
    return "wallClockMs must be a non-negative finite number";
  if (!(i.modelTier in DEFAULT_TIER_MULTIPLIERS)) return `unknown modelTier: "${i.modelTier}"`;
  return null;
}

// -- Main entry point --------------------------------------------------------

/**
 * Compute fractional WCU for a run. Pure.
 *
 * Throws RangeError on invalid inputs (per WOTANN's
 * "honest stubs over silent success" quality bar).
 */
export function computeWcu(
  inputs: WcuInputs,
  weights: WcuWeights = DEFAULT_WCU_WEIGHTS,
  tierMultipliers: Readonly<Record<ModelTier, number>> = DEFAULT_TIER_MULTIPLIERS,
): number {
  const err = validateWcuInputs(inputs);
  if (err !== null) {
    throw new RangeError(`computeWcu: ${err}`);
  }
  if (
    weights.inputPerWcu <= 0 ||
    weights.outputPerWcu <= 0 ||
    weights.toolPerWcu <= 0 ||
    weights.wallClockMsPerWcu <= 0
  ) {
    throw new RangeError("computeWcu: every weight must be > 0");
  }

  const inputComponent = inputs.inputTokens / weights.inputPerWcu;
  const outputComponent = inputs.outputTokens / weights.outputPerWcu;
  const toolComponent = inputs.toolCalls / weights.toolPerWcu;
  const wallComponent = inputs.wallClockMs / weights.wallClockMsPerWcu;

  const raw = inputComponent + outputComponent + toolComponent + wallComponent;
  const multiplier = tierMultipliers[inputs.modelTier];
  return raw * multiplier;
}

/**
 * Compute a per-axis breakdown — useful for cost-preview UIs that
 * want to show "60% of this run was output tokens".
 */
export interface WcuBreakdown {
  readonly input: number;
  readonly output: number;
  readonly tool: number;
  readonly wallClock: number;
  readonly tierMultiplier: number;
  readonly total: number;
}

export function computeWcuBreakdown(
  inputs: WcuInputs,
  weights: WcuWeights = DEFAULT_WCU_WEIGHTS,
  tierMultipliers: Readonly<Record<ModelTier, number>> = DEFAULT_TIER_MULTIPLIERS,
): WcuBreakdown {
  const err = validateWcuInputs(inputs);
  if (err !== null) {
    throw new RangeError(`computeWcuBreakdown: ${err}`);
  }
  const multiplier = tierMultipliers[inputs.modelTier];
  const input = (inputs.inputTokens / weights.inputPerWcu) * multiplier;
  const output = (inputs.outputTokens / weights.outputPerWcu) * multiplier;
  const tool = (inputs.toolCalls / weights.toolPerWcu) * multiplier;
  const wallClock = (inputs.wallClockMs / weights.wallClockMsPerWcu) * multiplier;
  return Object.freeze({
    input,
    output,
    tool,
    wallClock,
    tierMultiplier: multiplier,
    total: input + output + tool + wallClock,
  });
}
