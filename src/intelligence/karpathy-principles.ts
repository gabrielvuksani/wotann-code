/**
 * Karpathy Principles — port of andrej-karpathy-skills (multica-ai) CLAUDE.md
 * into a programmatic preamble injector.
 *
 * The source skill is a single Markdown file that prepends four engineering-
 * discipline rules to every coding turn: Think-Before-Coding,
 * Simplicity-First, Surgical-Changes, Goal-Driven-Execution. WOTANN's
 * skill registry already loads the Markdown form for interactive use; this
 * module exposes the same content as data so prompt-builders, plan-mode
 * adapters, and the cli's preamble pipeline can inject the four principles
 * without re-reading the Markdown file on every turn.
 *
 * The applies-or-not heuristic mirrors how the skill is meant to be used:
 *   - refactor / api-design / architecture tasks always get the preamble
 *   - tasks touching 3+ files get the preamble (drive-by refactor risk)
 *   - tasks with >200 LOC get the preamble (think-before-coding leverage)
 *   - trivial edits skip the preamble (one-line typos, README fixes)
 *
 * Returning `applies: false` with a reason lets the caller log WHY the
 * preamble didn't fire — debugging "the agent ignored Karpathy" is a real
 * support burden and the reason field shortcuts it.
 *
 * Quality bars:
 *   - QB#6: when applies is false, we return a typed reason — never
 *     silently noop.
 *   - QB#7: pure function; no module-level state, no I/O.
 *   - Output is Object.freeze-d so consumers can't mutate the principles
 *     array and propagate edits across call sites.
 */

// ── Types ─────────────────────────────────────────────────

export type KarpathyTaskKind =
  | "refactor"
  | "api-design"
  | "architecture"
  | "bugfix"
  | "feature"
  | "research"
  | "other";

export interface KarpathyContext {
  readonly taskKind: KarpathyTaskKind;
  readonly fileCount: number;
  readonly lineCount?: number;
}

export interface KarpathyPrinciplesPreamble {
  readonly principles: readonly string[];
  readonly applies: boolean;
  readonly reason?: string;
}

// ── The Four Principles ──────────────────────────────────

/**
 * The four principles, expressed as one-line action prompts so a downstream
 * prompt builder can drop them into a system-prompt section without further
 * transformation. The full Markdown skill (skills/karpathy-principles/SKILL.md
 * upstream — andrej-karpathy-skills) carries the long-form rationale.
 */
const PRINCIPLES: readonly string[] = Object.freeze([
  "Think-Before-Coding — State the goal. Sketch the approach. Identify the smallest correct change.",
  "Simplicity-First — Prefer the simpler solution. Add complexity only when forced.",
  "Surgical-Changes — Touch the minimum number of files. No drive-by refactors.",
  "Goal-Driven-Execution — Verify the goal is met before claiming done. Show evidence.",
]);

// ── Thresholds (export for test introspection) ──────────────

/** Tasks at or above this file count get the preamble. */
export const KARPATHY_FILE_COUNT_THRESHOLD = 3 as const;

/** Tasks at or above this line count get the preamble. */
export const KARPATHY_LINE_COUNT_THRESHOLD = 200 as const;

/** Task kinds that always trigger the preamble. */
const HIGH_LEVERAGE_KINDS: ReadonlySet<KarpathyTaskKind> = new Set<KarpathyTaskKind>([
  "refactor",
  "api-design",
  "architecture",
]);

// ── Gate ──────────────────────────────────────────────────

/**
 * Decide whether the Karpathy preamble applies to the current task. Returns
 * the principles array unconditionally so callers that want to ALWAYS show
 * them can ignore the `applies` flag; the gate is advice, not enforcement.
 */
export function injectKarpathyPreamble(ctx: KarpathyContext): KarpathyPrinciplesPreamble {
  // Type-narrow the inputs before checking thresholds — bad inputs are an
  // explicit "does not apply" rather than a thrown error. The caller is
  // typically a prompt builder, and a thrown error here would block the
  // whole turn for what is effectively a metadata problem.
  if (!isValidContext(ctx)) {
    return freezePreamble({
      principles: PRINCIPLES,
      applies: false,
      reason: "Invalid context (taskKind/fileCount out of range)",
    });
  }

  if (HIGH_LEVERAGE_KINDS.has(ctx.taskKind)) {
    return freezePreamble({
      principles: PRINCIPLES,
      applies: true,
      reason: `taskKind="${ctx.taskKind}" is a high-leverage kind`,
    });
  }

  if (ctx.fileCount >= KARPATHY_FILE_COUNT_THRESHOLD) {
    return freezePreamble({
      principles: PRINCIPLES,
      applies: true,
      reason: `fileCount=${ctx.fileCount} >= ${KARPATHY_FILE_COUNT_THRESHOLD}`,
    });
  }

  if (typeof ctx.lineCount === "number" && ctx.lineCount > KARPATHY_LINE_COUNT_THRESHOLD) {
    return freezePreamble({
      principles: PRINCIPLES,
      applies: true,
      reason: `lineCount=${ctx.lineCount} > ${KARPATHY_LINE_COUNT_THRESHOLD}`,
    });
  }

  return freezePreamble({
    principles: PRINCIPLES,
    applies: false,
    reason: `Trivial change (taskKind="${ctx.taskKind}", fileCount=${ctx.fileCount}, lineCount=${ctx.lineCount ?? "n/a"})`,
  });
}

// ── Internals ─────────────────────────────────────────────

function isValidContext(ctx: KarpathyContext): boolean {
  if (typeof ctx.fileCount !== "number" || !Number.isFinite(ctx.fileCount) || ctx.fileCount < 0) {
    return false;
  }
  if (
    ctx.lineCount !== undefined &&
    (typeof ctx.lineCount !== "number" || !Number.isFinite(ctx.lineCount) || ctx.lineCount < 0)
  ) {
    return false;
  }
  // taskKind is statically typed but at the runtime boundary callers may
  // still pass an unexpected string (deserialized JSON, etc.). Treat any
  // unknown string as "other" by tolerating it — return false only when
  // it's not a string at all.
  return typeof ctx.taskKind === "string" && ctx.taskKind.length > 0;
}

function freezePreamble(p: {
  readonly principles: readonly string[];
  readonly applies: boolean;
  readonly reason?: string;
}): KarpathyPrinciplesPreamble {
  return Object.freeze({
    principles: p.principles,
    applies: p.applies,
    reason: p.reason,
  });
}
