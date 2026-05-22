import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createAutonomousSymphonyRunner,
  runSymphonyWorkflow,
  type SymphonyIssue,
  type SymphonyProgressUpdate,
  type SymphonyTracker,
} from "../../../src/orchestration/symphony/workflow-orchestrator.js";

const issue = (overrides: Partial<SymphonyIssue>): SymphonyIssue => ({
  id: overrides.id ?? "1",
  key: overrides.key ?? "WOT-1",
  tracker: overrides.tracker ?? "github",
  title: overrides.title ?? "Build feature",
  state: overrides.state ?? "ready",
  labels: overrides.labels ?? [],
  priority: overrides.priority ?? 0,
  updatedAt: overrides.updatedAt ?? 1,
  ...overrides,
});

class MemoryTracker implements SymphonyTracker {
  readonly claims: string[] = [];
  readonly updates: SymphonyProgressUpdate[] = [];

  constructor(
    readonly id: string,
    private readonly issues: readonly SymphonyIssue[],
  ) {}

  async listIssues(): Promise<readonly SymphonyIssue[]> {
    return this.issues;
  }

  async claimIssue(issueToClaim: SymphonyIssue): Promise<void> {
    this.claims.push(issueToClaim.key);
  }

  async recordProgress(_issueToUpdate: SymphonyIssue, update: SymphonyProgressUpdate): Promise<void> {
    this.updates.push(update);
  }
}

describe("Symphony workflow orchestrator", () => {
  it("loads multiple trackers, priority-sorts ready issues, and respects concurrency", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "wotann-symphony-"));
    const github = new MemoryTracker("github", [
      issue({ key: "GH-LOW", priority: 1, updatedAt: 1 }),
      issue({ key: "GH-DONE", state: "done", priority: 99 }),
    ]);
    const linear = new MemoryTracker("linear", [
      issue({ id: "lin-1", key: "LIN-HIGH", tracker: "linear", priority: 4, updatedAt: 1 }),
      issue({ id: "lin-2", key: "LIN-BLOCKED", tracker: "linear", state: "blocked", priority: 5 }),
    ]);
    let active = 0;
    let maxActive = 0;

    try {
      const result = await runSymphonyWorkflow({
        trackers: [github, linear],
        workspaceRoot,
        maxConcurrentAgents: 2,
        perStateCaps: { ready: 2, blocked: 0 },
        runAgent: async ({ issue: currentIssue }) => {
          active++;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          active--;
          return { status: "done", output: currentIssue.key, progressChanged: true };
        },
      });

      expect(result.started).toBe(2);
      expect(result.completed).toBe(2);
      expect(result.results.map((entry) => entry.issue.key)).toEqual(["LIN-HIGH", "GH-LOW"]);
      expect(maxActive).toBeLessThanOrEqual(2);
      expect(linear.claims).toEqual(["LIN-HIGH"]);
      expect(github.claims).toEqual(["GH-LOW"]);
      expect(result.results[0]?.workspacePath).toContain("linear-lin-high");
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("retries failed issue turns with exponential backoff", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "wotann-symphony-"));
    const tracker = new MemoryTracker("github", [issue({ key: "GH-RETRY" })]);
    const sleeps: number[] = [];
    let calls = 0;

    try {
      const result = await runSymphonyWorkflow({
        trackers: [tracker],
        workspaceRoot,
        retryBaseMs: 25,
        maxRetries: 2,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        runAgent: async () => {
          calls++;
          if (calls === 1) throw new Error("transient runner failure");
          return { status: "done", output: "fixed", progressChanged: true };
        },
      });

      expect(sleeps).toEqual([25]);
      expect(result.completed).toBe(1);
      expect(result.results[0]?.attempts).toBe(2);
      expect(tracker.claims).toEqual(["GH-RETRY", "GH-RETRY"]);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("marks stalled issues when continuation turns stop changing output", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "wotann-symphony-"));
    const tracker = new MemoryTracker("github", [issue({ key: "GH-STALL" })]);
    let clock = 0;

    try {
      const result = await runSymphonyWorkflow({
        trackers: [tracker],
        workspaceRoot,
        maxTurns: 3,
        stallAfterMs: 5,
        now: () => clock,
        runAgent: async () => {
          clock += 10;
          return { status: "continue", output: "same", progressChanged: false };
        },
      });

      expect(result.stalled).toBe(1);
      expect(result.results[0]?.turns).toBe(1);
      expect(tracker.updates.map((update) => update.status)).toContain("stalled");
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("wraps an autonomous executor as continuation-aware agent turns", async () => {
    const runner = createAutonomousSymphonyRunner({
      execute: async (task) => ({ output: task.includes("Previous turn output") ? "done" : "more", done: true }),
    });

    const out = await runner({
      issue: issue({ key: "GH-1", body: "Use the existing autopilot." }),
      workspacePath: "/tmp/work",
      turn: 2,
      previousOutput: "draft",
    });

    expect(out).toEqual({ status: "done", output: "done", progressChanged: true });
  });
});
