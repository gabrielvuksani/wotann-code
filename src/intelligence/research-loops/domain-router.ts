/**
 * Domain-Aware Query Router — CLI-Anything pattern.
 *
 * Inspired by https://github.com/HKUDS/CLI-Anything. A typed `Domain` registry
 * keys research queries to the tool subsets that actually move the needle for
 * that domain (a coding query → code-search/run/diff tools; a science query →
 * paper-search/citation tools).
 *
 * Classification is two-staged:
 *   1. Keyword heuristic — fast, deterministic, side-effect free.
 *   2. Optional caller-supplied LLM tiebreaker (for ambiguous queries).
 *
 * The router DOES NOT make trading decisions or financial recommendations.
 * The "finance" domain only routes to public-data analysis tools (e.g.
 * filings, Q&A, research-paper search). No advice, no predictions.
 *
 * Quality bars:
 *   QB #6  honest stubs — when keyword heuristic + LLM both fail, the
 *          router returns "general" with confidence=0, never silently
 *          guesses a domain.
 *   QB #7  per-call state — every classify() call takes a query in;
 *          no module-level cache.
 *   QB #14 verification — domain-router.test.ts covers every branch.
 */

// ── Domain Registry ────────────────────────────────────

export type Domain = "coding" | "finance" | "science" | "general";

export interface DomainSpec {
  readonly id: Domain;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly tools: readonly string[];
}

const CODING: DomainSpec = Object.freeze({
  id: "coding" as const,
  description: "Programming, debugging, refactoring, code-search.",
  keywords: Object.freeze([
    "code",
    "function",
    "class",
    "method",
    "debug",
    "refactor",
    "typescript",
    "javascript",
    "python",
    "rust",
    "compile",
    "stacktrace",
    "import",
    "module",
    "algorithm",
    "lint",
    "build",
    "regex",
    "bug",
    "git",
  ]),
  tools: Object.freeze(["code-search", "lsp-symbols", "shell-run", "diff", "test-runner"]),
});

const FINANCE_INFO: DomainSpec = Object.freeze({
  id: "finance" as const,
  description:
    "Public-data analysis ONLY — SEC filings, financial reporting, accounting questions. " +
    "NEVER trading advice or market predictions.",
  keywords: Object.freeze([
    "10-k",
    "10-q",
    "8-k",
    "filing",
    "edgar",
    "balance sheet",
    "income statement",
    "cash flow",
    "annual report",
    "gaap",
    "ifrs",
    "earnings call",
    "shareholder",
    "audit",
    "accounting",
    "depreciation",
    "amortization",
    "ebitda",
    "revenue",
  ]),
  tools: Object.freeze(["filing-fetch", "table-extract", "doc-summarize", "citation-search"]),
});

const SCIENCE: DomainSpec = Object.freeze({
  id: "science" as const,
  description: "Academic research — papers, citations, datasets, methods.",
  keywords: Object.freeze([
    "paper",
    "study",
    "experiment",
    "hypothesis",
    "dataset",
    "doi",
    "citation",
    "abstract",
    "methodology",
    "p-value",
    "regression",
    "biology",
    "chemistry",
    "physics",
    "neuroscience",
    "genome",
    "molecule",
    "arxiv",
    "pubmed",
  ]),
  tools: Object.freeze(["paper-search", "citation-graph", "abstract-summarize", "consensus"]),
});

const GENERAL: DomainSpec = Object.freeze({
  id: "general" as const,
  description: "Default — when no other domain matches.",
  keywords: Object.freeze<string[]>([]),
  tools: Object.freeze(["web-search", "web-fetch"]),
});

const REGISTRY: Readonly<Record<Domain, DomainSpec>> = Object.freeze({
  coding: CODING,
  finance: FINANCE_INFO,
  science: SCIENCE,
  general: GENERAL,
});

export function listDomains(): readonly DomainSpec[] {
  return Object.freeze([CODING, FINANCE_INFO, SCIENCE, GENERAL]);
}

export function getDomain(id: Domain): DomainSpec {
  return REGISTRY[id];
}

// ── Classifier ─────────────────────────────────────────

export interface Classification {
  readonly domain: Domain;
  readonly confidence: number; // 0-1
  readonly reason: "keyword-match" | "llm-tiebreak" | "default";
  readonly hits: readonly string[];
}

/** Optional LLM tiebreaker — caller-supplied; provider-agnostic. */
export type DomainTiebreaker = (input: TiebreakerInput) => Promise<Domain>;

export interface TiebreakerInput {
  readonly query: string;
  readonly candidates: readonly Domain[];
}

export interface ClassifyOptions {
  readonly tiebreaker?: DomainTiebreaker;
}

/**
 * Classify a query into one Domain. Pure (apart from optional tiebreaker
 * side effects). Empty/whitespace query → general w/ confidence 0.
 */
export async function classify(
  query: string,
  options: ClassifyOptions = {},
): Promise<Classification> {
  if (typeof query !== "string") {
    throw new Error("domain-router: query must be string");
  }
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) {
    return Object.freeze({ domain: "general", confidence: 0, reason: "default", hits: [] });
  }

  // Keyword heuristic — count distinct keyword hits per domain.
  const hitCounts = new Map<Domain, string[]>();
  for (const dom of [CODING, FINANCE_INFO, SCIENCE]) {
    const hits: string[] = [];
    for (const kw of dom.keywords) {
      if (trimmed.includes(kw)) hits.push(kw);
    }
    if (hits.length > 0) hitCounts.set(dom.id, hits);
  }

  if (hitCounts.size === 0) {
    return Object.freeze({ domain: "general", confidence: 0, reason: "default", hits: [] });
  }

  if (hitCounts.size === 1) {
    const sole = hitCounts.entries().next().value;
    if (sole) {
      const [domain, hits] = sole;
      const confidence = Math.min(1, hits.length / 3);
      return Object.freeze({ domain, confidence, reason: "keyword-match", hits });
    }
  }

  // Multiple matches → highest-hit count wins; tie → tiebreaker, else first.
  const ranked = [...hitCounts.entries()].sort((a, b) => b[1].length - a[1].length);
  const top = ranked[0];
  const second = ranked[1];
  if (!top) {
    return Object.freeze({ domain: "general", confidence: 0, reason: "default", hits: [] });
  }
  if (second && top[1].length === second[1].length) {
    const candidates = ranked.map(([d]) => d);
    if (options.tiebreaker) {
      const chosen = await options.tiebreaker({ query, candidates });
      const hits = hitCounts.get(chosen) ?? [];
      return Object.freeze({
        domain: chosen,
        confidence: Math.min(1, hits.length / 3),
        reason: "llm-tiebreak",
        hits,
      });
    }
  }
  const [domain, hits] = top;
  return Object.freeze({
    domain,
    confidence: Math.min(1, hits.length / 3),
    reason: "keyword-match",
    hits,
  });
}

/** Return the tool subset for a query without dispatching. */
export async function toolsFor(
  query: string,
  options: ClassifyOptions = {},
): Promise<readonly string[]> {
  const c = await classify(query, options);
  return getDomain(c.domain).tools;
}
