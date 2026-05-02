/**
 * Action-confidence gate — pure, side-effect-free decision function for
 * "should this proposed action execute, ask the user, or be aborted?".
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  - Anthropic Computer Use docs (May 2026):
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *    "When these classifiers identify potential prompt injections in
 *     screenshots, they will automatically steer the model to ask for
 *     user confirmation before proceeding with the next action."
 *  - OpenAI Operator computer-use guide:
 *    https://developers.openai.com/api/docs/guides/tools-computer-use
 *    Operator surfaces a `pending_safety_checks` array on each
 *     `computer_call` that the host MUST acknowledge before execution.
 *
 * BOTH frontier products gate proposed actions on a confirmation
 * channel. WOTANN's analogue: a deterministic threshold gate over an
 * `Action` plus a `confidence` score from element-resolver + an action
 * sensitivity classifier. No I/O, no LLM calls, no env reads — purely
 * a function of its inputs so it is fast, predictable, and replayable.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every type is `readonly`, decisions are values
 *   - QB#6 honest stub: never throws; returns a tagged decision union
 *   - QB#7 stateless: no module-level mutable state
 *   - QB#13 no env reads
 *   - QB#19 zombie-free: every helper is consumed by the public API
 */

// ── Types ────────────────────────────────────────────────────────────

/** Sensitivity classes — coarse grouping of action risk. */
export type ActionSensitivity = "read-only" | "navigation" | "input" | "destructive";

/** A minimal shape — the gate is decoupled from any concrete `Action`. */
export interface GateableAction {
  readonly type: string;
  readonly sensitivity: ActionSensitivity;
}

/** Bounded floating-point score in [0, 1]. */
export type Confidence = number;

/** Output decision. */
export type GateDecision =
  | { readonly verdict: "execute"; readonly reason: string }
  | { readonly verdict: "ask-user"; readonly reason: string; readonly prompt: string }
  | { readonly verdict: "abort"; readonly reason: string };

/** Per-sensitivity thresholds. Defaults match
 *  https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *  "Asking a human to confirm decisions that may result in meaningful
 *   real-world consequences ... financial transactions, ToS." */
export interface GateThresholds {
  readonly executeAbove: number;
  readonly abortBelow: number;
}

export interface GateConfig {
  readonly thresholds: Readonly<Record<ActionSensitivity, GateThresholds>>;
  /** When true, destructive actions ALWAYS go to ask-user even at
   *  confidence 1.0. Mirrors Anthropic's "human-in-the-loop for
   *  affirmative consent" guidance. */
  readonly destructiveAlwaysConfirm: boolean;
}

// ── Defaults ─────────────────────────────────────────────────────────

export const DEFAULT_GATE_CONFIG: GateConfig = Object.freeze({
  thresholds: Object.freeze({
    "read-only": Object.freeze({ executeAbove: 0.5, abortBelow: 0.1 }),
    navigation: Object.freeze({ executeAbove: 0.7, abortBelow: 0.3 }),
    input: Object.freeze({ executeAbove: 0.85, abortBelow: 0.4 }),
    destructive: Object.freeze({ executeAbove: 1.01, abortBelow: 0.5 }),
  }) as Readonly<Record<ActionSensitivity, GateThresholds>>,
  destructiveAlwaysConfirm: true,
});

// ── Helpers ──────────────────────────────────────────────────────────

/** Sanitize an input confidence to [0, 1] without throwing on NaN. */
export function clampConfidence(c: unknown): Confidence {
  if (typeof c !== "number" || !Number.isFinite(c)) return 0;
  if (c < 0) return 0;
  if (c > 1) return 1;
  return c;
}

/** Build a deterministic confirmation prompt for the user. */
export function buildPrompt(action: GateableAction, c: Confidence): string {
  const pct = Math.round(c * 100);
  return `Confirm ${action.type} (${action.sensitivity}, ${pct}% confidence)?`;
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Decide whether to execute, confirm, or abort a proposed action.
 * Pure: same inputs always produce same output.
 */
export function gateAction(
  action: GateableAction,
  confidence: unknown,
  config: GateConfig = DEFAULT_GATE_CONFIG,
): GateDecision {
  const c = clampConfidence(confidence);
  const thr = config.thresholds[action.sensitivity];

  if (config.destructiveAlwaysConfirm && action.sensitivity === "destructive") {
    if (c < thr.abortBelow) {
      return { verdict: "abort", reason: `destructive below abort floor ${thr.abortBelow}` };
    }
    return {
      verdict: "ask-user",
      reason: "destructive actions always require user confirmation",
      prompt: buildPrompt(action, c),
    };
  }

  if (c <= thr.abortBelow) {
    return { verdict: "abort", reason: `confidence ${c.toFixed(2)} below abort floor` };
  }
  if (c >= thr.executeAbove) {
    return { verdict: "execute", reason: `confidence ${c.toFixed(2)} above execute floor` };
  }
  return {
    verdict: "ask-user",
    reason: "confidence in ambiguous band — confirm with user",
    prompt: buildPrompt(action, c),
  };
}

/** Map a GateableAction's `type` to a sensitivity. Used by callers
 *  that have a typed Action but no sensitivity yet. Heuristic and
 *  conservative — defaults to "input" for unknown types. */
export function inferSensitivity(actionType: string): ActionSensitivity {
  if (
    actionType === "screenshot" ||
    actionType === "cursor_position" ||
    actionType === "screen_size"
  ) {
    return "read-only";
  }
  if (actionType === "wait" || actionType === "scroll" || actionType === "mouse_move") {
    return "read-only";
  }
  if (
    actionType === "key" ||
    actionType === "type" ||
    actionType === "click" ||
    actionType === "double_click"
  ) {
    return "input";
  }
  if (actionType === "right_click" || actionType === "drag") {
    return "input";
  }
  // Anything that mutates real-world state: bash, navigation to a
  // payment / submit URL, etc. Callers should classify upstream.
  return "input";
}
