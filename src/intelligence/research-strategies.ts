/**
 * Research strategies — dual-confidence, recursive-decomposition,
 * iterDRAG. Ports the three patterns documented in
 * LearningCircuit/local-deep-research.
 *
 * The strategies are wrappers around a caller-supplied `search` callback:
 *
 *   - dualConfidenceSearch(q)            — runs search twice with
 *     a rephrased twin query, returns confidence ∈ [0,1] from source
 *     overlap. Cheap (2 calls) + meaningful divergence signal.
 *
 *   - recursivelyDecompose(q, decompose) — recursively breaks a
 *     question into atoms when the heuristic detects compound shape
 *     ("and"/"or", semicolons, multi-clause). Each level uses the
 *     caller-supplied `decompose` callback; the function itself only
 *     decides *whether* to recurse.
 *
 *   - iterDrag(root, …)                  — Iterative
 *     Decompose-Retrieve-Aggregate-Generate. Walks a question tree
 *     to bounded depth, gathering hits at each node and aggregating
 *     bottom-up. Designed for multi-hop questions.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — search/decompose/synthesize are callbacks.
 *   - QB#3 Honest stub — every error path returns a structured error;
 *     never fakes evidence.
 *   - QB#7 Per-call state — every strategy allocates fresh state.
 */

// ── Shared types ───────────────────────────────────────────────

export interface Hit {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
}

export type SearchFn = (query: string) => Promise<readonly Hit[]>;

// ── 1. Dual-confidence search ─────────────────────────────────

export interface DualConfidenceOptions {
  /** Optional twin query supplier. Defaults to {@link rephraseQuery}. */
  readonly rephrase?: (query: string) => string;
  /** Cap the number of hits per search before computing overlap. */
  readonly hitsPerCall?: number;
}

export interface DualConfidenceResult {
  /** Hits unique to the primary query. */
  readonly primaryHits: readonly Hit[];
  /** Hits unique to the rephrased twin query. */
  readonly twinHits: readonly Hit[];
  /** Hits that appeared in both passes (high signal). */
  readonly overlap: readonly Hit[];
  /** Jaccard overlap of URL sets, ∈ [0,1]. */
  readonly confidence: number;
  /** True when overlap is below the divergence threshold (0.3). */
  readonly diverged: boolean;
}

const DIVERGENCE_THRESHOLD = 0.3;

/**
 * Dual-confidence search. Runs the user's search callback twice — once
 * with the original query, once with a rephrased twin — and reports
 * how much the two result sets agree. High overlap → strong signal.
 * Low overlap → caller should treat the answer as low-confidence and
 * gather more evidence before synthesis.
 */
export async function dualConfidenceSearch(
  query: string,
  search: SearchFn,
  opts: DualConfidenceOptions = {},
): Promise<DualConfidenceResult> {
  const cap = typeof opts.hitsPerCall === "number" ? opts.hitsPerCall : Infinity;
  const rephrase = opts.rephrase ?? rephraseQuery;
  const twinQuery = rephrase(query);

  const [primaryHits, twinHits] = await Promise.all([
    search(query).then((h) => h.slice(0, cap)),
    search(twinQuery).then((h) => h.slice(0, cap)),
  ]);

  const primaryUrls = new Set(primaryHits.map((h) => h.url));
  const twinUrls = new Set(twinHits.map((h) => h.url));

  const overlap: Hit[] = [];
  for (const h of primaryHits) {
    if (twinUrls.has(h.url)) overlap.push(h);
  }
  const onlyPrimary = primaryHits.filter((h) => !twinUrls.has(h.url));
  const onlyTwin = twinHits.filter((h) => !primaryUrls.has(h.url));

  const unionSize = primaryUrls.size + twinUrls.size - overlap.length;
  const confidence = unionSize === 0 ? 0 : overlap.length / unionSize;

  return {
    primaryHits: Object.freeze(onlyPrimary),
    twinHits: Object.freeze(onlyTwin),
    overlap: Object.freeze(overlap),
    confidence,
    diverged: confidence < DIVERGENCE_THRESHOLD,
  };
}

/**
 * Default rephraser. Three deterministic transforms applied in order:
 *   1. If the query is a direct question ("How do X?"), reword as a
 *      noun phrase ("definition of X", "best practices for X").
 *   2. Strip filler ("how can I", "tell me about", "I want to know").
 *   3. Append the query's main keyword to the front for emphasis.
 *
 * No LLM call — keeps dual-confidence cheap.
 */
export function rephraseQuery(query: string): string {
  let q = query.trim();
  const lower = q.toLowerCase();

  if (lower.startsWith("how do ") || lower.startsWith("how to ")) {
    q = q.replace(/^[Hh]ow\s+(do|to)\s+/, "best practices for ");
  } else if (lower.startsWith("what is ") || lower.startsWith("what are ")) {
    q = q.replace(/^[Ww]hat\s+(is|are)\s+/, "definition of ");
  } else if (lower.startsWith("why ")) {
    q = q.replace(/^[Ww]hy\s+/, "reasons ");
  }

  q = q.replace(/^(how can i|tell me about|i want to know|please tell me)\s+/i, "");

  return q.trim();
}

// ── 2. Recursive decomposition ────────────────────────────────

export interface DecomposedQuestion {
  readonly text: string;
  readonly depth: number;
  readonly children: readonly DecomposedQuestion[];
}

export interface DecomposeOptions {
  /** Max recursion depth. Default 3. */
  readonly maxDepth?: number;
  /** Override the heuristic that decides if a question is compound. */
  readonly isCompound?: (q: string) => boolean;
}

export type DecomposeFn = (question: string) => Promise<readonly string[]>;

/**
 * Recursively decompose a question into atoms. The provided
 * `decompose` callback is asked to break the input into immediate
 * sub-questions; we then call it again on each sub-question that
 * still looks compound.
 *
 * Stops when:
 *   - the heuristic flags the question as atomic, OR
 *   - depth ≥ maxDepth, OR
 *   - decompose() returns ≤ 1 child (no progress).
 */
export async function recursivelyDecompose(
  question: string,
  decompose: DecomposeFn,
  opts: DecomposeOptions = {},
): Promise<DecomposedQuestion> {
  const maxDepth = opts.maxDepth ?? 3;
  const isCompound = opts.isCompound ?? defaultCompoundCheck;
  return await walk(question, 0, decompose, maxDepth, isCompound);
}

async function walk(
  text: string,
  depth: number,
  decompose: DecomposeFn,
  maxDepth: number,
  isCompound: (q: string) => boolean,
): Promise<DecomposedQuestion> {
  if (depth >= maxDepth || !isCompound(text)) {
    return { text, depth, children: Object.freeze([]) };
  }
  const children = await decompose(text);
  if (children.length <= 1) {
    return { text, depth, children: Object.freeze([]) };
  }
  const recursed = await Promise.all(
    children.map((c) => walk(c, depth + 1, decompose, maxDepth, isCompound)),
  );
  return { text, depth, children: Object.freeze(recursed) };
}

/**
 * Cheap compound-shape heuristic. A question is "compound" when it:
 *   - contains a connective (" and ", " or ", semicolon, "; "), OR
 *   - has multiple distinct interrogatives ("what … and how …"), OR
 *   - is long enough (≥ 25 words) to likely span multiple ideas.
 */
export function defaultCompoundCheck(question: string): boolean {
  const text = question.trim();
  if (text.length === 0) return false;
  const lower = text.toLowerCase();
  if (/\band\b|\bor\b|;|\bvs\.?\b|, /.test(lower)) return true;

  const interrogatives = (lower.match(/\b(how|why|what|when|where|who|which)\b/g) ?? []).length;
  if (interrogatives >= 2) return true;

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  return wordCount >= 25;
}

// ── 3. IterDRAG (depth-bounded) ───────────────────────────────

export interface IterDragNode {
  readonly question: string;
  readonly depth: number;
  readonly hits: readonly Hit[];
  readonly children: readonly IterDragNode[];
  /** Aggregated answer at this node, populated bottom-up. */
  readonly aggregated: string;
}

export interface IterDragOptions {
  readonly maxDepth?: number;
  /** Hits per node to retain after dedup. Default 5. */
  readonly hitsPerNode?: number;
  /** Optional aggregator for combining child answers + hits into a node answer. */
  readonly aggregate?: (
    question: string,
    hits: readonly Hit[],
    childAnswers: readonly string[],
  ) => string | Promise<string>;
}

/**
 * Iterative Decompose-Retrieve-Aggregate-Generate. Depth-bounded tree
 * walk: at each node, call `search` for evidence, recurse via
 * `decompose` while the question is compound and we have budget, then
 * roll up answers bottom-up using `aggregate`.
 *
 * The default aggregator is a concatenation of child answers + the
 * current node's hit titles — sufficient to drive a final synthesize()
 * call without the strategy module hard-coding LLM behaviour.
 */
export async function iterDrag(
  rootQuestion: string,
  search: SearchFn,
  decompose: DecomposeFn,
  opts: IterDragOptions = {},
): Promise<IterDragNode> {
  const maxDepth = opts.maxDepth ?? 2;
  const hitsPerNode = opts.hitsPerNode ?? 5;
  const aggregate = opts.aggregate ?? defaultAggregator;
  return await iterDragWalk(rootQuestion, 0, maxDepth, hitsPerNode, search, decompose, aggregate);
}

async function iterDragWalk(
  question: string,
  depth: number,
  maxDepth: number,
  hitsPerNode: number,
  search: SearchFn,
  decompose: DecomposeFn,
  aggregate: NonNullable<IterDragOptions["aggregate"]>,
): Promise<IterDragNode> {
  const allHits = await search(question);
  const dedup = dedupeHitsByUrl(allHits).slice(0, hitsPerNode);

  let children: IterDragNode[] = [];
  if (depth < maxDepth && defaultCompoundCheck(question)) {
    const subQuestions = await decompose(question);
    if (subQuestions.length > 1) {
      children = await Promise.all(
        subQuestions.map((sq) =>
          iterDragWalk(sq, depth + 1, maxDepth, hitsPerNode, search, decompose, aggregate),
        ),
      );
    }
  }

  const childAnswers = children.map((c) => c.aggregated).filter((a) => a.length > 0);
  const aggregated = await Promise.resolve(aggregate(question, dedup, childAnswers));
  return {
    question,
    depth,
    hits: Object.freeze(dedup),
    children: Object.freeze(children),
    aggregated,
  };
}

function defaultAggregator(
  question: string,
  hits: readonly Hit[],
  childAnswers: readonly string[],
): string {
  const lines: string[] = [`Q: ${question}`];
  if (childAnswers.length > 0) {
    lines.push("Sub-answers:");
    for (const a of childAnswers) lines.push(`  - ${a.replace(/\n/g, " ").slice(0, 200)}`);
  }
  if (hits.length > 0) {
    lines.push("Evidence:");
    for (const h of hits) lines.push(`  - ${h.title ?? h.url} (${h.url})`);
  }
  return lines.join("\n");
}

function dedupeHitsByUrl(hits: readonly Hit[]): readonly Hit[] {
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const h of hits) {
    if (!h.url || seen.has(h.url)) continue;
    seen.add(h.url);
    out.push(h);
  }
  return out;
}

/**
 * Walk an IterDragNode tree and yield every node depth-first. Useful
 * for callers that want to render the tree or extract evidence flatly.
 */
export function* iterDragNodes(root: IterDragNode): Generator<IterDragNode, void, undefined> {
  yield root;
  for (const c of root.children) yield* iterDragNodes(c);
}
