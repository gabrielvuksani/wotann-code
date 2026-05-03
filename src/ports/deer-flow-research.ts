/**
 * deer-flow Research Workflow — port of bytedance/deer-flow's
 * staged research pattern.
 *
 * WHAT
 *   deer-flow runs a research query through a 4-stage pipeline:
 *
 *     1. Coordinator — decides which research strategy to use.
 *     2. Planner     — decomposes the query into N sub-questions.
 *     3. Researcher  — runs each sub-question through search/fetch
 *                      and gathers evidence (one Researcher per sub-q,
 *                      parallel-safe).
 *     4. Reporter    — synthesizes findings into a coherent answer
 *                      with citations.
 *
 *   The shape is provider-agnostic: every stage is a callback the
 *   caller supplies. The orchestration logic — fan-out, evidence
 *   collection, citation tracking — is the value-add.
 *
 * WHY (leverage)
 *   WOTANN already has deep-research.ts (free-form research loop) and
 *   /research as a skill (uses different LLM scoring). It does NOT have
 *   a STAGED pipeline with a typed Plan -> parallel Research -> Report
 *   shape. deer-flow is the cleanest extant example.
 *
 *   Net new value: a structured research API that returns
 *   (sub-question, findings, citations) tuples a UI can render —
 *   exactly what /research's HTML output needs.
 *
 * QUALITY BARS
 *   QB#3  honest stub — every stage returns a discriminated union;
 *         the default fixture stages emit deterministic placeholders.
 *   QB#7  zero module-globals.
 *   QB#10 errors surface verbatim in `Findings.error`.
 *   QB#13 no env reads.
 *   QB#19 every type consumed.
 *   Vendor-agnostic — caller plugs in real LLM/search via callbacks.
 *
 * Future expansion:
 *   - Streaming progress events (currently returns when complete).
 *   - Multi-round refinement (Reporter feeds back into Planner if
 *     evidence is thin).
 *   - Pluggable citation extractor (currently passes through whatever
 *     the Researcher returns).
 */

// Types

/** A research query (the input to the pipeline). */
export interface ResearchQuery {
  readonly question: string;
  readonly maxSubQuestions?: number;
  readonly context?: string;
}

/** A sub-question produced by the Planner stage. */
export interface SubQuestion {
  readonly id: string;
  readonly text: string;
  readonly rationale: string;
}

/** A single piece of evidence collected by a Researcher. */
export interface Evidence {
  readonly source: string;
  readonly snippet: string;
  /** Free-form metadata (URL, title, retrieval timestamp, etc.). */
  readonly meta: Readonly<Record<string, string>>;
}

/** Findings for one sub-question. */
export interface Findings {
  readonly subQuestionId: string;
  readonly evidence: readonly Evidence[];
  /** Concise summary the Researcher generated from the evidence. */
  readonly summary: string;
  /** Verbatim error if this sub-question's research failed. */
  readonly error: string | null;
}

/** Final report synthesized by the Reporter. */
export interface ResearchReport {
  readonly question: string;
  readonly subQuestions: readonly SubQuestion[];
  readonly findings: readonly Findings[];
  readonly synthesis: string;
  readonly citations: readonly Evidence[];
}

/** Outcome of a full pipeline run (QB#3). */
export type ResearchOutcome =
  | { readonly ok: true; readonly report: ResearchReport }
  | { readonly ok: false; readonly stage: "planner" | "reporter"; readonly reason: string };

// Stage callbacks

/** Planner: question -> sub-questions. */
export type Planner = (
  query: ResearchQuery,
) => Promise<readonly SubQuestion[]> | readonly SubQuestion[];

/** Researcher: one sub-question -> evidence + summary. */
export type Researcher = (
  subQuestion: SubQuestion,
  context: string,
) => Promise<Findings> | Findings;

/** Reporter: synthesize findings into a report. */
export type Reporter = (
  query: ResearchQuery,
  subQuestions: readonly SubQuestion[],
  findings: readonly Findings[],
) =>
  | Promise<{ readonly synthesis: string; readonly citations: readonly Evidence[] }>
  | { readonly synthesis: string; readonly citations: readonly Evidence[] };

/** Pipeline configuration — caller supplies all three stages. */
export interface ResearchPipeline {
  readonly planner: Planner;
  readonly researcher: Researcher;
  readonly reporter: Reporter;
}

// Fixture stages (honest stubs per QB#3 — deterministic output)

/**
 * Build a fixture pipeline that returns deterministic placeholders.
 * Useful for tests and as a "no LLM available" fallback the user can
 * see is fake (no silent success).
 */
export function fixturePipeline(): ResearchPipeline {
  return {
    planner: (query) => {
      // 2 sub-questions per query, deterministic ids.
      const max = query.maxSubQuestions ?? 2;
      const out: SubQuestion[] = [];
      for (let i = 0; i < max; i++) {
        out.push({
          id: `subq-${i + 1}`,
          text: `[fixture-planner] aspect ${i + 1} of: ${query.question}`,
          rationale: "fixture rationale",
        });
      }
      return out;
    },
    researcher: (sq) => ({
      subQuestionId: sq.id,
      evidence: [
        {
          source: "fixture://placeholder",
          snippet: `[fixture-researcher] evidence for "${sq.text}"`,
          meta: { kind: "fixture" },
        },
      ],
      summary: `[fixture-summary] ${sq.text}`,
      error: null,
    }),
    reporter: (query, _subQuestions, findings) => ({
      synthesis: `[fixture-reporter] ${query.question} (${findings.length} sub-questions)`,
      citations: findings.flatMap((f) => f.evidence),
    }),
  };
}

// Pipeline runner

/**
 * Run a research query through the full pipeline. Stages are awaited
 * sequentially; researchers run sub-questions in parallel via
 * Promise.all (each researcher is independent — no shared state).
 *
 * Errors:
 *   - Planner throw -> ok:false at planner stage (entire run aborts).
 *   - Researcher throw -> error stamped onto that sub-question's
 *     Findings; pipeline continues.
 *   - Reporter throw -> ok:false at reporter stage.
 */
export async function runResearch(
  query: ResearchQuery,
  pipeline: ResearchPipeline,
): Promise<ResearchOutcome> {
  // Stage 1: Planner
  let subQuestions: readonly SubQuestion[];
  try {
    subQuestions = await pipeline.planner(query);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stage: "planner", reason: `planner threw: ${msg}` };
  }
  if (subQuestions.length === 0) {
    return { ok: false, stage: "planner", reason: "planner returned no sub-questions" };
  }

  // Stage 2: parallel Researchers
  const ctx = query.context ?? "";
  const findingsResults = await Promise.all(
    subQuestions.map(async (sq): Promise<Findings> => {
      try {
        return await pipeline.researcher(sq, ctx);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          subQuestionId: sq.id,
          evidence: [],
          summary: "",
          error: `researcher threw: ${msg}`,
        };
      }
    }),
  );

  // Stage 3: Reporter
  let report: { synthesis: string; citations: readonly Evidence[] };
  try {
    report = await pipeline.reporter(query, subQuestions, findingsResults);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stage: "reporter", reason: `reporter threw: ${msg}` };
  }

  return {
    ok: true,
    report: {
      question: query.question,
      subQuestions,
      findings: findingsResults,
      synthesis: report.synthesis,
      citations: report.citations,
    },
  };
}

/**
 * Convenience: count how many sub-questions encountered errors. Useful
 * for callers that want a quality signal without re-iterating.
 */
export function countErrors(report: ResearchReport): number {
  return report.findings.filter((f) => f.error !== null).length;
}

/**
 * Convenience: extract distinct sources from a report's citations.
 * Sorted alphabetically for stable rendering.
 */
export function distinctSources(report: ResearchReport): readonly string[] {
  const set = new Set<string>();
  for (const c of report.citations) set.add(c.source);
  return Array.from(set).sort();
}
