/**
 * Tool Output Truncation Middleware.
 *
 * Prevents a single large tool output (e.g., `cat` on a 10K-line file,
 * or `ls -R` on a huge directory) from consuming the entire context window.
 *
 * Strategy: keep the first `preserveHead` lines and last `preserveTail` lines,
 * insert a `[... truncated N lines ...]` marker in the middle.
 *
 * Runs in the `after` phase at order 6.5 (after ToolError, before Summarization).
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";
import { formatIsolatedPreview, OutputIsolationStore } from "../sandbox/output-isolator.js";
import { SessionArtifacts } from "../storage/session-artifacts.js";

// -- Types ----------------------------------------------------------------

export interface TruncationConfig {
  /** Maximum characters in a single tool output. Default: 8000 (~2000 tokens). */
  readonly maxToolOutputChars: number;
  /** Maximum lines in a single tool output. Default: 200. */
  readonly maxToolOutputLines: number;
  /** Message inserted at the truncation boundary. */
  readonly truncationMessage: string;
  /** Number of lines to keep from the start. Default: 50. */
  readonly preserveHead: number;
  /** Number of lines to keep from the end. Default: 30. */
  readonly preserveTail: number;
}

const DEFAULT_CONFIG: TruncationConfig = {
  maxToolOutputChars: 8000,
  maxToolOutputLines: 200,
  truncationMessage: "[... truncated {count} lines ...]",
  preserveHead: 50,
  preserveTail: 30,
};

// -- Statistics -----------------------------------------------------------

export interface TruncationStats {
  readonly totalTruncations: number;
  readonly totalLinesDropped: number;
  readonly totalCharsDropped: number;
}

// -- Middleware Class ------------------------------------------------------

/**
 * OutputTruncationMiddleware checks tool results and truncates oversized
 * outputs to prevent context window exhaustion.
 */
/**
 * Phase 13 Wave 3B: large-output isolation threshold. Outputs above
 * this size bypass plain truncation and go through the output-isolator
 * so the raw content is retained behind a handle while only a
 * compressed head+tail preview enters the model's context.
 */
const ISOLATION_SIZE_BYTES = 50 * 1024;

export class OutputTruncationMiddleware {
  private readonly config: TruncationConfig;
  private totalTruncations = 0;
  private totalLinesDropped = 0;
  private totalCharsDropped = 0;

  // Phase 13 Wave 3B: per-session isolation store. Handles survive for
  // the lifetime of the middleware instance. Callers can read the store
  // via getIsolationStore() to fetch full content by handle.
  private readonly isolationStore = new OutputIsolationStore();
  private totalIsolations = 0;

  // V9 ZW-4: persistent artifact spill. Stores oversize tool outputs at
  // ~/.wotann/artifacts/{sessionId}/ so the transcript carries a small
  // reference instead of the full payload. Survives process restart,
  // unlike the in-process isolation store.
  private readonly artifactStore = new SessionArtifacts();
  private totalArtifactSpills = 0;

  constructor(config?: Partial<TruncationConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * V9 ZW-4: spill a tool output to durable storage and return an inline
   * reference. Used by the middleware adapter when a `sessionId` is
   * available on the result. Best-effort — if spill fails we return null
   * and the caller falls through to plain truncation.
   */
  spillToolOutput(
    sessionId: string,
    toolName: string,
    content: string,
  ): { content: string; truncated: boolean; linesDropped: number } | null {
    try {
      // Use the tool name as the artifact name. SessionArtifacts.spill
      // sanitises it internally so unsafe chars become `_`.
      const record = this.artifactStore.spill(sessionId, toolName, content);
      this.totalArtifactSpills++;
      this.totalTruncations++;
      const linesDropped = content.split("\n").length;
      this.totalLinesDropped += linesDropped;
      this.totalCharsDropped += content.length;
      // Inline reference replaces the full payload. The model can ask for
      // the full content by tool-name later.
      const ref = `[Tool output spilled to artifact: ${record.path} (${record.sizeBytes} bytes, sha=${record.sha.slice(0, 8)})]`;
      return { content: ref, truncated: true, linesDropped };
    } catch {
      // Honest fallback — never block the agent on a spill I/O hiccup.
      return null;
    }
  }

  /** V9 ZW-4: artifact spill count this session. */
  getArtifactSpillCount(): number {
    return this.totalArtifactSpills;
  }

  /** V9 ZW-4: expose the artifact store for handle-based retrieval. */
  getArtifactStore(): SessionArtifacts {
    return this.artifactStore;
  }

  /**
   * Truncate content if it exceeds configured limits.
   * Returns the original content if within limits, or a truncated version
   * with head/tail preserved and a marker in the middle.
   *
   * Phase 13 Wave 3B: when content exceeds ISOLATION_SIZE_BYTES we skip
   * plain truncation and use the output-isolator so the full content is
   * preserved behind a handle instead of permanently discarded.
   */
  truncate(content: string): {
    readonly content: string;
    readonly truncated: boolean;
    readonly linesDropped: number;
  } {
    // Phase 13 Wave 3B: for >50KB outputs, isolate instead of truncate.
    // Honest: if isolation throws we fall through to normal truncation.
    if (content.length >= ISOLATION_SIZE_BYTES) {
      try {
        const iso = this.isolationStore.isolateAndStore(content);
        if (iso.compressionRatio < 1) {
          this.totalIsolations++;
          this.totalTruncations++;
          const elided = iso.elidedLines;
          this.totalLinesDropped += elided;
          this.totalCharsDropped += content.length - iso.previewSize;
          return {
            content: formatIsolatedPreview(iso),
            truncated: true,
            linesDropped: elided,
          };
        }
      } catch (err) {
        // Honest warn: never silently swallow an isolation failure.
        console.warn(
          `[OutputTruncation] isolation failed: ${(err as Error).message}; falling back to truncate`,
        );
      }
    }

    const lines = content.split("\n");
    const exceedsChars = content.length > this.config.maxToolOutputChars;
    const exceedsLines = lines.length > this.config.maxToolOutputLines;

    if (!exceedsChars && !exceedsLines) {
      return { content, truncated: false, linesDropped: 0 };
    }

    const headCount = Math.min(this.config.preserveHead, lines.length);
    const tailCount = Math.min(this.config.preserveTail, Math.max(0, lines.length - headCount));
    const droppedCount = lines.length - headCount - tailCount;

    if (droppedCount <= 0) {
      // Content is over char limit but not enough lines to split meaningfully
      return { content, truncated: false, linesDropped: 0 };
    }

    const head = lines.slice(0, headCount);
    const tail = lines.slice(lines.length - tailCount);
    const marker = this.config.truncationMessage.replace("{count}", String(droppedCount));

    const truncated = [...head, "", marker, "", ...tail].join("\n");

    this.totalTruncations++;
    this.totalLinesDropped += droppedCount;
    this.totalCharsDropped += content.length - truncated.length;

    return { content: truncated, truncated: true, linesDropped: droppedCount };
  }

  /** Phase 13 Wave 3B: expose the isolation store for handle-based retrieval. */
  getIsolationStore(): OutputIsolationStore {
    return this.isolationStore;
  }

  /** Phase 13 Wave 3B: count of isolations performed this session. */
  getIsolationCount(): number {
    return this.totalIsolations;
  }

  /**
   * Get truncation statistics for diagnostics.
   */
  getStats(): TruncationStats {
    return {
      totalTruncations: this.totalTruncations,
      totalLinesDropped: this.totalLinesDropped,
      totalCharsDropped: this.totalCharsDropped,
    };
  }

  /**
   * Reset statistics for a new session.
   */
  reset(): void {
    this.totalTruncations = 0;
    this.totalLinesDropped = 0;
    this.totalCharsDropped = 0;
  }
}

// -- Pipeline Middleware Adapter -------------------------------------------

/**
 * Create a Middleware adapter for the output truncation engine.
 * Runs at order 6.5 (between ToolError at 6 and Summarization at 7).
 * Operates in the `after` phase to inspect and truncate tool results.
 */
/**
 * V9 ZW-4 artifact-spill threshold. Tool outputs above this size go to
 * durable storage instead of being summarised by the in-context isolator.
 * The threshold is intentionally higher than ISOLATION_SIZE_BYTES so the
 * isolator handles the common case and the artifact spill catches the
 * truly huge outputs (full repo dumps, multi-MB log slices) that benefit
 * from cross-process persistence.
 */
const ARTIFACT_SPILL_THRESHOLD_BYTES = 200 * 1024; // 200 KB

export function createOutputTruncationMiddleware(instance: OutputTruncationMiddleware): Middleware {
  return {
    name: "OutputTruncation",
    order: 6.5,
    after(ctx: MiddlewareContext, result: AgentResult): AgentResult {
      if (!result.content) return result;

      // V9 ZW-4: for very large outputs spill the content to
      // ~/.wotann/artifacts/{sessionId}/ and replace inline with a
      // reference. Best-effort: failures fall through to plain truncation.
      // SessionArtifacts validates sessionId at the boundary; if the
      // pipeline ever passes a malformed id we silently fall through
      // rather than crash a tool result.
      if (
        typeof ctx.sessionId === "string" &&
        ctx.sessionId.length > 0 &&
        /^[A-Za-z0-9_-]+$/.test(ctx.sessionId) &&
        result.content.length >= ARTIFACT_SPILL_THRESHOLD_BYTES
      ) {
        const toolName = result.toolName ?? "unknown";
        const spill = instance.spillToolOutput(ctx.sessionId, toolName, result.content);
        if (spill !== null) {
          const traceNote = `[OutputTruncation] Spilled ${spill.linesDropped} lines from ${toolName} to artifact storage`;
          return {
            ...result,
            content: spill.content,
            followUp: result.followUp ? `${result.followUp}\n\n${traceNote}` : traceNote,
          };
        }
        // Spill failed — fall through to existing isolation/truncate path.
      }

      const { content, truncated, linesDropped } = instance.truncate(result.content);

      if (!truncated) return result;

      const traceNote = `[OutputTruncation] Truncated ${linesDropped} lines from ${result.toolName ?? "unknown"} output`;

      return {
        ...result,
        content,
        followUp: result.followUp ? `${result.followUp}\n\n${traceNote}` : traceNote,
      };
    },
  };
}
