/**
 * Follow-up chips v2 — context-aware suggestion engine inspired by
 * Cherry Studio / cherry-studio's post-response "next step" chips.
 *
 * WHAT
 *   Pure-logic suggestion engine that, given:
 *     - the user's last turn (intent)
 *     - the assistant's last turn (output)
 *     - the conversation kind (chat / build / debug / research / explore)
 *     - which features the host harness exposes
 *   produces a small ranked list of FOLLOW-UP CHIPS (short user-facing
 *   strings the user can tap to continue). Three shapes are supported:
 *     - "ask"     — natural-language continuation prompt
 *     - "command" — invoke a wotann CLI sub-command (e.g. /verify)
 *     - "skill"   — load a named skill
 *
 * WHY
 *   `src/ui/follow-ups.ts` is the OWNER of the live UI hook (different
 *   agent owns it; we don't touch it). This file is the COMPLEMENTARY
 *   intelligence layer — heuristic ranking, scoring, dedupe, capping —
 *   that feeds richer chip candidates to the UI layer when it asks.
 *
 * QUALITY BARS
 *   QB #6  honest stubs over silent success — empty inputs return
 *          `[]` rather than fabricating chips.
 *   QB #7  zero module-level mutation — the rule list is frozen.
 *   QB #13 zero `process.env` reads.
 *
 * Provider-agnostic; no LLM calls. Pure regex + keyword heuristics.
 */

// ── Types ─────────────────────────────────────────────────

export type ConversationKind = "chat" | "build" | "debug" | "research" | "explore";

export type ChipKind = "ask" | "command" | "skill";

export interface FollowUpChip {
  readonly kind: ChipKind;
  /** Short user-visible label (≤40 chars recommended). */
  readonly label: string;
  /** What the harness should run when the chip is selected. */
  readonly action: string;
  /** Match score in [0, 1]; chips with score < threshold are dropped. */
  readonly score: number;
  /** Stable identifier — used for dedupe and telemetry. */
  readonly ruleId: string;
}

export interface ChipContext {
  readonly userTurn: string;
  readonly assistantTurn: string;
  readonly kind: ConversationKind;
  /** Lower-case feature flags exposed by the host (e.g. "verify", "voice"). */
  readonly enabledFeatures: ReadonlyArray<string>;
}

export interface ChipsOptions {
  /** Maximum chips to return. Default 4. */
  readonly maxChips?: number;
  /** Minimum score threshold. Default 0.3. */
  readonly minScore?: number;
}

/** A heuristic rule that may emit one chip given the context. */
interface ChipRule {
  readonly id: string;
  readonly evaluate: (ctx: ChipContext) => FollowUpChip | null;
}

// ── Helpers ───────────────────────────────────────────────

const HAS_CODE_FENCE = /```[\s\S]*?```/;
const HAS_ERROR_SIGNAL = /\b(error|exception|failed|stack trace)\b/i;
const HAS_TODO_LIST = /(?:^|\n)\s*[-*]\s+\[\s?\]/;
const HAS_QUESTION = /\?\s*$/;
const HAS_FILE_REF = /(?:src\/|tests\/|\.\/|\b\w+\.(ts|tsx|js|jsx|md|json))/;

function featureEnabled(ctx: ChipContext, feature: string): boolean {
  return ctx.enabledFeatures.some((f) => f.toLowerCase() === feature);
}

// ── Rules ─────────────────────────────────────────────────

const RULES: readonly ChipRule[] = Object.freeze([
  // Verify after code generation
  {
    id: "verify-after-code",
    evaluate: (ctx) => {
      if (!HAS_CODE_FENCE.test(ctx.assistantTurn)) return null;
      if (!featureEnabled(ctx, "verify")) return null;
      return {
        kind: "command",
        label: "Verify the code",
        action: "/verify",
        score: ctx.kind === "build" || ctx.kind === "debug" ? 0.85 : 0.6,
        ruleId: "verify-after-code",
      };
    },
  },
  // Run tests when assistant produced code in build mode
  {
    id: "run-tests-after-build",
    evaluate: (ctx) => {
      if (ctx.kind !== "build") return null;
      if (!HAS_CODE_FENCE.test(ctx.assistantTurn)) return null;
      return {
        kind: "command",
        label: "Run tests",
        action: "npm test",
        score: 0.75,
        ruleId: "run-tests-after-build",
      };
    },
  },
  // Trace root cause if there's an error trace
  {
    id: "trace-root-cause",
    evaluate: (ctx) => {
      const combined = `${ctx.userTurn}\n${ctx.assistantTurn}`;
      if (!HAS_ERROR_SIGNAL.test(combined)) return null;
      return {
        kind: "skill",
        label: "Trace root cause",
        action: "trace",
        score: ctx.kind === "debug" ? 0.9 : 0.65,
        ruleId: "trace-root-cause",
      };
    },
  },
  // Plan the listed TODOs
  {
    id: "plan-from-todos",
    evaluate: (ctx) => {
      if (!HAS_TODO_LIST.test(ctx.assistantTurn)) return null;
      return {
        kind: "command",
        label: "Plan these tasks",
        action: "/plan",
        score: 0.7,
        ruleId: "plan-from-todos",
      };
    },
  },
  // Ask follow-up question when assistant ended with one
  {
    id: "answer-the-question",
    evaluate: (ctx) => {
      if (!HAS_QUESTION.test(ctx.assistantTurn.trim())) return null;
      return {
        kind: "ask",
        label: "Answer the question",
        action: "Continue and answer the question raised above.",
        score: 0.55,
        ruleId: "answer-the-question",
      };
    },
  },
  // Open the referenced file
  {
    id: "open-referenced-file",
    evaluate: (ctx) => {
      if (!HAS_FILE_REF.test(ctx.assistantTurn)) return null;
      if (ctx.kind !== "explore" && ctx.kind !== "debug") return null;
      const match = ctx.assistantTurn.match(HAS_FILE_REF);
      if (!match) return null;
      return {
        kind: "ask",
        label: `Open ${match[0]}`,
        action: `Open ${match[0]} and walk through its structure.`,
        score: 0.5,
        ruleId: "open-referenced-file",
      };
    },
  },
  // Deep-research
  {
    id: "deep-research",
    evaluate: (ctx) => {
      if (ctx.kind !== "research") return null;
      return {
        kind: "skill",
        label: "Deep research",
        action: "deep-research",
        score: 0.65,
        ruleId: "deep-research",
      };
    },
  },
  // Save to memory after a substantial answer
  {
    id: "save-to-memory",
    evaluate: (ctx) => {
      if (ctx.assistantTurn.length < 400) return null;
      if (!featureEnabled(ctx, "memory")) return null;
      return {
        kind: "command",
        label: "Save to memory",
        action: "/memory save",
        score: 0.45,
        ruleId: "save-to-memory",
      };
    },
  },
  // Simplify a long code response
  {
    id: "simplify-code",
    evaluate: (ctx) => {
      if (!HAS_CODE_FENCE.test(ctx.assistantTurn)) return null;
      if (ctx.assistantTurn.length < 800) return null;
      return {
        kind: "skill",
        label: "Simplify the code",
        action: "code-simplifier",
        score: 0.5,
        ruleId: "simplify-code",
      };
    },
  },
]);

// ── Public API ────────────────────────────────────────────

/**
 * Return a ranked, deduped, capped list of follow-up chips for the
 * given context. Always returns an immutable array; never throws.
 */
export function suggestChips(
  ctx: ChipContext,
  options: ChipsOptions = {},
): readonly FollowUpChip[] {
  if (ctx.userTurn.trim().length === 0 && ctx.assistantTurn.trim().length === 0) {
    return [];
  }

  const minScore = options.minScore ?? 0.3;
  const maxChips = Math.max(0, options.maxChips ?? 4);

  const candidates: FollowUpChip[] = [];
  for (const rule of RULES) {
    let chip: FollowUpChip | null = null;
    try {
      chip = rule.evaluate(ctx);
    } catch {
      // Honest failure: a buggy rule must not break the pipeline.
      chip = null;
    }
    if (chip && chip.score >= minScore) {
      candidates.push(chip);
    }
  }

  // Dedupe by ruleId (defensive — rules emit at most once each).
  const seen = new Set<string>();
  const deduped: FollowUpChip[] = [];
  for (const chip of candidates) {
    if (seen.has(chip.ruleId)) continue;
    seen.add(chip.ruleId);
    deduped.push(chip);
  }

  deduped.sort((a, b) => b.score - a.score);
  return deduped.slice(0, maxChips);
}

/** List all built-in rule ids — handy for tests and debugging. */
export function listRuleIds(): readonly string[] {
  return RULES.map((r) => r.id);
}
