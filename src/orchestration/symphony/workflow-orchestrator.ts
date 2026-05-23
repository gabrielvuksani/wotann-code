import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type SymphonyIssueState = "ready" | "in_progress" | "blocked" | "done";
export type SymphonyRunStatus = "done" | "continue" | "blocked" | "failed";

export interface SymphonyIssue {
  readonly id: string;
  readonly key: string;
  readonly tracker: "github" | "linear" | "jira" | string;
  readonly title: string;
  readonly body?: string;
  readonly url?: string;
  readonly state: SymphonyIssueState;
  readonly labels: readonly string[];
  readonly priority: number;
  readonly updatedAt: number;
}

export interface SymphonyTracker {
  readonly id: string;
  listIssues(): Promise<readonly SymphonyIssue[]>;
  claimIssue(issue: SymphonyIssue, workspacePath: string): Promise<void>;
  recordProgress(issue: SymphonyIssue, update: SymphonyProgressUpdate): Promise<void>;
}

export interface SymphonyProgressUpdate {
  readonly status: "started" | "turn" | "done" | "blocked" | "failed" | "stalled";
  readonly message: string;
  readonly turn: number;
  readonly workspacePath: string;
}

export interface SymphonyAgentTurnInput {
  readonly issue: SymphonyIssue;
  readonly workspacePath: string;
  readonly turn: number;
  readonly previousOutput: string | null;
}

export interface SymphonyAgentTurnOutput {
  readonly status: SymphonyRunStatus;
  readonly output: string;
  readonly progressChanged: boolean;
}

export type SymphonyAgentRunner = (
  input: SymphonyAgentTurnInput,
) => Promise<SymphonyAgentTurnOutput>;

export interface SymphonyWorkflowConfig {
  readonly trackers: readonly SymphonyTracker[];
  readonly runAgent: SymphonyAgentRunner;
  readonly workspaceRoot: string;
  readonly maxConcurrentAgents?: number;
  readonly perStateCaps?: Partial<Record<SymphonyIssueState, number>>;
  readonly maxTurns?: number;
  readonly maxRetries?: number;
  readonly retryBaseMs?: number;
  readonly stallAfterMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onEvent?: (event: SymphonyWorkflowEvent) => void;
}

export type SymphonyWorkflowEvent =
  | { readonly type: "issues-loaded"; readonly count: number }
  | { readonly type: "issue-start"; readonly issue: SymphonyIssue; readonly workspacePath: string }
  | { readonly type: "issue-turn"; readonly issue: SymphonyIssue; readonly turn: number; readonly status: SymphonyRunStatus }
  | { readonly type: "issue-retry"; readonly issue: SymphonyIssue; readonly attempt: number; readonly delayMs: number; readonly error: string }
  | { readonly type: "issue-end"; readonly result: SymphonyIssueRunResult };

export interface SymphonyIssueRunResult {
  readonly issue: SymphonyIssue;
  readonly workspacePath: string;
  readonly status: "done" | "blocked" | "failed" | "stalled" | "max-turns";
  readonly turns: number;
  readonly attempts: number;
  readonly output: string;
  readonly error?: string;
}

export interface SymphonyWorkflowResult {
  readonly started: number;
  readonly completed: number;
  readonly blocked: number;
  readonly failed: number;
  readonly stalled: number;
  readonly maxTurns: number;
  readonly results: readonly SymphonyIssueRunResult[];
}

export async function runSymphonyWorkflow(
  config: SymphonyWorkflowConfig,
): Promise<SymphonyWorkflowResult> {
  if (config.trackers.length === 0) {
    throw new Error("runSymphonyWorkflow requires at least one tracker");
  }
  const maxConcurrentAgents = Math.max(1, config.maxConcurrentAgents ?? 3);
  const maxTurns = Math.max(1, config.maxTurns ?? 5);
  const maxRetries = Math.max(0, config.maxRetries ?? 2);
  const retryBaseMs = Math.max(0, config.retryBaseMs ?? 500);
  const stallAfterMs = Math.max(1, config.stallAfterMs ?? 10 * 60 * 1000);
  const now = config.now ?? (() => Date.now());
  const sleep = config.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const issues = await loadAllIssues(config.trackers);
  config.onEvent?.({ type: "issues-loaded", count: issues.length });
  const candidates = selectIssues(issues, config.perStateCaps);
  const results = await mapWithConcurrency(candidates, maxConcurrentAgents, (issue) =>
    runIssue({
      issue,
      tracker: resolveTracker(config.trackers, issue),
      workspaceRoot: config.workspaceRoot,
      runAgent: config.runAgent,
      maxTurns,
      maxRetries,
      retryBaseMs,
      stallAfterMs,
      now,
      sleep,
      onEvent: config.onEvent,
    }),
  );

  return {
    started: results.length,
    completed: results.filter((result) => result.status === "done").length,
    blocked: results.filter((result) => result.status === "blocked").length,
    failed: results.filter((result) => result.status === "failed").length,
    stalled: results.filter((result) => result.status === "stalled").length,
    maxTurns: results.filter((result) => result.status === "max-turns").length,
    results,
  };
}

export function createAutonomousSymphonyRunner(options: {
  readonly execute: (task: string) => Promise<{ readonly output: string; readonly done: boolean }>;
}): SymphonyAgentRunner {
  return async ({ issue, turn, previousOutput }) => {
    const output = await options.execute(
      [
        `Issue ${issue.key}: ${issue.title}`,
        issue.body ? `\n${issue.body}` : "",
        previousOutput ? `\nPrevious turn output:\n${previousOutput}` : "",
        `\nContinuation turn: ${turn}`,
      ].join(""),
    );
    return {
      status: output.done ? "done" : "continue",
      output: output.output,
      progressChanged: output.output !== previousOutput,
    };
  };
}

async function loadAllIssues(trackers: readonly SymphonyTracker[]): Promise<readonly SymphonyIssue[]> {
  const settled = await Promise.all(
    trackers.map(async (tracker) => {
      const issues = await tracker.listIssues();
      return issues.map((issue) => ({ ...issue, tracker: issue.tracker || tracker.id }));
    }),
  );
  return Object.freeze(settled.flat());
}

function selectIssues(
  issues: readonly SymphonyIssue[],
  perStateCaps: Partial<Record<SymphonyIssueState, number>> = { ready: Infinity },
): readonly SymphonyIssue[] {
  const seenByState = new Map<SymphonyIssueState, number>();
  return [...issues]
    .filter((issue) => issue.state !== "done")
    .sort((a, b) => b.priority - a.priority || a.updatedAt - b.updatedAt || a.key.localeCompare(b.key))
    .filter((issue) => {
      const cap = perStateCaps[issue.state] ?? (issue.state === "ready" ? Infinity : 0);
      const seen = seenByState.get(issue.state) ?? 0;
      if (seen >= cap) return false;
      seenByState.set(issue.state, seen + 1);
      return true;
    });
}

async function runIssue(args: {
  readonly issue: SymphonyIssue;
  readonly tracker: SymphonyTracker;
  readonly workspaceRoot: string;
  readonly runAgent: SymphonyAgentRunner;
  readonly maxTurns: number;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly stallAfterMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly onEvent?: (event: SymphonyWorkflowEvent) => void;
}): Promise<SymphonyIssueRunResult> {
  const workspacePath = allocateWorkspace(args.workspaceRoot, args.issue);
  mkdirSync(workspacePath, { recursive: true });
  args.onEvent?.({ type: "issue-start", issue: args.issue, workspacePath });

  let attempts = 0;
  for (;;) {
    attempts++;
    try {
      await args.tracker.claimIssue(args.issue, workspacePath);
      await args.tracker.recordProgress(args.issue, {
        status: "started",
        message: `Started in ${workspacePath}`,
        turn: 0,
        workspacePath,
      });
      const result = await runContinuationTurns({ ...args, workspacePath, attempts });
      args.onEvent?.({ type: "issue-end", result });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempts > args.maxRetries) {
        const result: SymphonyIssueRunResult = {
          issue: args.issue,
          workspacePath,
          status: "failed",
          turns: 0,
          attempts,
          output: "",
          error: message,
        };
        args.onEvent?.({ type: "issue-end", result });
        return result;
      }
      const delayMs = args.retryBaseMs * 2 ** (attempts - 1);
      args.onEvent?.({
        type: "issue-retry",
        issue: args.issue,
        attempt: attempts,
        delayMs,
        error: message,
      });
      await args.sleep(delayMs);
    }
  }
}

async function runContinuationTurns(args: {
  readonly issue: SymphonyIssue;
  readonly tracker: SymphonyTracker;
  readonly runAgent: SymphonyAgentRunner;
  readonly workspacePath: string;
  readonly maxTurns: number;
  readonly stallAfterMs: number;
  readonly now: () => number;
  readonly attempts: number;
  readonly onEvent?: (event: SymphonyWorkflowEvent) => void;
}): Promise<SymphonyIssueRunResult> {
  let previousOutput: string | null = null;
  let lastProgressAt = args.now();
  for (let turn = 1; turn <= args.maxTurns; turn++) {
    const output = await args.runAgent({
      issue: args.issue,
      workspacePath: args.workspacePath,
      turn,
      previousOutput,
    });
    args.onEvent?.({ type: "issue-turn", issue: args.issue, turn, status: output.status });
    await args.tracker.recordProgress(args.issue, {
      status: output.status === "continue" ? "turn" : output.status,
      message: output.output,
      turn,
      workspacePath: args.workspacePath,
    });

    if (output.progressChanged) {
      lastProgressAt = args.now();
    } else if (args.now() - lastProgressAt >= args.stallAfterMs) {
      await args.tracker.recordProgress(args.issue, {
        status: "stalled",
        message: `No progress for ${args.now() - lastProgressAt}ms`,
        turn,
        workspacePath: args.workspacePath,
      });
      return finish(args, "stalled", turn, output.output);
    }

    previousOutput = output.output;
    if (output.status === "done") return finish(args, "done", turn, output.output);
    if (output.status === "blocked") return finish(args, "blocked", turn, output.output);
    if (output.status === "failed") return finish(args, "failed", turn, output.output);
  }
  return finish(args, "max-turns", args.maxTurns, previousOutput ?? "");
}

function finish(
  args: {
    readonly issue: SymphonyIssue;
    readonly workspacePath: string;
    readonly attempts: number;
  },
  status: SymphonyIssueRunResult["status"],
  turns: number,
  output: string,
): SymphonyIssueRunResult {
  return {
    issue: args.issue,
    workspacePath: args.workspacePath,
    status,
    turns,
    attempts: args.attempts,
    output,
  };
}

function resolveTracker(
  trackers: readonly SymphonyTracker[],
  issue: SymphonyIssue,
): SymphonyTracker {
  const tracker = trackers.find((candidate) => candidate.id === issue.tracker);
  if (!tracker) {
    throw new Error(`No tracker registered for issue ${issue.key} (${issue.tracker})`);
  }
  return tracker;
}

function allocateWorkspace(root: string, issue: SymphonyIssue): string {
  return join(root, `${slug(issue.tracker)}-${slug(issue.key)}`);
}

function slug(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized.length > 0 ? normalized.slice(0, 80) : "issue";
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<readonly R[]> {
  const results: R[] = new Array(items.length) as R[];
  let next = 0;
  async function runWorker(): Promise<void> {
    for (;;) {
      const index = next++;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker()));
  return results;
}
