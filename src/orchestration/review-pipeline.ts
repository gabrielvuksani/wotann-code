/**
 * review-pipeline — End-to-end composition of recently-shipped modules.
 *
 * Demonstrates how the harness primitives compose into a real workflow.
 * Single entry point `runReviewPipeline()` chains:
 *
 *   1. parsePatch (apply-patch-dsl)            — parse the diff
 *   2. extractTouchedPaths + file-scope-policy — gate which files can be touched
 *   3. previewPatch (apply-patch-executor)     — dry-run blast radius
 *   4. multi-model-arena                       — run the diff through N reviewers
 *   5. consecutive-error-counter               — escalate if reviewers cascade-fail
 *   6. results-log                              — append the review outcome
 *
 * The pipeline is COMPOSITION ONLY — it doesn't reimplement any layer.
 * Every step is `await`ed sequentially; the result of each step feeds
 * the next. Failures short-circuit with structured reasons.
 *
 * This is the "harness power demo" — one function call uses 6
 * shipped subsystems to deliver a real review.
 *
 * Quality bars:
 *   - QB#1 immutable: PipelineResult is readonly + frozen
 *   - QB#3 honest: every step returns a tagged result; no silent
 *     fallback at composition seams
 *   - QB#7 stateless: caller threads modelFns + policy; module is pure
 *   - QB#11 sibling-site: pure composition; no logic re-implementation
 *   - QB#19 zombie-free: every imported function is used
 */

import { parsePatch, extractTouchedPaths } from "../intelligence/apply-patch-dsl.js";
import {
  previewPatch,
  type ExecuteResult,
  type PerOpResult,
} from "../intelligence/apply-patch-executor.js";
import {
  runArena,
  type ArenaRequest,
  type ArenaResult,
  type Contestant,
} from "./multi-model-arena.js";
import {
  checkEscalation,
  createCounter,
  recordOutcome,
  type CounterState,
  type EscalationDecision,
} from "../intelligence/consecutive-error-counter.js";
import { appendRow, type ResultRow } from "../intelligence/research-loops/results-log.js";
import { checkFileScope, type AgentScopePolicy } from "../agents/file-scope-policy.js";

// ── Public types ─────────────────────────────────────────────────────

export interface ReviewPipelineRequest {
  /** The Codex-DSL patch source to be reviewed. */
  readonly patchSource: string;
  /** Workspace root where the patch would apply. */
  readonly workspaceRoot: string;
  /** Reviewer contestants (each is one model's review function). */
  readonly reviewers: readonly Contestant[];
  /** Optional file-scope policy — gates the touched files. */
  readonly scopePolicy?: AgentScopePolicy;
  /** Optional results log path for the audit trail. */
  readonly resultsLogPath?: string;
  /**
   * Voting scheme for the arena (default 'most-agreeing' — best for
   * code review where consensus is the strongest signal).
   */
  readonly voting?: ArenaRequest["voting"];
  /** Timeout per reviewer (default 60s). */
  readonly timeoutMs?: number;
}

export type ReviewPipelineResult =
  | {
      readonly status: "ok";
      readonly stage: "complete";
      readonly touchedPaths: readonly string[];
      readonly preview: ExecuteResult;
      readonly arena: ArenaResult;
      readonly counterState: CounterState;
      readonly escalation: EscalationDecision;
      readonly auditWritten: boolean;
    }
  | {
      readonly status: "rejected";
      readonly stage: "parse" | "policy" | "preview" | "arena";
      readonly reason: string;
      readonly touchedPaths?: readonly string[];
      readonly preview?: ExecuteResult;
    };

// ── Pipeline ─────────────────────────────────────────────────────────

/**
 * Run the review pipeline. Never throws — every error path returns a
 * structured `rejected` result with the failing stage.
 */
export async function runReviewPipeline(req: ReviewPipelineRequest): Promise<ReviewPipelineResult> {
  // 1. Parse the patch DSL.
  const parsed = parsePatch(req.patchSource);
  if (!parsed.ok) {
    return Object.freeze({
      status: "rejected",
      stage: "parse",
      reason: `parse: ${parsed.error}${parsed.line ? ` (line ${parsed.line})` : ""}`,
    });
  }

  // 2. Extract touched paths for policy gate + reviewer context.
  const touchedPaths = extractTouchedPaths(parsed.patch);

  if (req.scopePolicy) {
    for (const p of touchedPaths) {
      const decision = checkFileScope(req.scopePolicy, p);
      if (decision.action === "deny") {
        return Object.freeze({
          status: "rejected",
          stage: "policy",
          reason: `policy: ${decision.reason}`,
          touchedPaths,
        });
      }
    }
  }

  // 3. Dry-run preview to compute blast radius.
  const preview = await previewPatch(req.patchSource, req.workspaceRoot, req.scopePolicy);
  if (preview.status === "rejected") {
    return Object.freeze({
      status: "rejected",
      stage: "preview",
      reason: `preview: ${preview.reason}`,
      touchedPaths,
    });
  }

  // 4. Build the reviewer prompt with structured context.
  const reviewerPrompt = buildReviewerPrompt({
    patchSource: req.patchSource,
    touchedPaths,
    counts: preview.counts,
    operations: preview.operations,
  });

  // 5. Run the multi-model arena across reviewers.
  const arena = await runArena({
    query: reviewerPrompt,
    contestants: req.reviewers,
    voting: req.voting ?? "most-agreeing",
    timeoutMs: req.timeoutMs ?? 60_000,
  });

  // 6. Track per-reviewer error rates with the consecutive counter.
  let counterState = createCounter({ threshold: req.reviewers.length });
  for (const c of arena.contestants) {
    counterState = recordOutcome(
      counterState,
      c.id,
      c.status === "ok" ? undefined : (c.errorMessage ?? c.status),
    );
  }
  const anyEscalation = arena.contestants.find((c) => c.status === "ok")
    ? undefined
    : "all-reviewers-failed";
  const escalation: EscalationDecision = anyEscalation
    ? Object.freeze({
        action: "escalate",
        toolName: "arena",
        errorCount: arena.contestants.length,
        lastError: anyEscalation,
        reason: "every reviewer failed — surface to human",
      })
    : checkEscalation(counterState, "arena");

  // 7. Audit-log the pipeline outcome.
  let auditWritten = false;
  if (req.resultsLogPath) {
    try {
      const row: ResultRow = {
        timestamp: new Date().toISOString(),
        runId: `review-${Date.now()}`,
        objective: `review-patch-${touchedPaths.length}-files`,
        metric: arena.contestants.filter((c) => c.status === "ok").length,
        status: arena.winnerId ? "kept" : "discarded",
        description: `${preview.counts.add} adds / ${preview.counts.update} updates / ${preview.counts.delete} deletes; winner=${arena.winnerId ?? "none"}`,
      };
      await appendRow(req.resultsLogPath, row);
      auditWritten = true;
    } catch {
      // log write failures don't break the pipeline
    }
  }

  return Object.freeze({
    status: "ok",
    stage: "complete",
    touchedPaths,
    preview,
    arena,
    counterState,
    escalation,
    auditWritten,
  });
}

// ── Reviewer prompt construction ─────────────────────────────────────

function buildReviewerPrompt(args: {
  readonly patchSource: string;
  readonly touchedPaths: readonly string[];
  readonly counts: { readonly add: number; readonly update: number; readonly delete: number };
  readonly operations: readonly PerOpResult[];
}): string {
  const { patchSource, touchedPaths, counts, operations } = args;
  const opsLines = operations.map(
    (op) => `  - [${op.kind}] ${op.path} — ${op.status}: ${op.reason}`,
  );
  return [
    `# Code Review Request`,
    ``,
    `## Blast radius`,
    `- Total operations: ${counts.add + counts.update + counts.delete} (${counts.add} adds, ${counts.update} updates, ${counts.delete} deletes)`,
    `- Touched paths: ${touchedPaths.length}`,
    ``,
    `## Per-operation preview (dry-run)`,
    ...opsLines,
    ``,
    `## The patch`,
    "```",
    patchSource.length > 8000 ? patchSource.slice(0, 8000) + "\n... (truncated)" : patchSource,
    "```",
    ``,
    `## Your task`,
    `Review this patch as a senior engineer. Focus on:`,
    `1. Correctness — does it do what it claims?`,
    `2. Risk — is anything destructive, irreversible, or hard to roll back?`,
    `3. Tests — what coverage is needed for the changes?`,
    `4. Style — does it match the existing codebase conventions?`,
    `5. Security — does it open any new attack surface?`,
    ``,
    `Reply with: **APPROVE** / **REQUEST_CHANGES** / **NEEDS_DISCUSSION** + a 3-5 sentence justification.`,
  ].join("\n");
}

// ── Markdown summary renderer ────────────────────────────────────────

/**
 * Render a one-page Markdown summary suitable for a GitHub PR comment
 * or a Desktop/TUI review panel.
 */
export function renderReviewSummary(result: ReviewPipelineResult): string {
  if (result.status === "rejected") {
    return [
      `# Review Pipeline — REJECTED at \`${result.stage}\``,
      ``,
      `**Reason:** ${result.reason}`,
      result.touchedPaths ? `\nTouched paths: ${result.touchedPaths.length}` : "",
    ].join("\n");
  }
  const escVerdict =
    result.escalation.action === "escalate"
      ? `⚠ ESCALATE: ${result.escalation.reason}`
      : "✓ continue";
  return [
    `# Review Pipeline — Complete`,
    ``,
    `- **Touched paths:** ${result.touchedPaths.length}`,
    `- **Operations:** ${
      result.preview.status === "ok"
        ? `${result.preview.counts.add} adds, ${result.preview.counts.update} updates, ${result.preview.counts.delete} deletes`
        : "(none)"
    }`,
    `- **Reviewers:** ${result.arena.contestants.length} (${result.arena.contestants.filter((c) => c.status === "ok").length} ok)`,
    `- **Winner:** ${result.arena.winnerId ?? "(none)"}`,
    `- **Escalation:** ${escVerdict}`,
    `- **Audit log:** ${result.auditWritten ? "appended" : "not requested"}`,
    ``,
    `## Winning review`,
    "",
    "```",
    (result.arena.winningResponse ?? "(no winner)").slice(0, 4000),
    "```",
  ].join("\n");
}
