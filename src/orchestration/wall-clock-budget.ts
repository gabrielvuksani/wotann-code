/**
 * wall-clock-budget — Replit Agent 3's 200-minute autopilot cap, with
 * subagent-fork escape hatch.
 *
 * Replit Agent 3's autopilot runs up to 200 wall-clock minutes per
 * task; near the cap it forks a sub-agent so progress isn't lost when
 * the timer expires. WOTANN's flavour is a pure budget calculator —
 * given a start time, a cap, and a fork threshold (as a percentage),
 * answer:
 *   - what fraction of the budget has elapsed?
 *   - should we fork now?
 *   - has the budget expired?
 *
 * Distinct from src/intelligence/wall-clock-budget.ts which is the
 * INTELLIGENCE-layer budget tracker (per-step deadlines for individual
 * LLM calls). This module is the OUTER autopilot deadline — different
 * concept, different consumer.
 *
 * Pure module: every function takes `now` as an argument so tests
 * stay deterministic. No Date.now() calls inside this module.
 */

// ── Public types ────────────────────────────────────────────

export interface WallClockBudget {
  /** Unix-ms timestamp the autopilot run started. */
  readonly startedAt: number;
  /** Hard cap in milliseconds. Replit's default is 200 * 60_000. */
  readonly capMs: number;
  /**
   * Fork threshold as a fraction of the cap (0..1). When elapsed/cap
   * exceeds this, the orchestrator should spin up a successor agent
   * to inherit the work. Default 0.85 leaves ~15% headroom.
   */
  readonly forkAtPct: number;
}

// ── Pure calculators ─────────────────────────────────────

/**
 * Construct a budget. Pure factory — useful for tests so we always
 * exercise the same shape.
 */
export function makeBudget(startedAt: number, capMs: number, forkAtPct = 0.85): WallClockBudget {
  if (!Number.isFinite(capMs) || capMs <= 0) {
    throw new Error("capMs must be a positive finite number");
  }
  if (!Number.isFinite(forkAtPct) || forkAtPct <= 0 || forkAtPct > 1) {
    throw new Error("forkAtPct must be a number in (0, 1]");
  }
  return Object.freeze({ startedAt, capMs, forkAtPct });
}

/**
 * Fraction of the cap that has elapsed at `now`. Always returns a
 * non-negative number; clamped to 0 if `now < startedAt` (clock skew).
 */
export function pctElapsed(budget: WallClockBudget, now: number): number {
  const elapsed = now - budget.startedAt;
  if (elapsed <= 0) return 0;
  return elapsed / budget.capMs;
}

/**
 * True iff the elapsed fraction exceeds the fork threshold but the
 * budget hasn't fully expired yet. The "yet" matters — once expired,
 * the caller stops, it doesn't fork-and-continue.
 */
export function shouldFork(budget: WallClockBudget, now: number): boolean {
  const pct = pctElapsed(budget, now);
  return pct >= budget.forkAtPct && pct < 1;
}

/**
 * True iff the elapsed time meets or exceeds the cap.
 */
export function expired(budget: WallClockBudget, now: number): boolean {
  return now - budget.startedAt >= budget.capMs;
}

/**
 * Milliseconds remaining in the budget. Negative if expired. Pure.
 */
export function remainingMs(budget: WallClockBudget, now: number): number {
  return budget.capMs - (now - budget.startedAt);
}

/**
 * The classic Replit cap: 200 minutes, fork at 85%. Convenience
 * factory so callers don't have to remember the constants.
 */
export function replitDefaultBudget(startedAt: number): WallClockBudget {
  return makeBudget(startedAt, 200 * 60_000, 0.85);
}
