/**
 * consecutive-error-counter — Per-tool error escalation policy.
 *
 * Port of factor #9 from humanlayer/12-factor-agents:
 *   https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-09-compact-errors.md
 *
 * The motivation:
 *   When the same tool fails N times in a row with the same error
 *   type, the agent should ESCALATE — stop the loop, surface the
 *   error to a human, and ask for clarification. Without this, agents
 *   silently spin on broken tools (rate-limited APIs, missing files,
 *   permission denials) and burn budget without making progress.
 *
 * The 12-factor pattern recommends a 3-attempt cap with explicit
 * escalation. WOTANN's existing `tool-pattern-detector.ts` watches for
 * argument similarity but has no per-tool error counter — this module
 * complements it.
 *
 * Quality bars:
 *   - QB#1 immutable: state is opaque + frozen; updates return new state
 *   - QB#3 honest: returns a tagged decision (continue|escalate); never
 *     throws
 *   - QB#7 stateless: caller threads state; module holds nothing
 *   - QB#11 sibling-site: composes with tool-pattern-detector; doesn't
 *     duplicate its tool-call shape
 *
 * Wire example:
 *   ```typescript
 *   let counter = createCounter({ threshold: 3 });
 *   for await (const result of toolLoop) {
 *     counter = recordOutcome(counter, result.toolName, result.error);
 *     const decision = checkEscalation(counter, result.toolName);
 *     if (decision.action === "escalate") {
 *       surfaceToHuman(decision.reason);
 *       break;
 *     }
 *   }
 *   ```
 */

// ── Public types ─────────────────────────────────────────────────────

export interface CounterState {
  /** Per-tool consecutive-error counts. Reset on success. */
  readonly counts: ReadonlyMap<string, number>;
  /** Per-tool last-error message (for escalation context). */
  readonly lastErrors: ReadonlyMap<string, string>;
  /** Threshold above which escalation fires. */
  readonly threshold: number;
}

export type EscalationDecision =
  | {
      readonly action: "continue";
      readonly reason: string;
    }
  | {
      readonly action: "escalate";
      readonly toolName: string;
      readonly errorCount: number;
      readonly lastError: string;
      readonly reason: string;
    };

export interface CounterConfig {
  /** Default 3 — matches 12-factor recommendation. */
  readonly threshold?: number;
}

// ── Constructor ──────────────────────────────────────────────────────

export function createCounter(config: CounterConfig = {}): CounterState {
  const threshold = config.threshold !== undefined ? Math.max(1, Math.floor(config.threshold)) : 3;
  return Object.freeze({
    counts: new Map<string, number>(),
    lastErrors: new Map<string, string>(),
    threshold,
  });
}

// ── Recording ────────────────────────────────────────────────────────

/**
 * Record a tool's outcome. On error, increment the counter; on success,
 * reset the counter for that tool. Returns a NEW state.
 */
export function recordOutcome(state: CounterState, toolName: string, error?: string): CounterState {
  const newCounts = new Map(state.counts);
  const newErrors = new Map(state.lastErrors);

  if (error === undefined || error === null || error === "") {
    // Success — reset.
    newCounts.delete(toolName);
    newErrors.delete(toolName);
  } else {
    // Failure — increment.
    const prev = newCounts.get(toolName) ?? 0;
    newCounts.set(toolName, prev + 1);
    newErrors.set(toolName, error);
  }

  return Object.freeze({
    counts: newCounts,
    lastErrors: newErrors,
    threshold: state.threshold,
  });
}

// ── Decision ─────────────────────────────────────────────────────────

/**
 * Check whether the given tool has crossed the escalation threshold.
 * Pure: same inputs always produce the same output.
 */
export function checkEscalation(state: CounterState, toolName: string): EscalationDecision {
  const count = state.counts.get(toolName) ?? 0;
  if (count < state.threshold) {
    return Object.freeze({
      action: "continue",
      reason: `${toolName} has ${count} consecutive errors (threshold ${state.threshold})`,
    });
  }
  const lastError = state.lastErrors.get(toolName) ?? "";
  return Object.freeze({
    action: "escalate",
    toolName,
    errorCount: count,
    lastError,
    reason:
      `${toolName} failed ${count} times in a row with: "${lastError}". ` +
      `Surface to human for clarification — agent loop should stop.`,
  });
}

/**
 * Check ALL tools — returns the FIRST tool that crossed the threshold,
 * or `continue` if none. Useful when the caller wants a single check
 * across the whole tool surface.
 */
export function checkAnyEscalation(state: CounterState): EscalationDecision {
  for (const [toolName, count] of state.counts) {
    if (count >= state.threshold) {
      return checkEscalation(state, toolName);
    }
  }
  return Object.freeze({
    action: "continue",
    reason: "no tool has crossed the escalation threshold",
  });
}

// ── Reset ────────────────────────────────────────────────────────────

/** Reset a single tool's counter — useful after human intervention. */
export function resetTool(state: CounterState, toolName: string): CounterState {
  const newCounts = new Map(state.counts);
  const newErrors = new Map(state.lastErrors);
  newCounts.delete(toolName);
  newErrors.delete(toolName);
  return Object.freeze({
    counts: newCounts,
    lastErrors: newErrors,
    threshold: state.threshold,
  });
}

/** Reset all counters — useful after a fresh task starts. */
export function resetAll(state: CounterState): CounterState {
  return Object.freeze({
    counts: new Map<string, number>(),
    lastErrors: new Map<string, string>(),
    threshold: state.threshold,
  });
}

// ── Compaction (per 12-factor "compact errors") ──────────────────────

/**
 * Build a compact error report for inclusion in the agent's context
 * window. The 12-factor pattern recommends a single line per tool with
 * the latest error rather than the full error history.
 */
export function compactErrors(state: CounterState): string {
  if (state.counts.size === 0) return "";
  const lines: string[] = [];
  for (const [tool, count] of state.counts) {
    const err = state.lastErrors.get(tool) ?? "";
    const truncatedErr = err.length > 200 ? err.slice(0, 197) + "..." : err;
    lines.push(`- ${tool}: ${count}x consecutive errors. Latest: "${truncatedErr}"`);
  }
  return lines.join("\n");
}
