import { describe, expect, it } from "vitest";
import {
  buildManifest,
  renderManifestJson,
  renderManifestMarkdown,
} from "../../src/autopilot/run-manifest.js";
import type {
  Trajectory,
  TrajectoryFrame,
  FrameKind,
} from "../../src/autopilot/trajectory-recorder.js";

let seq = 0;
function frame(kind: FrameKind, content: string, metadata?: Record<string, unknown>): TrajectoryFrame {
  return { seq: seq++, timestamp: 1_000 + seq, kind, content, ...(metadata ? { metadata } : {}) };
}

function trajectory(
  frames: TrajectoryFrame[],
  opts: { ended?: boolean } = { ended: true },
): Trajectory {
  return {
    id: "t-1",
    startedAt: 1_000,
    ...(opts.ended ? { endedAt: 60_000 } : {}),
    frames,
  };
}

describe("run-manifest / buildManifest", () => {
  it("derives a task title from the first prompt when none supplied", () => {
    seq = 0;
    const t = trajectory([frame("prompt", "Refactor the auth module")]);
    const m = buildManifest(t);
    expect(m.taskTitle).toBe("Refactor the auth module");
  });

  it("uses options.taskTitle when supplied", () => {
    seq = 0;
    const t = trajectory([frame("prompt", "ignored")]);
    const m = buildManifest(t, { taskTitle: "Override" });
    expect(m.taskTitle).toBe("Override");
  });

  it("aggregates tool usage by name", () => {
    seq = 0;
    const t = trajectory([
      frame("tool_call", "read /a.ts", { tool: "Read" }),
      frame("tool_call", "read /b.ts", { tool: "Read" }),
      frame("tool_call", "write /c.ts", { tool: "Write", path: "/c.ts" }),
    ]);
    const m = buildManifest(t);
    expect(m.toolUsage[0]?.tool).toBe("Read");
    expect(m.toolUsage[0]?.count).toBe(2);
    expect(m.toolUsage[1]?.tool).toBe("Write");
  });

  it("collapses repeated edits to the same file", () => {
    seq = 0;
    const t = trajectory([
      frame("tool_call", "edit /a.ts", { tool: "Edit", path: "/a.ts" }),
      frame("tool_call", "edit /a.ts again", { tool: "Edit", path: "/a.ts" }),
      frame("tool_call", "write /b.ts", { tool: "Write", path: "/b.ts" }),
    ]);
    const m = buildManifest(t);
    expect(m.fileChanges.length).toBe(2);
    expect(m.fileChanges[0]?.path).toBe("/a.ts");
    expect(m.fileChanges[0]?.count).toBe(2);
  });

  it("captures bash commands with success/failure tagging", () => {
    seq = 0;
    const t = trajectory([
      frame("tool_call", "bash", { tool: "Bash", cmd: "npm test" }),
      frame("tool_result", "All 30 tests passed"),
      frame("tool_call", "bash", { tool: "Bash", cmd: "npm run lint" }),
      frame("tool_result", "exit code 1: error in src/x.ts"),
    ]);
    const m = buildManifest(t);
    expect(m.bashCommands.length).toBe(2);
    expect(m.bashCommands[0]?.cmd).toBe("npm test");
    expect(m.bashCommands[0]?.success).toBe(true);
    expect(m.bashCommands[1]?.success).toBe(false);
    expect(m.bashCommands[1]?.output).toContain("error");
  });

  it("collects errors from both error frames and tool_result error markers", () => {
    seq = 0;
    const t = trajectory([
      frame("error", "Network timeout"),
      frame("tool_call", "bash", { tool: "Bash", cmd: "build" }),
      frame("tool_result", "FAILED to compile"),
    ]);
    const m = buildManifest(t);
    expect(m.errors.length).toBe(2);
    expect(m.errors.map((e) => e.source).sort()).toEqual([
      "tool_result",
      "trajectory",
    ]);
  });

  it("infers status: completed when no errors in tail (early errors recovered)", () => {
    seq = 0;
    const t = trajectory([
      frame("prompt", "do it"),
      frame("error", "early failure recovered"),
      // ≥ 5 clean frames after the early error so the tail window is error-free.
      frame("tool_call", "retry", { tool: "Read" }),
      frame("tool_result", "fine"),
      frame("response", "all good in the end"),
      frame("tool_result", "fine"),
      frame("response", "final"),
    ]);
    const m = buildManifest(t);
    expect(m.status).toBe("completed");
  });

  it("infers status: failed when errors near tail", () => {
    seq = 0;
    const t = trajectory([
      frame("prompt", "do it"),
      frame("error", "tail error"),
    ]);
    const m = buildManifest(t);
    expect(m.status).toBe("failed");
  });

  it("infers status: in-progress when trajectory has no endedAt", () => {
    seq = 0;
    const t = trajectory([frame("prompt", "running…")], { ended: false });
    const m = buildManifest(t);
    expect(m.status).toBe("in-progress");
  });

  it("limits prompts to options.promptCount", () => {
    seq = 0;
    const t = trajectory([
      frame("prompt", "p1"),
      frame("prompt", "p2"),
      frame("prompt", "p3"),
      frame("prompt", "p4"),
    ]);
    const m = buildManifest(t, { promptCount: 2 });
    expect(m.prompts).toEqual(["p1", "p2"]);
  });

  it("captures cost when provided", () => {
    seq = 0;
    const m = buildManifest(trajectory([]), { costUsd: 1.234 });
    expect(m.costUsd).toBeCloseTo(1.234);
  });

  it("infers file path from content when metadata is missing", () => {
    seq = 0;
    const t = trajectory([
      frame("tool_call", "Write /tmp/foo.ts content goes here", { tool: "Write" }),
    ]);
    const m = buildManifest(t);
    expect(m.fileChanges.length).toBe(1);
    expect(m.fileChanges[0]?.path).toBe("/tmp/foo.ts");
  });
});

describe("run-manifest / renderManifestMarkdown", () => {
  it("renders a complete manifest with section headings", () => {
    seq = 0;
    const t = trajectory([
      frame("prompt", "Run the build"),
      frame("tool_call", "bash", { tool: "Bash", cmd: "npm run build" }),
      frame("tool_result", "Build succeeded"),
      frame("response", "All done."),
    ]);
    const md = renderManifestMarkdown(buildManifest(t));
    expect(md).toMatch(/^# Run t-1 — ✓ completed/m);
    expect(md).toContain("## Prompts");
    expect(md).toContain("## Tool usage");
    expect(md).toContain("## File changes");
    expect(md).toContain("## Bash commands");
    expect(md).toContain("✓ `npm run build`");
    expect(md).toContain("All done.");
  });

  it("renders (none) for empty sections instead of inventing content", () => {
    seq = 0;
    const md = renderManifestMarkdown(buildManifest(trajectory([])));
    expect(md).toContain("## Tool usage");
    expect(md).toContain("(none)");
  });

  it("includes failed status badge", () => {
    seq = 0;
    const t = trajectory([
      frame("prompt", "broken task"),
      frame("error", "fatal"),
    ]);
    const md = renderManifestMarkdown(buildManifest(t));
    expect(md).toMatch(/✗ failed/);
  });

  it("does not include cost line when not supplied", () => {
    seq = 0;
    const md = renderManifestMarkdown(buildManifest(trajectory([])));
    expect(md).not.toContain("Cost:");
  });

  it("includes cost line when supplied", () => {
    seq = 0;
    const md = renderManifestMarkdown(
      buildManifest(trajectory([]), { costUsd: 0.42 }),
    );
    expect(md).toMatch(/\*\*Cost:\*\* \$0\.4200/);
  });
});

describe("run-manifest / renderManifestJson", () => {
  it("returns parseable JSON", () => {
    seq = 0;
    const m = buildManifest(trajectory([frame("prompt", "x")]), {
      taskTitle: "ok",
    });
    const json = renderManifestJson(m);
    expect(() => JSON.parse(json)).not.toThrow();
    const parsed = JSON.parse(json) as { taskTitle: string };
    expect(parsed.taskTitle).toBe("ok");
  });
});
