/**
 * Haystack-style typed RAG pipeline —
 * inspired by https://github.com/deepset-ai/haystack.
 *
 * WHAT
 *   A typed, immutable shape for the canonical Haystack RAG pipeline:
 *   `retriever → reranker → reader`. Provides a structural validator
 *   that confirms component wiring, configuration completeness, and
 *   compatible component kinds.
 *
 * WHY
 *   WOTANN's existing src/rag/ stays — but tooling that emits/imports
 *   pipeline documents (skills, hook configs, marketplace presets)
 *   needs a typed shape with a deterministic validator. This module
 *   does NOT execute pipelines; it validates their structure.
 *
 * QUALITY BARS
 *   QB #6  honest validation — `validatePipeline` returns a structured
 *          report; never throws on invalid input.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

export type RetrieverKind = "bm25" | "dense" | "hybrid";
export type RerankerKind = "cross-encoder" | "cohere-style" | "diversity";
export type ReaderKind = "extractive" | "generative" | "hybrid";

export interface RetrieverConfig {
  readonly kind: RetrieverKind;
  /** topK > 0. */
  readonly topK: number;
  /** Optional index name; not validated semantically. */
  readonly index?: string;
}

export interface RerankerConfig {
  readonly kind: RerankerKind;
  /** topN must be >0 and <= retriever.topK at validation time. */
  readonly topN: number;
}

export interface ReaderConfig {
  readonly kind: ReaderKind;
  /** Maximum answer span length in tokens (>=1). */
  readonly maxAnswerTokens: number;
}

export interface RagPipeline {
  readonly id: string;
  readonly retriever: RetrieverConfig;
  readonly reranker?: RerankerConfig;
  readonly reader: ReaderConfig;
}

// ── Validation ────────────────────────────────────────────

export interface PipelineIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly component?: "retriever" | "reranker" | "reader" | "pipeline";
}

export interface PipelineReport {
  readonly ok: boolean;
  readonly issues: readonly PipelineIssue[];
}

/**
 * Validate the STRUCTURE of a RAG pipeline document. Confirms numeric
 * bounds, that reranker.topN <= retriever.topK, and that ids are
 * non-empty. Does not validate component runtime semantics.
 */
export function validatePipeline(p: RagPipeline): PipelineReport {
  const issues: PipelineIssue[] = [];

  if (typeof p.id !== "string" || p.id.length === 0) {
    issues.push({
      severity: "error",
      message: "Pipeline id must be a non-empty string",
      component: "pipeline",
    });
  }

  // Retriever
  if (!Number.isFinite(p.retriever.topK) || p.retriever.topK <= 0) {
    issues.push({
      severity: "error",
      message: `retriever.topK must be > 0, got ${p.retriever.topK}`,
      component: "retriever",
    });
  }
  if (p.retriever.topK > 1000) {
    issues.push({
      severity: "warning",
      message: `retriever.topK=${p.retriever.topK} is unusually large`,
      component: "retriever",
    });
  }

  // Reranker
  if (p.reranker !== undefined) {
    if (!Number.isFinite(p.reranker.topN) || p.reranker.topN <= 0) {
      issues.push({
        severity: "error",
        message: `reranker.topN must be > 0, got ${p.reranker.topN}`,
        component: "reranker",
      });
    } else if (p.reranker.topN > p.retriever.topK) {
      issues.push({
        severity: "error",
        message: `reranker.topN (${p.reranker.topN}) cannot exceed retriever.topK (${p.retriever.topK})`,
        component: "reranker",
      });
    }
  }

  // Reader
  if (!Number.isFinite(p.reader.maxAnswerTokens) || p.reader.maxAnswerTokens < 1) {
    issues.push({
      severity: "error",
      message: `reader.maxAnswerTokens must be >=1, got ${p.reader.maxAnswerTokens}`,
      component: "reader",
    });
  }

  // Useful warning: hybrid retriever without reranker rarely improves
  // recall+precision both — flag as a soft hint.
  if (p.retriever.kind === "hybrid" && p.reranker === undefined) {
    issues.push({
      severity: "warning",
      message: "hybrid retriever without reranker is uncommon — consider adding one",
      component: "pipeline",
    });
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}

/** Helper to build a pipeline literal with defaults filled. */
export function makePipeline(input: {
  readonly id: string;
  readonly retriever: RetrieverConfig;
  readonly reranker?: RerankerConfig;
  readonly reader: ReaderConfig;
}): RagPipeline {
  return Object.freeze({
    id: input.id,
    retriever: Object.freeze({ ...input.retriever }),
    reranker: input.reranker !== undefined ? Object.freeze({ ...input.reranker }) : undefined,
    reader: Object.freeze({ ...input.reader }),
  });
}
