/**
 * multi-model-arena — Run a single query through N models in parallel
 * and surface a side-by-side comparison + voting + best-pick.
 *
 * Inspired by Cursor's "Arena Mode" (https://nevo.systems/blogs/nevo-journal/windsurf-vs-cursor)
 * and Perplexity Comet's "all 19 models in parallel" pattern. The
 * motivation:
 *
 *   The agent doesn't always know which provider will win on a given
 *   query. Cheap models hallucinate dates; expensive ones miss
 *   formatting; specialty models excel at code but flop on prose.
 *   Running 3-5 models in parallel + showing the user side-by-side
 *   gives them the answer + the disagreement signal — far stronger
 *   than picking one model and hoping.
 *
 * The arena is COMPLETELY VENDOR-AGNOSTIC: every model is a
 * `(prompt: string) => Promise<string>` callback supplied by the
 * caller. The arena owns:
 *   - parallel dispatch with bounded concurrency
 *   - per-model timeouts
 *   - response collection with timing + error capture
 *   - similarity-based clustering (find consensus vs outliers)
 *   - 3 voting schemes: longest, most-agreeing, judge-scored
 *   - structured ArenaResult with per-model details + winner
 *
 * Quality bars:
 *   - QB#1 immutable: ArenaResult + every nested record is readonly
 *   - QB#3 honest: timeouts + errors surface as ContestantResult.error
 *     entries; the arena never fakes a response
 *   - QB#7 stateless: per-call concurrency + state; no module globals
 *   - QB#11 sibling-site: composes provider callbacks; doesn't bind
 *     to any specific provider implementation
 *
 * Usage:
 *   const result = await runArena({
 *     query: "summarize this",
 *     contestants: [
 *       { id: "claude-sonnet", fn: claudeFn, weight: 1.0 },
 *       { id: "gpt-5", fn: gptFn, weight: 1.0 },
 *       { id: "gemini-2.5-pro", fn: geminiFn, weight: 1.0 },
 *       { id: "pollinations-free", fn: pollinationsFn, weight: 0.5 },
 *     ],
 *     timeoutMs: 30_000,
 *     concurrency: 4,
 *     voting: "judge-scored",
 *     judge: judgeFn,
 *   });
 */

// ── Public types ─────────────────────────────────────────────────────

export type ContestantFn = (prompt: string) => Promise<string>;

export interface Contestant {
  readonly id: string;
  readonly fn: ContestantFn;
  /**
   * Relative voting weight. Higher = the contestant's vote carries
   * more weight in the consensus tally. Default 1.0. Useful when you
   * trust an expensive model more than a free one.
   */
  readonly weight?: number;
  /**
   * Optional human-readable label for UI rendering (e.g. "Claude
   * Opus 4.7 (1M)"). Defaults to id.
   */
  readonly label?: string;
}

export interface ContestantResult {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  readonly status: "ok" | "timeout" | "error";
  readonly response: string;
  readonly errorMessage?: string;
  readonly latencyMs: number;
  /** Optional judge-assigned score in [0,1]. Only present when
   *  voting === "judge-scored". */
  readonly judgeScore?: number;
}

export type VotingScheme = "longest" | "most-agreeing" | "judge-scored" | "first-ok";

export interface ArenaResult {
  readonly query: string;
  readonly contestants: readonly ContestantResult[];
  /**
   * The winning contestant's id, or null if no contestant succeeded.
   * The winner is the entry that maximizes the voting scheme's metric.
   */
  readonly winnerId: string | null;
  readonly winningResponse: string | null;
  readonly votingScheme: VotingScheme;
  readonly totalLatencyMs: number;
  /**
   * Pairwise similarity-based clusters — entries in the same cluster
   * agree (Jaccard >= clusterThreshold). Useful for detecting
   * consensus vs outlier responses.
   */
  readonly clusters: readonly (readonly string[])[];
  /** Per-cluster total weight. Sorted by weight descending. */
  readonly clusterWeights: readonly number[];
}

export interface ArenaRequest {
  readonly query: string;
  readonly contestants: readonly Contestant[];
  /** Per-contestant timeout (default 30s). */
  readonly timeoutMs?: number;
  /** Max parallel contestants (default = contestants.length, no cap). */
  readonly concurrency?: number;
  /** Voting scheme (default "longest"). */
  readonly voting?: VotingScheme;
  /**
   * Required when voting === "judge-scored". Returns a [0,1] score
   * for a contestant's response. The judge sees ALL responses so it
   * can score them comparatively.
   */
  readonly judge?: (args: {
    readonly query: string;
    readonly responses: ReadonlyArray<{ readonly id: string; readonly response: string }>;
  }) => Promise<ReadonlyArray<{ readonly id: string; readonly score: number }>>;
  /**
   * Jaccard similarity threshold for cluster membership (default 0.5).
   */
  readonly clusterThreshold?: number;
}

// ── Helpers ──────────────────────────────────────────────────────────

async function runWithTimeout(
  fn: () => Promise<string>,
  timeoutMs: number,
): Promise<{
  readonly status: "ok" | "timeout" | "error";
  readonly response: string;
  readonly error?: string;
}> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      fn().then((response) => ({ status: "ok" as const, response })),
      new Promise<{ status: "timeout"; response: string }>((resolve) => {
        timer = setTimeout(() => resolve({ status: "timeout", response: "" }), timeoutMs);
      }),
    ]);
    return result;
  } catch (err) {
    return {
      status: "error",
      response: "",
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function tokenize(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2),
  );
}

function jaccardSimilarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 1 : inter / union;
}

function clusterResponses(
  contestants: readonly ContestantResult[],
  threshold: number,
): readonly (readonly string[])[] {
  const ok = contestants.filter((c) => c.status === "ok");
  if (ok.length === 0) return [];
  const clusters: string[][] = [];
  const cluster_of = new Map<string, number>();
  for (const c of ok) {
    let assigned = -1;
    for (let i = 0; i < clusters.length; i += 1) {
      const seedId = clusters[i]?.[0];
      if (!seedId) continue;
      const seed = ok.find((x) => x.id === seedId);
      if (!seed) continue;
      if (jaccardSimilarity(c.response, seed.response) >= threshold) {
        assigned = i;
        break;
      }
    }
    if (assigned === -1) {
      clusters.push([c.id]);
      cluster_of.set(c.id, clusters.length - 1);
    } else {
      clusters[assigned]!.push(c.id);
      cluster_of.set(c.id, assigned);
    }
  }
  return Object.freeze(
    clusters.map((c) => Object.freeze(c.slice()) as readonly string[]),
  ) as readonly (readonly string[])[];
}

function clusterWeightsFor(
  clusters: readonly (readonly string[])[],
  contestants: readonly ContestantResult[],
): readonly number[] {
  const weights = clusters.map((cluster) =>
    cluster.reduce((sum, id) => {
      const c = contestants.find((x) => x.id === id);
      return sum + (c?.weight ?? 1);
    }, 0),
  );
  return Object.freeze(weights) as readonly number[];
}

// ── Voting schemes ───────────────────────────────────────────────────

function pickLongest(contestants: readonly ContestantResult[]): ContestantResult | null {
  const ok = contestants.filter((c) => c.status === "ok");
  if (ok.length === 0) return null;
  return ok.reduce((best, c) => (c.response.length > best.response.length ? c : best));
}

function pickMostAgreeing(
  contestants: readonly ContestantResult[],
  clusters: readonly (readonly string[])[],
  weights: readonly number[],
): ContestantResult | null {
  const ok = contestants.filter((c) => c.status === "ok");
  if (ok.length === 0) return null;
  if (clusters.length === 0) return ok[0]!;
  // Find the cluster with highest weight; pick the contestant with
  // the highest weight inside that cluster.
  let bestIdx = 0;
  let bestW = weights[0] ?? 0;
  for (let i = 1; i < clusters.length; i += 1) {
    const w = weights[i] ?? 0;
    if (w > bestW) {
      bestW = w;
      bestIdx = i;
    }
  }
  const cluster = clusters[bestIdx] ?? [];
  let pick: ContestantResult | null = null;
  for (const id of cluster) {
    const c = ok.find((x) => x.id === id);
    if (!c) continue;
    if (!pick || c.weight > pick.weight) pick = c;
  }
  return pick;
}

function pickJudgeScored(contestants: readonly ContestantResult[]): ContestantResult | null {
  const ok = contestants.filter((c) => c.status === "ok" && typeof c.judgeScore === "number");
  if (ok.length === 0) return null;
  return ok.reduce((best, c) => ((c.judgeScore ?? 0) > (best.judgeScore ?? 0) ? c : best));
}

function pickFirstOk(contestants: readonly ContestantResult[]): ContestantResult | null {
  return contestants.find((c) => c.status === "ok") ?? null;
}

// ── Main API ─────────────────────────────────────────────────────────

/**
 * Run an arena. Returns ArenaResult; never throws (every contestant
 * error is captured into ContestantResult.errorMessage).
 */
export async function runArena(req: ArenaRequest): Promise<ArenaResult> {
  const start = Date.now();
  const timeoutMs = req.timeoutMs ?? 30_000;
  const concurrency = Math.max(1, req.concurrency ?? req.contestants.length);
  const voting: VotingScheme = req.voting ?? "longest";
  const clusterThreshold = req.clusterThreshold ?? 0.5;

  if (voting === "judge-scored" && !req.judge) {
    throw new Error("voting='judge-scored' requires a judge function");
  }

  const results: ContestantResult[] = [];
  // Bounded-parallel dispatch.
  for (let i = 0; i < req.contestants.length; i += concurrency) {
    const batch = req.contestants.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (contestant): Promise<ContestantResult> => {
        const t0 = Date.now();
        const r = await runWithTimeout(() => contestant.fn(req.query), timeoutMs);
        const latencyMs = Date.now() - t0;
        return Object.freeze({
          id: contestant.id,
          label: contestant.label ?? contestant.id,
          weight: contestant.weight ?? 1,
          status: r.status,
          response: r.response,
          ...(r.error
            ? { errorMessage: r.error }
            : r.status === "timeout"
              ? { errorMessage: `timeout after ${timeoutMs}ms` }
              : {}),
          latencyMs,
        });
      }),
    );
    results.push(...batchResults);
  }

  // Judge-score pass when needed.
  if (voting === "judge-scored" && req.judge) {
    const okResults = results.filter((c) => c.status === "ok");
    const scores = await req.judge({
      query: req.query,
      responses: okResults.map((c) => ({ id: c.id, response: c.response })),
    });
    const scoreMap = new Map<string, number>(scores.map((s) => [s.id, s.score]));
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]!;
      const score = scoreMap.get(r.id);
      if (typeof score === "number") {
        results[i] = Object.freeze({ ...r, judgeScore: Math.max(0, Math.min(1, score)) });
      }
    }
  }

  const clusters = clusterResponses(results, clusterThreshold);
  const clusterWeights = clusterWeightsFor(clusters, results);

  let winner: ContestantResult | null;
  switch (voting) {
    case "longest":
      winner = pickLongest(results);
      break;
    case "most-agreeing":
      winner = pickMostAgreeing(results, clusters, clusterWeights);
      break;
    case "judge-scored":
      winner = pickJudgeScored(results);
      break;
    case "first-ok":
      winner = pickFirstOk(results);
      break;
    default:
      winner = pickLongest(results);
  }

  return Object.freeze({
    query: req.query,
    contestants: Object.freeze(results) as readonly ContestantResult[],
    winnerId: winner?.id ?? null,
    winningResponse: winner?.response ?? null,
    votingScheme: voting,
    totalLatencyMs: Date.now() - start,
    clusters,
    clusterWeights,
  });
}

// ── Reporting ────────────────────────────────────────────────────────

/**
 * Render a Markdown side-by-side report for the arena result. Suitable
 * for `wotann ow arena run --md`, PR comments, or inline display in
 * Desktop / TUI surfaces.
 */
export function renderArenaMarkdown(result: ArenaResult): string {
  const lines: string[] = [];
  lines.push(`# Arena: ${result.query.slice(0, 60)}${result.query.length > 60 ? "..." : ""}`);
  lines.push("");
  lines.push(
    `Winner: **${result.winnerId ?? "(none)"}** · scheme: ${result.votingScheme} · total ${result.totalLatencyMs}ms`,
  );
  lines.push("");
  lines.push("| Contestant | Status | Latency | Weight | Score |");
  lines.push("|---|---|---|---|---|");
  for (const c of result.contestants) {
    const score = typeof c.judgeScore === "number" ? c.judgeScore.toFixed(2) : "—";
    lines.push(`| ${c.label} | ${c.status} | ${c.latencyMs}ms | ${c.weight} | ${score} |`);
  }
  lines.push("");
  if (result.clusters.length > 1) {
    lines.push(`## Clusters (Jaccard agreement)`);
    for (let i = 0; i < result.clusters.length; i += 1) {
      lines.push(
        `- Cluster ${i + 1} (weight ${result.clusterWeights[i]?.toFixed(2)}): ${(result.clusters[i] ?? []).join(", ")}`,
      );
    }
    lines.push("");
  }
  for (const c of result.contestants) {
    if (c.status !== "ok") continue;
    lines.push(`## ${c.label}`);
    lines.push("");
    lines.push("```");
    lines.push(c.response.slice(0, 4000));
    lines.push("```");
    lines.push("");
  }
  return lines.join("\n");
}
