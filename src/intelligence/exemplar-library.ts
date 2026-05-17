/**
 * exemplar-library — bundled few-shot exemplars for small-tier models.
 *
 * Evidence base
 * ─────────────
 * Brown et al. 2020 ("Language Models are Few-Shot Learners", arXiv:2005.14165)
 * and Touvron et al. 2023 (LLaMA paper) report that 1-3 in-context exemplars
 * lift 4B-13B model accuracy 10-20pp on structured tasks. Larger / RLHF'd
 * models already encode the task pattern from instruction tuning, so few-shot
 * is OFF by default for medium+ tiers (handled by amplifier-config-selector).
 *
 * Design
 * ──────
 * - Exemplars are FROZEN at module load (QB#1 immutability).
 * - No filesystem reads — exemplars ship inline in source, no hot path I/O.
 * - Each exemplar ≤ ~200 chars of payload (question + answer) so a 2-shot
 *   block stays under the small-model context budget.
 * - Voice mirrors soul.md — terse, action-first, no preamble fluff.
 *
 * Tags
 * ────
 * coding-edit    | "Change line X to Y in file Z"
 * coding-write   | "Write a new function/file from scratch"
 * planning       | "Lay out steps before doing X"
 * refactor       | "Restructure existing code without changing behaviour"
 * bug-fix        | "Find and fix a broken thing"
 * explanation    | "Explain what X does / why X is so"
 * summarization  | "Summarise this text/log/diff"
 * tool-call      | "Use a tool (Read, Write, Bash, etc.)"  ← fallback
 */

export type ExemplarTag =
  | "coding-edit"
  | "coding-write"
  | "planning"
  | "refactor"
  | "bug-fix"
  | "explanation"
  | "summarization"
  | "tool-call";

export interface Exemplar {
  readonly tag: ExemplarTag;
  readonly question: string;
  readonly answer: string;
  /** Provenance / citation for audit (paper, manual, etc.). */
  readonly source: string;
}

// ── Bundled exemplars ─────────────────────────────────────────────────────
// Each block holds 2-4 exemplars for one tag. Kept terse on purpose.

const CODING_EDIT: readonly Exemplar[] = Object.freeze([
  {
    tag: "coding-edit",
    question: "Rename the variable `x` to `count` in utils.ts.",
    answer:
      "Read utils.ts. Edit each `x` referring to the counter to `count`. Skip unrelated `x` shadows. Verify with typecheck.",
    source: "soul.md voice + QB#5 reference completeness",
  },
  {
    tag: "coding-edit",
    question: "Change the default timeout from 5000 to 30000 in fetch-client.ts.",
    answer:
      "Open fetch-client.ts. Locate `timeout: 5000`. Edit to `timeout: 30000`. Run typecheck. No other call sites change.",
    source: "WOTANN coding patterns",
  },
  {
    tag: "coding-edit",
    question: "Add `readonly` to all fields of the Config interface.",
    answer:
      "Open the file with Config. Prefix each field with `readonly`. Rerun typecheck — fix mutation call sites.",
    source: "QB#1 immutability",
  },
]);

const CODING_WRITE: readonly Exemplar[] = Object.freeze([
  {
    tag: "coding-write",
    question: "Write a TS function `clamp(n, lo, hi)` that clamps n into the range.",
    answer:
      "export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));",
    source: "WOTANN coding patterns",
  },
  {
    tag: "coding-write",
    question: "Write a pure function that converts a Map to a plain object.",
    answer:
      "export const mapToObject = <K extends string, V>(m: Map<K, V>): Record<K, V> => Object.fromEntries(m) as Record<K, V>;",
    source: "QB#1 immutability + functional style",
  },
]);

const PLANNING: readonly Exemplar[] = Object.freeze([
  {
    tag: "planning",
    question: "Plan: add a /reset CLI command that clears the session cache.",
    answer:
      "1. Read commands index.\n2. Add reset.ts mirroring nearest sibling.\n3. Register in router.\n4. Add test in tests/commands.\n5. Typecheck + run command tests.",
    source: "WOTANN.md command-add recipe",
  },
  {
    tag: "planning",
    question: "Plan a fix for: tests hang on /proc paths in Linux CI.",
    answer:
      "1. Reproduce locally with vitest --runner=forks.\n2. Hypothesis: /proc invalid path stalls fs.stat.\n3. Replace fixture with ENOTDIR blocker file.\n4. Re-run, confirm <2s.\n5. Commit fix + add regression test.",
    source: "MEMORY case_proc_filesystem_vitest_hang",
  },
]);

const REFACTOR: readonly Exemplar[] = Object.freeze([
  {
    tag: "refactor",
    question: "Refactor the 800-line auth.ts into smaller files.",
    answer:
      "Read auth.ts. Group by concern: session, tokens, oauth, mfa. Move each group into a new file under auth/. Update lib.ts re-exports. Typecheck + test.",
    source: "Coding-style: many small files",
  },
  {
    tag: "refactor",
    question: "Extract duplicate retry logic from 3 sites into one helper.",
    answer:
      "Locate the 3 sites. Write helper `withRetry(fn, opts)` in shared/retry.ts. Replace each site with the helper. Verify tests still cover all paths.",
    source: "DRY + reference completeness",
  },
]);

const BUG_FIX: readonly Exemplar[] = Object.freeze([
  {
    tag: "bug-fix",
    question: "Bug: list-renderer crashes when items is null.",
    answer:
      "Reproduce with empty input. Trace stack to renderItem. Guard: `items ?? []`. Add test for null case. Verify no other null assumptions in same file.",
    source: "WOTANN systematic-debugging",
  },
  {
    tag: "bug-fix",
    question: "Bug: Bash hook leaks EPIPE on early exit.",
    answer:
      "Inspect hook script. Confirm process.exit before stdin drain. Fix: read stdin to end first, then exit. Add test piping JSON + checking exit code.",
    source: "MEMORY case_pre_compact_epipe",
  },
]);

const EXPLANATION: readonly Exemplar[] = Object.freeze([
  {
    tag: "explanation",
    question: "Explain what `Object.freeze` does in JS.",
    answer:
      "Makes the object shallow-immutable: assignments to existing props silently fail (or throw in strict mode); cannot add or delete props. Nested objects are not frozen.",
    source: "MDN Object.freeze",
  },
  {
    tag: "explanation",
    question: "Why use `readonly` on every interface field?",
    answer:
      "Surfaces unintended mutation at compile time. Pairs with immutable patterns (QB#1) — caller cannot reassign without TS error.",
    source: "QB#1 immutability rationale",
  },
]);

const SUMMARIZATION: readonly Exemplar[] = Object.freeze([
  {
    tag: "summarization",
    question: "Summarise this diff: 12 files changed, mostly type tightening + new clamp helper.",
    answer:
      "Adds clamp helper; tightens 11 interfaces to readonly. No behaviour change. Tests still green.",
    source: "WOTANN PR summary voice",
  },
  {
    tag: "summarization",
    question: "Summarise a test failure log into one sentence.",
    answer:
      "Auth test fails because mock clock advances past token expiry — fix: freeze clock at test start.",
    source: "WOTANN log-triage pattern",
  },
]);

const TOOL_CALL: readonly Exemplar[] = Object.freeze([
  {
    tag: "tool-call",
    question: "Read a file and report the first imported module.",
    answer:
      'Call Read(file_path="src/foo.ts"). Scan first 20 lines for `import ... from "..."`. Return module name only.',
    source: "WOTANN tool-call voice",
  },
  {
    tag: "tool-call",
    question: "Run `npm run typecheck` and report PASS/FAIL.",
    answer:
      'Call Bash(command="npm run typecheck"). If exit=0 report PASS. Otherwise report FAIL + first error line.',
    source: "WOTANN tool-call voice",
  },
  {
    tag: "tool-call",
    question: "Write a new file `src/hello.ts` containing `export const hi = () => 'hello';`.",
    answer:
      'Call Write(file_path="src/hello.ts", content="export const hi = () => \'hello\';\\n"). Verify with Read.',
    source: "WOTANN tool-call voice",
  },
]);

// ── Index ─────────────────────────────────────────────────────────────────

const LIBRARY: Readonly<Record<ExemplarTag, readonly Exemplar[]>> = Object.freeze({
  "coding-edit": CODING_EDIT,
  "coding-write": CODING_WRITE,
  planning: PLANNING,
  refactor: REFACTOR,
  "bug-fix": BUG_FIX,
  explanation: EXPLANATION,
  summarization: SUMMARIZATION,
  "tool-call": TOOL_CALL,
});

// ── Public API ────────────────────────────────────────────────────────────

/** All known exemplar tags, frozen. */
export const EXEMPLAR_TAGS: readonly ExemplarTag[] = Object.freeze([
  "coding-edit",
  "coding-write",
  "planning",
  "refactor",
  "bug-fix",
  "explanation",
  "summarization",
  "tool-call",
]);

/** Read-only access to the bundled library for a given tag. */
export function getExemplarsForTag(tag: ExemplarTag): readonly Exemplar[] {
  return LIBRARY[tag];
}

/** Whether the tag exists in the bundled library. */
export function isKnownTag(tag: string): tag is ExemplarTag {
  return Object.prototype.hasOwnProperty.call(LIBRARY, tag);
}

/** Count of bundled exemplars across all tags (useful for diagnostics). */
export function totalExemplarCount(): number {
  return EXEMPLAR_TAGS.reduce((sum, tag) => sum + LIBRARY[tag].length, 0);
}
