/**
 * exemplar-injector — picks 1-2 in-context exemplars matching the task
 * type and injects them into a prompt as a clearly-marked block.
 *
 * Pipeline
 * ────────
 *   prompt ──► classifyTaskType ──► pickExemplars ──► block formatter
 *
 * Why
 * ───
 * Brown et al. 2020 + Touvron 2023 show 1-3 in-context exemplars lift
 * small-model (4B-13B) accuracy 10-20pp on structured tasks. WOTANN's
 * amplifier already injects instructions (mandatoryRetrieval,
 * planAndSolve) — this module adds the missing third lever: pattern
 * demonstration. Together the three account for most of the reported
 * small-model lift.
 *
 * Activation
 * ──────────
 * The injector itself is tier-neutral — `injectExemplars(prompt)` always
 * returns a new prompt with exemplars prepended. Activation lives in
 * AmplifierConfig.injectExemplars (default false; tiny+small flip it on
 * via amplifier-config-selector).
 *
 * Quality bars
 * ────────────
 * - QB#1 immutability: pure functions; never mutate input; new string out.
 * - QB#6 honest fallback: unknown tag returns fallback-tag exemplars,
 *   never an empty silent string when the caller asked for an injection.
 * - QB#7 per-call state: no module-level cache; classification + pick
 *   are pure.
 * - QB#19 zombie-free: every exported symbol is consumed downstream
 *   (amplifier.ts uses injectExemplars; tests cover classifyTaskType
 *   and pickExemplars).
 */

import {
  type Exemplar,
  type ExemplarTag,
  getExemplarsForTag,
  isKnownTag,
} from "./exemplar-library.js";

// ── Config ────────────────────────────────────────────────────────────────

export interface ExemplarInjectorConfig {
  /** Maximum exemplars to inject (small-model context is precious). */
  readonly maxExemplars: number;
  /** Hard cap per exemplar render (question + answer + framing). */
  readonly maxCharsPerExemplar: number;
  /** Tag used when classify returns unknown / no match. */
  readonly fallbackTag: ExemplarTag;
}

const DEFAULT_INJECTOR_CONFIG: ExemplarInjectorConfig = Object.freeze({
  maxExemplars: 2,
  maxCharsPerExemplar: 250,
  fallbackTag: "tool-call",
});

// ── Classifier ────────────────────────────────────────────────────────────

/**
 * Pure keyword classifier. No model call, no module state.
 *
 * Order matters: most-specific signals first (bug-fix beats coding-edit
 * when both fire, refactor beats coding-edit when both fire) so the
 * exemplar chosen demonstrates the right pattern.
 */
export function classifyTaskType(prompt: string): ExemplarTag {
  const p = prompt.toLowerCase();

  // Explanation — leading "explain/why/what does/describe" wins early
  // so "why does X fail" doesn't get hijacked by the bug-fix branch.
  if (/^\s*(explain|why|what (does|is)|describe)\b/.test(p)) {
    return "explanation";
  }

  // Summarization — condense / digest. Lights before bug-fix because
  // "TL;DR the error log" mentions "error" but the user wants a recap.
  if (/\b(summari[sz]e|condense|digest|recap)\b|\btl;?dr\b/.test(p)) {
    return "summarization";
  }

  // Bug-fix — broken/crash/fail state. Drop \b before "crashes" /
  // "fails" so verb conjugations match (regex \b sits between letter
  // and end-of-word; greedy match across endings via `\w*`).
  if (
    /\b(bug|broken|regression|stack trace|not working)\b|\bcrash\w*|\bfail\w*|\berror\w*/.test(p)
  ) {
    return "bug-fix";
  }

  // Refactor — restructure without behaviour change.
  if (/\b(refactor|restructure|rewrite|migrate|reorganis[ez]e|simplify)\b/.test(p)) {
    return "refactor";
  }

  // Planning — explicit "plan", "steps", "outline".
  if (/\b(plan|outline|steps to|how should i|design (an?|the))\b/.test(p)) {
    return "planning";
  }

  // Coding-edit — change/modify/update an existing thing.
  if (
    /\b(edit|change|update|modify|replace|rename|add (a|the)?\s*(line|field|param)|fix the|set the)\b/.test(
      p,
    )
  ) {
    return "coding-edit";
  }

  // Coding-write — write/create/implement new code.
  if (
    /\b(write|create|implement|build (a|the)?\s*function|add (a|the)?\s*function|new file)\b/.test(
      p,
    )
  ) {
    return "coding-write";
  }

  // Fallback — generic tool-call style.
  return "tool-call";
}

// ── Picker ────────────────────────────────────────────────────────────────

/**
 * Return up to `n` exemplars for the given tag. Falls back to
 * "tool-call" when the tag is unknown (QB#6 honest fallback —
 * never silently empty).
 *
 * Deterministic: returns the first `n` entries in bundled order so
 * tests don't flap. No PRNG.
 */
export function pickExemplars(tag: string, n: number): readonly Exemplar[] {
  if (n <= 0) return Object.freeze([]);

  const safeTag: ExemplarTag = isKnownTag(tag) ? tag : "tool-call";
  const pool = getExemplarsForTag(safeTag);

  if (pool.length === 0) {
    // Defensive: bundled library is non-empty per tag, but if a future
    // edit empties a tag we still produce something useful.
    const fallback = getExemplarsForTag("tool-call");
    return fallback.slice(0, n);
  }

  return pool.slice(0, n);
}

// ── Renderer ──────────────────────────────────────────────────────────────

/**
 * Render a single exemplar as a numbered block, respecting char cap.
 * Caps the answer first (most likely to be long), then the question if
 * still over budget. Cap is hard — output never exceeds maxCharsPerExemplar.
 */
function renderExemplar(exemplar: Exemplar, index: number, maxChars: number): string {
  // Header is fixed, payload is what we cap.
  const header = `Example ${index + 1}:`;
  const qLabel = "  Q: ";
  const aLabel = "  A: ";

  const fixedOverhead = header.length + qLabel.length + aLabel.length + 2; // newlines
  const payloadBudget = Math.max(20, maxChars - fixedOverhead);

  let q = exemplar.question;
  let a = exemplar.answer;

  // Trim answer first if combined payload too long.
  if (q.length + a.length > payloadBudget) {
    const aBudget = Math.max(20, payloadBudget - q.length);
    if (a.length > aBudget) a = a.slice(0, Math.max(20, aBudget - 1)) + "…";
  }
  // Then trim question if still over.
  if (q.length + a.length > payloadBudget) {
    const qBudget = Math.max(20, payloadBudget - a.length);
    if (q.length > qBudget) q = q.slice(0, Math.max(20, qBudget - 1)) + "…";
  }

  return `${header}\n${qLabel}${q}\n${aLabel}${a}`;
}

// ── Injector ──────────────────────────────────────────────────────────────

/**
 * Prepend a few-shot exemplar block to `prompt`. Pure: returns a new
 * string; never mutates input.
 *
 * Output shape:
 *
 *   Here are examples of well-handled tasks of this kind:
 *
 *   Example 1:
 *     Q: <question>
 *     A: <answer>
 *
 *   Example 2:
 *     Q: <question>
 *     A: <answer>
 *
 *   Now handle this task:
 *
 *   <original prompt>
 *
 * When `prompt` is empty after trimming, the block is still prepended —
 * the caller asked for exemplars; we give them. Honest fallback over
 * silent skip.
 */
export function injectExemplars(
  prompt: string,
  config: Partial<ExemplarInjectorConfig> = {},
): string {
  const cfg: ExemplarInjectorConfig = { ...DEFAULT_INJECTOR_CONFIG, ...config };

  const tag = classifyTaskType(prompt);
  const exemplars = pickExemplars(tag, cfg.maxExemplars);

  // If picker came back empty (shouldn't happen — fallback chain in
  // pickExemplars covers all cases), fall back to fallbackTag explicitly.
  const finalExemplars =
    exemplars.length > 0 ? exemplars : pickExemplars(cfg.fallbackTag, cfg.maxExemplars);

  // Hard guarantee: at least one exemplar or we return the prompt as-is.
  // This protects QB#6: caller asked for injection, we produce visible
  // output or honestly pass through with no silent string concat.
  if (finalExemplars.length === 0) return prompt;

  const rendered = finalExemplars
    .map((ex, i) => renderExemplar(ex, i, cfg.maxCharsPerExemplar))
    .join("\n\n");

  const sections = [
    "Here are examples of well-handled tasks of this kind:",
    "",
    rendered,
    "",
    "Now handle this task:",
    "",
    prompt,
  ];

  return sections.join("\n");
}

/**
 * Build just the exemplar block (no trailing prompt). Useful for the
 * amplifier preamble builder which composes blocks itself.
 */
export function buildExemplarBlock(
  prompt: string,
  config: Partial<ExemplarInjectorConfig> = {},
): string {
  const cfg: ExemplarInjectorConfig = { ...DEFAULT_INJECTOR_CONFIG, ...config };

  const tag = classifyTaskType(prompt);
  const exemplars = pickExemplars(tag, cfg.maxExemplars);
  const finalExemplars =
    exemplars.length > 0 ? exemplars : pickExemplars(cfg.fallbackTag, cfg.maxExemplars);

  if (finalExemplars.length === 0) return "";

  const rendered = finalExemplars
    .map((ex, i) => renderExemplar(ex, i, cfg.maxCharsPerExemplar))
    .join("\n\n");

  return [
    "Here are examples of well-handled tasks of this kind:",
    "",
    rendered,
    "",
    "Now handle this task:",
  ].join("\n");
}

/** Default config exposed for tests / docs. Frozen. */
export const DEFAULT_EXEMPLAR_INJECTOR_CONFIG: ExemplarInjectorConfig = DEFAULT_INJECTOR_CONFIG;
