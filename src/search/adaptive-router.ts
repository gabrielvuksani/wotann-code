/**
 * Adaptive Search Router — inspired by `local-deep-research`.
 *
 * Classify a question into one of 5 buckets (factual / academic / news /
 * code / multimedia), then pick 2-3 backends from a caller-injected
 * provider set: web-search, web-fetch, github, npm, pypi, stack-overflow,
 * arxiv (stub), reddit (stub).
 *
 * QB#6 honest fallback — missing providers reported as `skipped`; stubs
 * carry their `reason` via a sentinel property so per-call state stays
 * pure. QB#7 per-session state — no module-global caches.
 *
 * Pure dispatch, no network state. Backends supplied by caller; failures
 * are isolated (one backend's throw doesn't abort the others).
 */

// ── Types ─────────────────────────────────────────────────────

export type QuestionCategory = "factual" | "academic" | "news" | "code" | "multimedia";

/** All recognized backend ids. arXiv/reddit ship as honest stubs (no creds). */
export type BackendName =
  | "web-search"
  | "web-fetch"
  | "github"
  | "npm"
  | "pypi"
  | "stack-overflow"
  | "arxiv"
  | "reddit";

export interface BackendHit {
  readonly source: BackendName;
  readonly url: string;
  readonly title: string;
  readonly snippet?: string;
  readonly score?: number;
}

export type BackendFn = (query: string) => Promise<readonly BackendHit[]>;

export interface RouterProviders {
  readonly "web-search"?: BackendFn;
  readonly "web-fetch"?: BackendFn;
  readonly github?: BackendFn;
  readonly npm?: BackendFn;
  readonly pypi?: BackendFn;
  readonly "stack-overflow"?: BackendFn;
  readonly arxiv?: BackendFn;
  readonly reddit?: BackendFn;
}

export interface RouteOptions {
  /** Max backends to dispatch per question. Default 3. */
  readonly maxBackends?: number;
  /** Override the auto-classification. */
  readonly forceCategory?: QuestionCategory;
}

export interface ClassificationResult {
  readonly category: QuestionCategory;
  /** Confidence in (0..1]; falls back to 0.5 on ambiguous text. */
  readonly confidence: number;
  /** Trigger tokens that drove the classification (for debugging). */
  readonly signals: readonly string[];
}

export interface BackendResult {
  readonly backend: BackendName;
  readonly status: "ok" | "skipped" | "error";
  readonly hits: readonly BackendHit[];
  readonly error?: string;
  readonly reason?: string;
}

export interface RouteResult {
  readonly question: string;
  readonly classification: ClassificationResult;
  readonly picked: readonly BackendName[];
  readonly results: readonly BackendResult[];
  readonly allHits: readonly BackendHit[];
  /**
   * Honest-failure marker (QB#6). Populated when no usable backend ran.
   * Callers (e.g. recipes.ts) should surface this so a "no results"
   * outcome is distinguishable from a "ran successfully but found
   * nothing" outcome. Undefined means at least one backend executed.
   */
  readonly skipped?: string;
}

// ── Classification rules ─────────────────────────────────────

interface CategoryRule {
  readonly category: QuestionCategory;
  /** Each entry: a token (lower-case substring) + the weight it contributes. */
  readonly signals: ReadonlyArray<readonly [string, number]>;
}

const CATEGORY_RULES: readonly CategoryRule[] = Object.freeze([
  // prettier-ignore
  { category: "academic" as const, signals: [
    ["paper", 3], ["arxiv", 5], ["thesis", 3], ["citation", 2],
    ["doi", 4], ["research", 1], ["preprint", 4], ["peer-reviewed", 4],
  ] as const },
  // prettier-ignore
  { category: "news" as const, signals: [
    ["news", 3], ["today", 1], ["yesterday", 1], ["latest", 2],
    ["recent", 1], ["breaking", 4], ["announcement", 2],
    ["just released", 3], ["this week", 2],
  ] as const },
  // prettier-ignore
  { category: "code" as const, signals: [
    ["code", 2], ["github", 4], ["npm", 4], ["pypi", 4], ["pip", 2],
    ["function", 1], ["class", 1], ["library", 2], ["package", 2],
    ["module", 2], ["import", 2], ["snippet", 3], ["error", 2],
    ["stack trace", 4], ["exception", 2], ["api", 1],
    ["typescript", 2], ["javascript", 2], ["python", 2], ["rust", 2],
    ["how to implement", 4],
  ] as const },
  // prettier-ignore
  { category: "multimedia" as const, signals: [
    ["image", 3], ["video", 3], ["audio", 3], ["youtube", 4],
    ["picture", 2], ["screenshot", 3], ["recording", 2], ["gif", 3],
  ] as const },
]);

// "factual" is the default fallback — no positive signals needed.

/**
 * Classify a natural-language question into one of 5 buckets. The
 * classifier is deliberately lexical (no LLM call). Output confidence
 * is the winning category's weighted score divided by the sum of all
 * scores; if no rule fires, defaults to factual @ confidence 0.5.
 */
export function classify(question: string): ClassificationResult {
  const lower = question.toLowerCase();
  const scores = new Map<QuestionCategory, number>();
  const signalsHit: string[] = [];

  for (const rule of CATEGORY_RULES) {
    let categoryScore = 0;
    for (const [token, weight] of rule.signals) {
      if (lower.includes(token)) {
        categoryScore += weight;
        signalsHit.push(`${rule.category}:${token}`);
      }
    }
    if (categoryScore > 0) scores.set(rule.category, categoryScore);
  }

  if (scores.size === 0) {
    return Object.freeze({
      category: "factual" as const,
      confidence: 0.5,
      signals: Object.freeze([]),
    });
  }

  let winner: QuestionCategory = "factual";
  let winnerScore = 0;
  let total = 0;
  for (const [cat, score] of scores) {
    total += score;
    if (score > winnerScore) {
      winnerScore = score;
      winner = cat;
    }
  }
  return Object.freeze({
    category: winner,
    confidence: total > 0 ? winnerScore / total : 0.5,
    signals: Object.freeze(signalsHit),
  });
}

// ── Backend selection ─────────────────────────────────────────

/**
 * Map a category to its preferred backend ordering. The router takes
 * the first N where N = `maxBackends` AND the provider is registered.
 */
const PREFERENCES: Readonly<Record<QuestionCategory, readonly BackendName[]>> = Object.freeze({
  factual: ["web-search", "web-fetch", "stack-overflow"] as const,
  academic: ["arxiv", "web-search", "web-fetch"] as const,
  news: ["web-search", "reddit", "web-fetch"] as const,
  code: ["github", "stack-overflow", "npm", "pypi", "web-search"] as const,
  multimedia: ["web-search", "reddit", "web-fetch"] as const,
});

/**
 * Pick the top `max` backends from the category preference that are
 * actually registered in `providers`. Backends not registered are silently
 * skipped here — the caller sees them as `status: "skipped"` later.
 */
export function pickBackends(
  category: QuestionCategory,
  providers: RouterProviders,
  max: number,
): readonly BackendName[] {
  const pref = PREFERENCES[category];
  const picked: BackendName[] = [];
  for (const name of pref) {
    if (picked.length >= max) break;
    if (providers[name] !== undefined) picked.push(name);
  }
  return Object.freeze(picked);
}

// ── Honest stubs ─────────────────────────────────────────────

/**
 * Sentinel-bearing stub: returns an empty array tagged with a __stubReason
 * property the router can read without leaking module state. Use this for
 * arxiv / reddit until proper API keys are wired.
 *
 * QB#7 per-session: the reason rides on the returned hits array so two
 * concurrent routers in the same process never alias their stub configs.
 */
export function honestStubBackend(reason: string): BackendFn {
  const tagged: BackendFn = async (_query: string) => {
    void _query;
    const arr: BackendHit[] = [];
    Object.defineProperty(arr, "__stubReason", { value: reason, enumerable: false });
    return Object.freeze(arr);
  };
  return tagged;
}

function readStubReason(hits: readonly BackendHit[]): string | undefined {
  const reason = (hits as unknown as { __stubReason?: string }).__stubReason;
  return typeof reason === "string" ? reason : undefined;
}

// ── Route ────────────────────────────────────────────────────

/**
 * Route a question: classify, pick backends, dispatch in parallel,
 * accumulate hits. Each backend's failure is isolated — one backend's
 * thrown error doesn't abort the others.
 */
export async function route(
  question: string,
  providers: RouterProviders,
  options?: RouteOptions,
): Promise<RouteResult> {
  const max = Math.max(1, options?.maxBackends ?? 3);
  const classification = options?.forceCategory
    ? Object.freeze({
        category: options.forceCategory,
        confidence: 1.0,
        signals: Object.freeze(["forced"]) as readonly string[],
      })
    : classify(question);

  const picked = pickBackends(classification.category, providers, max);
  const results = await Promise.all(
    picked.map<Promise<BackendResult>>(async (backend) => {
      const fn = providers[backend];
      if (!fn) {
        return Object.freeze({
          backend,
          status: "skipped" as const,
          hits: Object.freeze([]) as readonly BackendHit[],
          reason: "provider:not-registered",
        });
      }
      try {
        const hits = await fn(question);
        const stubReason = readStubReason(hits);
        if (hits.length === 0 && stubReason) {
          return Object.freeze({
            backend,
            status: "skipped" as const,
            hits: Object.freeze([]) as readonly BackendHit[],
            reason: stubReason,
          });
        }
        return Object.freeze({ backend, status: "ok" as const, hits: Object.freeze([...hits]) });
      } catch (err) {
        return Object.freeze({
          backend,
          status: "error" as const,
          hits: Object.freeze([]) as readonly BackendHit[],
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );

  const allHits: BackendHit[] = [];
  for (const r of results) for (const h of r.hits) allHits.push(h);

  // Honest skip-reason when nothing ran. Distinguishes "no providers
  // registered" (zero entries in `providers`) from "providers registered
  // but the classifier picked an empty set" — both are non-obvious silent
  // outcomes that previously returned an empty result with no signal.
  const providerCount = Object.keys(providers).length;
  let skipped: string | undefined;
  if (providerCount === 0) {
    skipped = "no providers registered";
  } else if (picked.length === 0) {
    skipped = "classifier picked no compatible backends";
  } else if (results.every((r) => r.status === "skipped")) {
    skipped = "all picked backends reported honest stubs (no live results)";
  }

  return Object.freeze({
    question,
    classification,
    picked,
    results: Object.freeze(results),
    allHits: Object.freeze(allHits),
    ...(skipped !== undefined ? { skipped } : {}),
  });
}

// ── Test exports ─────────────────────────────────────────────

export const _internals = Object.freeze({
  CATEGORY_RULES,
  PREFERENCES,
  readStubReason,
});
