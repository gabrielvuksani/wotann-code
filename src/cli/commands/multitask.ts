/**
 * /multitask — Cursor "fan out" plan generator.
 *
 * WHAT
 *   Cursor's `/multitask` command spawns N parallel variations of a
 *   prompt across N agents (each in its own worktree). This module
 *   does the FIRST half: generates the plan (N variation strategies
 *   applied to the prompt). The second half — actually creating
 *   worktrees and running agents — is wired in a future PR. This
 *   keeps the data-shape testable and orthogonal to the runtime.
 *
 *   Honest stub: this module declares "I produce a plan; I do NOT
 *   execute it." Following WOTANN quality bar #5 (honest stubs over
 *   silent success), the type system enforces that.
 *
 * STRATEGIES (built-in)
 *   - "verbatim"        — pass the prompt unchanged (baseline)
 *   - "decompose"       — break the prompt into sub-questions
 *   - "alternative"     — propose a different approach
 *   - "skeptical"       — challenge the prompt's assumptions
 *   - "minimal"         — find the smallest possible solution
 *   - "exhaustive"      — enumerate every edge case
 *
 * REFERENCE
 *   Round 58 competitor analysis — Cursor /multitask fan-out.
 */

// -- Types -------------------------------------------------------------------

export type MultitaskStrategy =
  | "verbatim"
  | "decompose"
  | "alternative"
  | "skeptical"
  | "minimal"
  | "exhaustive";

export interface MultitaskVariation {
  readonly strategy: MultitaskStrategy;
  readonly prompt: string;
  readonly suggestedBranchName: string;
}

export interface MultitaskPlan {
  readonly basePrompt: string;
  readonly count: number;
  readonly variations: ReadonlyArray<MultitaskVariation>;
  readonly executesNow: false;
  readonly nextStepHint: string;
}

// -- Pure helpers ------------------------------------------------------------

const STRATEGY_PROMPT_TEMPLATES: Readonly<Record<MultitaskStrategy, (p: string) => string>> =
  Object.freeze({
    verbatim: (p) => p,
    decompose: (p) =>
      `Decompose the following request into 3-5 independent sub-tasks, then solve each:\n\n${p}`,
    alternative: (p) =>
      `Propose an APPROACH that differs from the most obvious one for the following request:\n\n${p}`,
    skeptical: (p) =>
      `Before doing anything, identify the assumptions in this request that may be wrong:\n\n${p}`,
    minimal: (p) =>
      `Find the SMALLEST possible solution that satisfies this request — no extra features:\n\n${p}`,
    exhaustive: (p) => `Enumerate every edge case for this request, then handle each:\n\n${p}`,
  });

const DEFAULT_STRATEGY_ORDER: ReadonlyArray<MultitaskStrategy> = Object.freeze([
  "verbatim",
  "decompose",
  "alternative",
  "skeptical",
  "minimal",
  "exhaustive",
]);

/**
 * Slugify a prompt's first 24 chars into a branch-safe identifier.
 * Pure; deterministic. Useful for predictable worktree paths.
 */
export function slugifyForBranch(input: string, strategy: MultitaskStrategy, idx: number): string {
  const head = input
    .slice(0, 24)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const safeHead = head.length > 0 ? head : "task";
  return `multitask/${safeHead}-${strategy}-${idx}`;
}

/**
 * Choose the strategies to use for a given count. Cycles through the
 * default order if count > strategies.length, so a count of 12 yields
 * each of the 6 strategies twice.
 */
export function pickStrategies(
  count: number,
  override: ReadonlyArray<MultitaskStrategy> | null = null,
): ReadonlyArray<MultitaskStrategy> {
  const pool = override ?? DEFAULT_STRATEGY_ORDER;
  if (pool.length === 0) {
    return [];
  }
  const out: MultitaskStrategy[] = [];
  for (let i = 0; i < count; i++) {
    const picked = pool[i % pool.length];
    if (picked !== undefined) {
      out.push(picked);
    }
  }
  return Object.freeze(out);
}

// -- Main entry point --------------------------------------------------------

/**
 * Build a multitask plan. Pure. Throws RangeError on `count < 1`.
 *
 * @param prompt        the base prompt to fan out
 * @param count         how many variations to produce (>= 1)
 * @param strategies    optional explicit strategy ordering. If null,
 *                      uses DEFAULT_STRATEGY_ORDER cycled to length.
 * @returns             a MultitaskPlan; `executesNow: false` is a
 *                      type-level reminder that runtime is unwired.
 */
export function planMultitask(
  prompt: string,
  count: number,
  strategies: ReadonlyArray<MultitaskStrategy> | null = null,
): MultitaskPlan {
  if (typeof prompt !== "string" || prompt.length === 0) {
    throw new RangeError("planMultitask: prompt must be a non-empty string");
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError("planMultitask: count must be a positive integer");
  }

  const order = pickStrategies(count, strategies);
  const variations: MultitaskVariation[] = order.map((strategy, idx) => {
    const template = STRATEGY_PROMPT_TEMPLATES[strategy];
    return Object.freeze({
      strategy,
      prompt: template(prompt),
      suggestedBranchName: slugifyForBranch(prompt, strategy, idx),
    });
  });

  return Object.freeze({
    basePrompt: prompt,
    count,
    variations: Object.freeze(variations),
    executesNow: false,
    nextStepHint:
      "Pass each variation.suggestedBranchName + variation.prompt to your worktree-runner. This module DOES NOT execute.",
  });
}
