import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  renderReviewSummary,
  runReviewPipeline,
  type ReviewPipelineRequest,
} from "../../src/orchestration/review-pipeline.ts";
import {
  READ_ONLY_POLICY,
  TESTS_ONLY_POLICY,
} from "../../src/agents/file-scope-policy.js";
import type { Contestant } from "../../src/orchestration/multi-model-arena.js";

const ROOT = "/work";

const PATCH = `*** Begin Patch
*** Add File: src/new.ts
+const x = 1;
+const y = 2;
*** End Patch`;

function fakeReviewer(id: string, response: string): Contestant {
  return { id, fn: async () => response };
}

const APPROVERS: readonly Contestant[] = [
  fakeReviewer("claude", "APPROVE — patch adds simple constants. Tests should cover both."),
  fakeReviewer("gpt", "APPROVE — clean addition. Recommend adding a test for src/new.ts."),
  fakeReviewer("gemini", "APPROVE — straightforward and safe."),
];

describe("runReviewPipeline — happy paths", () => {
  it("runs through every stage and returns ok with arena winner", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
    });
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.stage).toBe("complete");
      expect(r.touchedPaths).toEqual(["src/new.ts"]);
      expect(r.preview.status).toBe("ok");
      expect(r.arena.winnerId).toBeTruthy();
    }
  });

  it("escalates when ALL reviewers fail", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: [
        { id: "a", fn: async () => { throw new Error("upstream 503"); } },
        { id: "b", fn: async () => { throw new Error("rate-limit"); } },
      ],
    });
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.escalation.action).toBe("escalate");
    }
  });

  it("appends a results-log row when path supplied", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "wotann-review-pipe-"));
    const auditPath = join(dir, "review.tsv");
    try {
      const r = await runReviewPipeline({
        patchSource: PATCH,
        workspaceRoot: ROOT,
        reviewers: APPROVERS,
        resultsLogPath: auditPath,
      });
      expect(r.status).toBe("ok");
      const content = await fs.readFile(auditPath, "utf8");
      expect(content.split("\n").filter((l) => l.length > 0)).toHaveLength(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("runReviewPipeline — rejection at each stage", () => {
  it("rejects at parse stage on malformed patch", async () => {
    const r = await runReviewPipeline({
      patchSource: "not a patch",
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
    });
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.stage).toBe("parse");
  });

  it("rejects at policy stage when file scope denies", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
      scopePolicy: TESTS_ONLY_POLICY,
    });
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") {
      expect(r.stage).toBe("policy");
      expect(r.touchedPaths).toEqual(["src/new.ts"]);
    }
  });

  it("rejects at policy stage with READ_ONLY_POLICY", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
      scopePolicy: READ_ONLY_POLICY,
    });
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.stage).toBe("policy");
  });
});

describe("renderReviewSummary", () => {
  it("renders a complete-ok summary as Markdown", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
    });
    const md = renderReviewSummary(r);
    expect(md).toContain("# Review Pipeline");
    expect(md).toContain("Touched paths:");
    expect(md).toContain("1");
    expect(md).toContain("Reviewers:");
    expect(md).toContain("Winner:");
  });

  it("renders a rejection summary clearly", async () => {
    const r = await runReviewPipeline({
      patchSource: "garbage",
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
    });
    const md = renderReviewSummary(r);
    expect(md).toContain("REJECTED");
    expect(md).toContain("parse");
  });
});

describe("voting scheme propagation", () => {
  it("uses caller-supplied voting scheme", async () => {
    const req: ReviewPipelineRequest = {
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
      voting: "longest",
    };
    const r = await runReviewPipeline(req);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.arena.votingScheme).toBe("longest");
  });

  it("defaults to most-agreeing when not specified", async () => {
    const r = await runReviewPipeline({
      patchSource: PATCH,
      workspaceRoot: ROOT,
      reviewers: APPROVERS,
    });
    if (r.status === "ok") expect(r.arena.votingScheme).toBe("most-agreeing");
  });
});
