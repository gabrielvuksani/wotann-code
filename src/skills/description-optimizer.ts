/**
 * Skill description trigger-optimizer.
 *
 * The frontmatter `description` field of a SKILL.md decides whether
 * Claude (or any harness) invokes the skill on a given prompt. A
 * sub-optimal description either undertriggers (skill is invisible)
 * or overtriggers (skill fires when it shouldn't). This module ports
 * the meta-pattern used by anthropics/skills internally:
 *
 *   1. Score the current description against a labeled prompt set
 *      (positives: should trigger / negatives: should not).
 *   2. Produce candidate rewrites — heuristic or LLM-driven.
 *   3. Re-score each candidate; pick the highest-F1 variant.
 *
 * The scorer is INJECTED by the caller — heuristic anchor-word
 * overlap is the default for "no API key" usage; callers can swap in
 * an embedding-cosine or LLM-as-judge scorer transparently.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — scorer is pluggable; default is local heuristic.
 *   - QB#3 Honest stub — empty positives/negatives → returns identity result
 *     with explicit `note` field instead of fake metrics.
 *   - QB#7 Per-call state — every call is pure relative to its inputs.
 */

// ── Types ──────────────────────────────────────────────

export interface DescriptionEval {
  /** Precision = TP / (TP + FP). 1 = no false triggers. */
  readonly precision: number;
  /** Recall = TP / (TP + FN). 1 = caught every positive. */
  readonly recall: number;
  /** Harmonic mean of precision & recall. */
  readonly f1: number;
  /** Per-prompt scoring breakdown. */
  readonly perPrompt: readonly {
    readonly prompt: string;
    readonly score: number;
    readonly expected: boolean;
    readonly triggered: boolean;
  }[];
  /** Optional note for degenerate-input cases. */
  readonly note: string | null;
}

export type TriggerScorer = (description: string, prompt: string) => number | Promise<number>;

export interface OptimizerInput {
  readonly current: string;
  readonly positives: readonly string[];
  readonly negatives: readonly string[];
  /** Optional override scorer; defaults to {@link heuristicScorer}. */
  readonly scorer?: TriggerScorer;
  /** Trigger threshold ∈ [0,1]. Default 0.5. */
  readonly threshold?: number;
  /** Optional async mutator returning N candidate rewrites. */
  readonly mutate?: (parent: string, count: number) => Promise<readonly string[]>;
  /** Number of LLM mutations to consider (when `mutate` set). Default 4. */
  readonly mutationCount?: number;
}

export interface OptimizerResult {
  /** Best description across {current ∪ heuristic ∪ LLM rewrites}. */
  readonly best: string;
  /** Eval of the best variant. */
  readonly bestEval: DescriptionEval;
  /** Eval of the original description (for delta reporting). */
  readonly originalEval: DescriptionEval;
  /** All candidates in score order, best first. */
  readonly candidates: readonly { readonly description: string; readonly eval: DescriptionEval }[];
}

// ── Scoring ────────────────────────────────────────────

/**
 * Run a labeled evaluation. `threshold` defines the cut between
 * "triggered" and "not triggered"; the scorer's return is 0..1.
 */
export async function evaluateDescription(
  description: string,
  positives: readonly string[],
  negatives: readonly string[],
  scorer: TriggerScorer = heuristicScorer,
  threshold = 0.5,
): Promise<DescriptionEval> {
  if (positives.length === 0 && negatives.length === 0) {
    return {
      precision: 0,
      recall: 0,
      f1: 0,
      perPrompt: [],
      note: "no labeled prompts supplied — eval is degenerate",
    };
  }
  const labeled: { prompt: string; expected: boolean }[] = [
    ...positives.map((p) => ({ prompt: p, expected: true })),
    ...negatives.map((p) => ({ prompt: p, expected: false })),
  ];

  const perPrompt = await Promise.all(
    labeled.map(async ({ prompt, expected }) => {
      const score = await Promise.resolve(scorer(description, prompt));
      const clamped = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
      return { prompt, score: clamped, expected, triggered: clamped >= threshold };
    }),
  );

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (const r of perPrompt) {
    if (r.triggered && r.expected) tp++;
    else if (r.triggered && !r.expected) fp++;
    else if (!r.triggered && r.expected) fn++;
    else tn++;
  }
  void tn; // tn isn't needed for the metrics we surface
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    precision,
    recall,
    f1,
    perPrompt: Object.freeze(perPrompt),
    note: null,
  };
}

// ── Optimizer ──────────────────────────────────────────

/**
 * Score the current description, generate candidate rewrites
 * (heuristic + optional LLM), re-score each, return the best.
 */
export async function optimizeDescription(input: OptimizerInput): Promise<OptimizerResult> {
  const scorer = input.scorer ?? heuristicScorer;
  const threshold = input.threshold ?? 0.5;
  const positives = input.positives;
  const negatives = input.negatives;

  const evalOf = (desc: string) =>
    evaluateDescription(desc, positives, negatives, scorer, threshold);

  const original = await evalOf(input.current);

  const heuristics = generateHeuristicRewrites(input.current, positives);
  const llmRewrites = input.mutate
    ? await input.mutate(input.current, input.mutationCount ?? 4)
    : [];

  const seen = new Set<string>([input.current]);
  const allCandidates = [input.current, ...heuristics, ...llmRewrites].filter((d) => {
    const key = d.trim();
    if (key.length === 0) return false;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Re-add original at the top so we always score it once.
  const evals = await Promise.all(
    [input.current, ...allCandidates.filter((c) => c !== input.current)].map(
      async (description) => ({
        description,
        eval: description === input.current ? original : await evalOf(description),
      }),
    ),
  );

  evals.sort((a, b) => {
    if (b.eval.f1 !== a.eval.f1) return b.eval.f1 - a.eval.f1;
    if (b.eval.recall !== a.eval.recall) return b.eval.recall - a.eval.recall;
    return b.eval.precision - a.eval.precision;
  });

  const best = evals[0];
  if (!best) {
    return {
      best: input.current,
      bestEval: original,
      originalEval: original,
      candidates: [],
    };
  }
  return {
    best: best.description,
    bestEval: best.eval,
    originalEval: original,
    candidates: Object.freeze(evals),
  };
}

// ── Heuristic rewriter ─────────────────────────────────

/**
 * Generate cheap rewrite candidates without any network call.
 * Three rules:
 *   1. If the current description doesn't begin with "Use when",
 *      prepend that scaffold.
 *   2. Append the top anchor words extracted from positive prompts
 *      that aren't already present in the description.
 *   3. Trim a description that's too long (>200 chars) — long
 *      descriptions dilute the trigger anchors.
 */
export function generateHeuristicRewrites(
  current: string,
  positives: readonly string[],
): readonly string[] {
  const out: string[] = [];
  const lower = current.toLowerCase();

  if (!lower.startsWith("use when") && current.length > 0) {
    out.push(`Use when ${decapitalizeFirst(current.trim())}`);
  }

  const anchors = extractAnchorWords(positives);
  const present = tokenize(current);
  const missing = anchors.filter((a) => !present.has(a)).slice(0, 3);
  if (missing.length > 0) {
    const tail = missing.map((a) => `\`${a}\``).join(", ");
    out.push(`${current.trim()} (triggers: ${tail})`);
  }

  if (current.length > 200) {
    out.push(current.slice(0, 180).trim() + "…");
  }

  return out;
}

// ── Built-in heuristic scorer ──────────────────────────

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "from",
  "into",
  "your",
  "you",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "but",
  "not",
  "any",
  "all",
  "can",
  "will",
  "use",
  "when",
  "where",
  "what",
  "why",
  "how",
  "who",
  "whom",
  "which",
  "their",
  "there",
  "they",
  "them",
  "she",
  "her",
  "his",
  "him",
  "its",
  "it's",
  "i'm",
  "i'll",
  "we",
  "our",
  "out",
  "up",
  "about",
  "to",
  "of",
  "in",
  "on",
  "at",
  "as",
  "is",
  "be",
  "by",
  "or",
  "do",
  "if",
  "an",
  "a",
  "i",
  "me",
  "my",
]);

/**
 * Default heuristic — anchor-coverage with light stemming. Coverage
 * answers "what fraction of the description's anchors appear in this
 * prompt?" which is the right signal for trigger detection: a long
 * prompt should not penalise a short description (Jaccard does that).
 * Light stemming (drop trailing s/es/ing/ed) folds plurals/gerunds so
 * `migrations` matches `migration`.
 *
 * Returns a value in [0,1].
 */
export function heuristicScorer(description: string, prompt: string): number {
  const dTokens = tokenize(description);
  const pTokens = tokenize(prompt);
  if (dTokens.size === 0 || pTokens.size === 0) return 0;

  let intersect = 0;
  for (const t of dTokens) if (pTokens.has(t)) intersect++;
  return clamp01(intersect / dTokens.size);
}

// ── Tokenization helpers ───────────────────────────────

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  for (const tok of text.toLowerCase().split(/[^a-z0-9_]+/)) {
    if (tok.length < 3) continue;
    if (STOPWORDS.has(tok)) continue;
    out.add(stem(tok));
  }
  return out;
}

/**
 * Tiny suffix-strip stemmer. Folds the most common English plural /
 * gerund / past-tense forms while leaving short words alone (so `cats`
 * → `cat`, `migrating` → `migrat`, but `the` and `add` stay put).
 */
function stem(token: string): string {
  if (token.length < 5) return token;
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("es") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && token.length > 4 && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function extractAnchorWords(positives: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const p of positives) {
    for (const tok of tokenize(p)) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tok]) => tok);
}

function decapitalizeFirst(s: string): string {
  if (s.length === 0) return s;
  const first = s[0] ?? "";
  return first.toLowerCase() + s.slice(1);
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}
