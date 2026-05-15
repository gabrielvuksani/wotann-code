/**
 * adversarial-cut — Generalizable artifact-shrinking primitive.
 *
 * Inspired by autonovel's adversarial-cut loop: take any text artifact
 * (prompt, plan, spec, doc, summary) and iteratively ask an injected
 * judge model to identify spans to cut, classify each cut as
 * `cosmetic | structural | lossy`, then apply the cuts and re-evaluate
 * until a target length is met or cycles exhausted.
 *
 * Pure, vendor-agnostic API:
 *   - Caller supplies a `judge: (prompt: string) => Promise<string>`
 *     callback. The judge returns JSON of the form
 *     `[{start, end, reason, category}, ...]`.
 *   - The module owns: prompt construction, JSON parsing, span
 *     application (non-overlapping, sorted), cycle bookkeeping,
 *     immutable result construction.
 *
 * Quality bars:
 *   - QB#1 immutable: result.cuts is frozen + readonly, input text
 *     is never mutated (string operations always return new strings).
 *   - QB#6 honest failures: malformed judge output throws a clear
 *     `AdversarialCutParseError`; empty cuts list returns the
 *     original unchanged rather than silently faking progress.
 *   - QB#7 stateless: every `adversarialCut()` call owns its own
 *     working buffer + cuts list; no module-level globals.
 *
 * Use cases:
 *   - Shrink an over-long system prompt before sending to a paid API.
 *   - Tighten a feature spec after a draft review.
 *   - Compress a meeting summary while flagging lossy cuts.
 *   - Drop boilerplate from a generated README.
 */

// ── Public types ─────────────────────────────────────────────────────

export type CutCategory = "cosmetic" | "structural" | "lossy";

export interface CutCandidate {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly reason: string;
  readonly category: CutCategory;
}

export interface AdversarialCutOptions {
  readonly text: string;
  /**
   * Target word count after shrinkage. The loop terminates when the
   * artifact's word count is ≤ targetWords. Mutually compatible with
   * `targetPctCut` — whichever metric the caller supplies governs the
   * stop condition. If both are supplied, both must be satisfied.
   */
  readonly targetWords?: number;
  /**
   * Target percentage of original words to cut, in [0, 1]. e.g. 0.3
   * means cut at least 30% of the original word count.
   */
  readonly targetPctCut?: number;
  /**
   * Judge callback. Receives a prompt describing the current text +
   * shrinkage target, returns a JSON string of CutCandidate objects.
   * Provider-injection: no coupling to any specific LLM provider.
   */
  readonly judge: (prompt: string) => Promise<string>;
  /**
   * Maximum number of cut/re-evaluate cycles. Default 1 (single pass).
   */
  readonly cycles?: number;
}

export interface AdversarialCutResult {
  readonly original: string;
  readonly shrunk: string;
  readonly cuts: readonly CutCandidate[];
  readonly iterations: number;
}

// ── Errors ───────────────────────────────────────────────────────────

export class AdversarialCutParseError extends Error {
  readonly raw: string;
  constructor(raw: string, detail: string) {
    super(`adversarial-cut: failed to parse judge response (${detail})`);
    this.name = "AdversarialCutParseError";
    this.raw = raw;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────

function wordCount(s: string): number {
  const trimmed = s.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/u).length;
}

function buildJudgePrompt(text: string, targetWords: number | null): string {
  const currentWords = wordCount(text);
  const goal =
    targetWords === null
      ? "Cut anything redundant, repetitive, or low-value."
      : `Reduce from ~${currentWords} words to ≤${targetWords} words.`;
  return [
    "You are an adversarial editor. Identify spans of the following text to CUT.",
    goal,
    "Return STRICT JSON: an array of objects with keys `start`, `end`, `reason`, `category`.",
    "`start` and `end` are character indices (end exclusive).",
    "`category` must be one of: `cosmetic` (whitespace/filler), `structural` (reordering/duplicates), `lossy` (drops information).",
    "Do NOT include any text outside the JSON array. Return [] if no cuts are warranted.",
    "",
    "TEXT:",
    text,
  ].join("\n");
}

function parseJudgeResponse(raw: string): readonly CutCandidate[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AdversarialCutParseError(raw, "empty response");
  }
  // Allow judge to wrap response in code fences.
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/```\s*$/u, "")
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AdversarialCutParseError(raw, `invalid JSON: ${message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new AdversarialCutParseError(raw, "expected JSON array");
  }
  const out: CutCandidate[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== "object") {
      throw new AdversarialCutParseError(raw, `entry ${i} is not an object`);
    }
    const start = entry.start;
    const end = entry.end;
    const reason = entry.reason;
    const category = entry.category;
    if (typeof start !== "number" || !Number.isInteger(start) || start < 0) {
      throw new AdversarialCutParseError(raw, `entry ${i} has invalid start`);
    }
    if (typeof end !== "number" || !Number.isInteger(end) || end <= start) {
      throw new AdversarialCutParseError(raw, `entry ${i} has invalid end`);
    }
    if (typeof reason !== "string") {
      throw new AdversarialCutParseError(raw, `entry ${i} has non-string reason`);
    }
    if (category !== "cosmetic" && category !== "structural" && category !== "lossy") {
      throw new AdversarialCutParseError(raw, `entry ${i} has invalid category`);
    }
    out.push(Object.freeze({ startIndex: start, endIndex: end, reason, category }));
  }
  return Object.freeze(out) as readonly CutCandidate[];
}

/**
 * Apply non-overlapping cuts to `text`. Cuts are sorted by start
 * descending so that index math stays valid across multiple deletions.
 * Overlapping cuts are merged (kept-largest-range, classified as the
 * most-severe category of the merged set: lossy > structural > cosmetic).
 */
function applyCuts(text: string, cuts: readonly CutCandidate[]): string {
  if (cuts.length === 0) return text;
  // Clamp + filter invalid ranges.
  const clamped: CutCandidate[] = [];
  for (const c of cuts) {
    const start = Math.max(0, Math.min(c.startIndex, text.length));
    const end = Math.max(0, Math.min(c.endIndex, text.length));
    if (end <= start) continue;
    clamped.push({ ...c, startIndex: start, endIndex: end });
  }
  if (clamped.length === 0) return text;
  // Sort ascending to merge overlaps.
  clamped.sort((a, b) => a.startIndex - b.startIndex);
  const merged: CutCandidate[] = [];
  for (const c of clamped) {
    const last = merged[merged.length - 1];
    if (last && c.startIndex <= last.endIndex) {
      merged[merged.length - 1] = {
        ...last,
        endIndex: Math.max(last.endIndex, c.endIndex),
        category: severerCategory(last.category, c.category),
      };
    } else {
      merged.push(c);
    }
  }
  // Apply in descending order so earlier indices remain valid.
  merged.sort((a, b) => b.startIndex - a.startIndex);
  let out = text;
  for (const c of merged) {
    out = out.slice(0, c.startIndex) + out.slice(c.endIndex);
  }
  return out;
}

function severerCategory(a: CutCategory, b: CutCategory): CutCategory {
  const rank: Record<CutCategory, number> = { cosmetic: 0, structural: 1, lossy: 2 };
  return rank[a] >= rank[b] ? a : b;
}

function targetMet(text: string, original: string, opts: AdversarialCutOptions): boolean {
  const currentWords = wordCount(text);
  const originalWords = wordCount(original);
  const wordsOk = opts.targetWords === undefined || currentWords <= opts.targetWords;
  const pctOk =
    opts.targetPctCut === undefined ||
    (originalWords > 0 && (originalWords - currentWords) / originalWords >= opts.targetPctCut);
  // If neither metric is supplied, treat as "one cycle is enough" — let
  // the cycle cap govern.
  if (opts.targetWords === undefined && opts.targetPctCut === undefined) return true;
  return wordsOk && pctOk;
}

// ── Main API ─────────────────────────────────────────────────────────

/**
 * Iteratively shrink `text` by asking the judge to identify spans to
 * cut. Runs at most `cycles` rounds; terminates early when the target
 * length is met or the judge returns no cuts.
 *
 * Throws `AdversarialCutParseError` if the judge returns malformed
 * output. Otherwise always returns a valid result (input is never
 * mutated; if no cuts are made, `shrunk === original`).
 */
export async function adversarialCut(opts: AdversarialCutOptions): Promise<AdversarialCutResult> {
  const cycles = Math.max(1, opts.cycles ?? 1);
  const original = opts.text;
  let current = original;
  const allCuts: CutCandidate[] = [];
  let iterations = 0;
  for (let i = 0; i < cycles; i += 1) {
    iterations += 1;
    if (targetMet(current, original, opts) && i > 0) break;
    const prompt = buildJudgePrompt(current, opts.targetWords ?? null);
    const raw = await opts.judge(prompt);
    const cuts = parseJudgeResponse(raw);
    if (cuts.length === 0) break;
    const next = applyCuts(current, cuts);
    // Re-base cuts onto absolute indices in the CURRENT pre-cut text.
    // The caller sees the cuts as a record of what the judge flagged
    // in each round; we tag each cut's reason with its round so that
    // overlapping rounds don't conflate.
    for (const c of cuts) {
      allCuts.push(
        Object.freeze({
          ...c,
          reason: cycles > 1 ? `[round ${i + 1}] ${c.reason}` : c.reason,
        }),
      );
    }
    if (next === current) break;
    current = next;
    if (targetMet(current, original, opts)) break;
  }
  return Object.freeze({
    original,
    shrunk: current,
    cuts: Object.freeze(allCuts) as readonly CutCandidate[],
    iterations,
  });
}
