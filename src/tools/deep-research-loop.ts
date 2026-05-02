/**
 * Deep research loop — autonomous web-research autopilot modeled on
 * dzhng/deep-research + karpathy/autoresearch.
 *
 *   query → search → fetch → extract → integrate → re-query if gaps
 *
 * Caller injects the LLM (for query generation + summary) and the
 * search backend. Cap at 10 iterations regardless of caller config —
 * a hard ceiling that prevents runaway loops. Honest stub: when no
 * search backend is wired, the very first iteration returns
 * `{ ok: false, error: "search-backend:missing" }`.
 *
 * QUALITY BARS
 *   - QB#1 immutable value types: every shape is `readonly`
 *   - QB#6 honest stub: missing search backend → explicit failure
 *   - QB#7 per-call state: caller passes options per call. The loop's
 *     internal state (running summary, visited URLs, iteration count)
 *     lives inside the closure, never at module scope.
 *   - QB#13 env guard: zero `process.env` reads
 *   - QB#19 zombie-instance check: the returned API is exercised by the
 *     test suite, not just declared.
 *
 * SECURITY: this module does NOT fetch URLs itself. It dispatches via
 * the injected `fetcher`, so SSRF guards / allowlists stay one level
 * up where they already exist (`src/security/ssrf-guard.ts` etc.).
 */

// ── Public types ─────────────────────────────────────────────────────────

export interface SearchHit {
  readonly url: string;
  readonly title: string;
  readonly snippet?: string;
}

export interface FetchedDocument {
  readonly url: string;
  readonly title: string;
  readonly text: string;
}

export interface DeepResearchSearch {
  readonly search: (query: string) => Promise<readonly SearchHit[]>;
}

export interface DeepResearchFetcher {
  readonly fetchText: (url: string) => Promise<FetchedDocument | null>;
}

export interface DeepResearchLlm {
  /** Produce the next search query given the running summary + remaining gaps. */
  readonly nextQuery: (
    runningSummary: string,
    gaps: readonly string[],
  ) => Promise<{ query: string | null; gaps: readonly string[] }>;
  /** Integrate freshly-fetched docs into the running summary. */
  readonly integrate: (
    runningSummary: string,
    docs: readonly FetchedDocument[],
  ) => Promise<{ summary: string; gaps: readonly string[] }>;
}

export interface DeepResearchOptions {
  readonly question: string;
  readonly maxIterations?: number;
  readonly maxFetchPerIter?: number;
  readonly search?: DeepResearchSearch;
  readonly fetcher: DeepResearchFetcher;
  readonly llm: DeepResearchLlm;
}

export interface DeepResearchIteration {
  readonly index: number;
  readonly query: string;
  readonly hits: readonly SearchHit[];
  readonly fetched: readonly FetchedDocument[];
  readonly summaryAfter: string;
  readonly gapsAfter: readonly string[];
}

export interface DeepResearchOk {
  readonly ok: true;
  readonly summary: string;
  readonly iterations: readonly DeepResearchIteration[];
  readonly visited: readonly string[];
  readonly stopped: "no-more-gaps" | "max-iterations" | "no-query";
}

export interface DeepResearchErr {
  readonly ok: false;
  readonly error: string;
  readonly iterations: readonly DeepResearchIteration[];
}

export type DeepResearchResult = DeepResearchOk | DeepResearchErr;

// ── Constants ───────────────────────────────────────────────────────────

const HARD_CAP = 10;
const DEFAULT_FETCH_PER_ITER = 3;

// ── Loop ────────────────────────────────────────────────────────────────

/**
 * Run the deep-research loop. Always returns a structured result; never
 * throws. Honors the 10-iteration hard cap regardless of caller input.
 */
export async function runDeepResearch(opts: DeepResearchOptions): Promise<DeepResearchResult> {
  const iterations: DeepResearchIteration[] = [];
  const visited = new Set<string>();

  if (!opts.search) {
    return { ok: false, error: "search-backend:missing", iterations: Object.freeze(iterations) };
  }
  if (!opts.question || opts.question.trim() === "") {
    return { ok: false, error: "question:empty", iterations: Object.freeze(iterations) };
  }

  const requestedMax = opts.maxIterations ?? HARD_CAP;
  const maxIter = Math.min(Math.max(1, requestedMax), HARD_CAP);
  const maxFetch = Math.max(1, opts.maxFetchPerIter ?? DEFAULT_FETCH_PER_ITER);

  let summary = "";
  let gaps: readonly string[] = Object.freeze([opts.question]);
  let stopped: DeepResearchOk["stopped"] = "max-iterations";

  for (let i = 0; i < maxIter; i++) {
    let query: string | null;
    try {
      const out = await opts.llm.nextQuery(summary, gaps);
      query = out.query;
      gaps = Object.freeze([...out.gaps]);
    } catch (e) {
      return {
        ok: false,
        error: `llm:nextQuery:${e instanceof Error ? e.message : String(e)}`,
        iterations: Object.freeze(iterations),
      };
    }

    if (!query) {
      stopped = "no-query";
      break;
    }

    let hits: readonly SearchHit[] = [];
    try {
      hits = await opts.search.search(query);
    } catch (e) {
      return {
        ok: false,
        error: `search:${e instanceof Error ? e.message : String(e)}`,
        iterations: Object.freeze(iterations),
      };
    }

    const toFetch = hits.filter((h) => !visited.has(h.url)).slice(0, maxFetch);
    const fetched: FetchedDocument[] = [];
    for (const hit of toFetch) {
      try {
        const doc = await opts.fetcher.fetchText(hit.url);
        visited.add(hit.url);
        if (doc) fetched.push(doc);
      } catch {
        // Per-hit fetch failures should not abort the loop; they're
        // recorded by absence in `fetched`.
        visited.add(hit.url);
      }
    }

    try {
      const out = await opts.llm.integrate(summary, fetched);
      summary = out.summary;
      gaps = Object.freeze([...out.gaps]);
    } catch (e) {
      return {
        ok: false,
        error: `llm:integrate:${e instanceof Error ? e.message : String(e)}`,
        iterations: Object.freeze(iterations),
      };
    }

    iterations.push(
      Object.freeze({
        index: i,
        query,
        hits: Object.freeze(hits),
        fetched: Object.freeze(fetched),
        summaryAfter: summary,
        gapsAfter: gaps,
      }),
    );

    if (gaps.length === 0) {
      stopped = "no-more-gaps";
      break;
    }
  }

  return {
    ok: true,
    summary,
    iterations: Object.freeze(iterations),
    visited: Object.freeze(Array.from(visited)),
    stopped,
  };
}

/** The hard cap — exposed so callers + tests can reference it. */
export const DEEP_RESEARCH_HARD_CAP = HARD_CAP;
