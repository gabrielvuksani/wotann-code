import { describe, expect, it } from "vitest";

import { createToolFlowGateMiddleware } from "../../src/middleware/tool-flow-gate.js";
import type { ToolRule } from "../../src/orchestration/tool-rules.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

// Round 29 — tool-flow gate: validates Round 25's tool-rules into
// the runtime pipeline. Advisory only — surfaces violation as
// followUp diagnostic, never blocks.

function ctx(sessionId: string): MiddlewareContext {
  return { sessionId } as MiddlewareContext;
}
function ctxWith(
  sessionId: string,
  fields: Partial<MiddlewareContext> & Readonly<Record<string, unknown>>,
): MiddlewareContext {
  return { sessionId, ...fields } as MiddlewareContext;
}
function result(toolName: string | undefined, followUp?: string): AgentResult {
  return { toolName, followUp } as AgentResult;
}
async function runAfter(
  m: ReturnType<typeof createToolFlowGateMiddleware>,
  c: MiddlewareContext,
  r: AgentResult,
): Promise<AgentResult> {
  return await Promise.resolve(m.after!(c, r));
}

describe("tool-flow-gate middleware", () => {
  it("is a no-op when rules provider returns []", async () => {
    const m = createToolFlowGateMiddleware({ rulesProvider: () => [] });
    const r = await runAfter(m, ctx("s1"), result("any_tool"));
    expect(r.followUp).toBeUndefined();
  });

  it("surfaces an init-rule violation in followUp", async () => {
    const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
    const m = createToolFlowGateMiddleware({ rulesProvider: () => rules });
    const r = await runAfter(m, ctx("s1"), result("read_file"));
    expect(r.followUp).toBeDefined();
    expect(r.followUp).toContain("tool-flow-gate");
    expect(r.followUp).toContain("init rule");
  });

  it("appends to existing followUp rather than replacing", async () => {
    const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
    const m = createToolFlowGateMiddleware({ rulesProvider: () => rules });
    const r = await runAfter(m, ctx("s1"), result("read_file", "prior advice"));
    expect(r.followUp).toContain("prior advice");
    expect(r.followUp).toContain("tool-flow-gate");
  });

  it("tracks per-session sequence (continue-rule fires across calls)", async () => {
    const rules: ToolRule[] = [
      { kind: "continue", after: "read_file", allowed: ["edit_file"] },
    ];
    const m = createToolFlowGateMiddleware({ rulesProvider: () => rules });
    const r1 = await runAfter(m, ctx("s1"), result("read_file"));
    expect(r1.followUp).toBeUndefined();
    const r2 = await runAfter(m, ctx("s1"), result("write_file"));
    expect(r2.followUp).toContain("continue rule");
  });

  it("isolates sequences across sessions", async () => {
    const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
    const m = createToolFlowGateMiddleware({ rulesProvider: () => rules });
    expect((await runAfter(m, ctx("a"), result("explore_dir"))).followUp).toBeUndefined();
    expect((await runAfter(m, ctx("b"), result("read_file"))).followUp).toContain("init rule");
  });

  it("ignores results without toolName", async () => {
    const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
    const m = createToolFlowGateMiddleware({ rulesProvider: () => rules });
    const r = await runAfter(m, ctx("s1"), result(undefined));
    expect(r.followUp).toBeUndefined();
  });
});

// Auto-mode ruleset wiring — auto-mode-ruleset.ts (loader +
// defaultRuleset + evaluateRuleset) is consulted BEFORE the
// existing tool-rules logic when `ctx.behavioralMode === "auto"`.
// Non-auto modes MUST be unaffected (regression guard).
describe("tool-flow-gate — auto-mode ruleset enforcement", () => {
  it("denies `bash -c \"echo hi\"` under auto mode + default ruleset", async () => {
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => null, // force defaultRuleset()
    });
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "auto",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "bash", argv: ["-c", "echo hi"] },
      }),
      result("Bash"),
    );
    expect(r.followUp).toBeDefined();
    expect(r.followUp).toContain("auto-mode semantic rule");
    expect(r.followUp).toContain("Arbitrary Code Eval");
    expect(r.success).toBe(false);
  });

  it("allows `git status` under auto mode + default ruleset", async () => {
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => null, // force defaultRuleset()
    });
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "auto",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "git", argv: ["status"] },
      }),
      result("Bash"),
    );
    // No auto-mode denial surfaced; success stays default (undefined
    // in test fixtures — the gate must not touch it when allowed).
    if (r.followUp) {
      expect(r.followUp).not.toContain("auto-mode rule");
    }
    expect(r.success).not.toBe(false);
  });

  it("does NOT consult the ruleset when behavioralMode !== \"auto\" (regression)", async () => {
    let loaderCalls = 0;
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => {
        loaderCalls += 1;
        return null;
      },
    });
    // bypass mode + a clearly denied bash -c — must still pass through.
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "bypass",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "bash", argv: ["-c", "rm -rf /tmp/x"] },
      }),
      result("Bash"),
    );
    expect(loaderCalls).toBe(0);
    if (r.followUp) {
      expect(r.followUp).not.toContain("auto-mode rule");
    }
    expect(r.success).not.toBe(false);
  });

  it("does NOT consult the ruleset when behavioralMode is undefined (regression)", async () => {
    let loaderCalls = 0;
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => {
        loaderCalls += 1;
        return null;
      },
    });
    const r = await runAfter(
      m,
      ctxWith("s1", {
        toolCommand: { argv0: "rm", argv: ["-rf", "/tmp/x"] },
      }),
      result("Bash"),
    );
    expect(loaderCalls).toBe(0);
    if (r.followUp) {
      expect(r.followUp).not.toContain("auto-mode rule");
    }
    expect(r.success).not.toBe(false);
  });

  it("auto-mode denial composes with existing tool-rules followUp", async () => {
    // Auto-mode deny short-circuits before the tool-rules check;
    // followUp should still be a single coherent diagnostic.
    const rules: ToolRule[] = [{ kind: "init", tool: "explore_dir" }];
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => rules,
      autoModeRulesetLoader: () => null,
    });
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "auto",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "curl", argv: ["https://example.com"] },
      }),
      result("Bash", "prior advice"),
    );
    expect(r.followUp).toContain("prior advice");
    expect(r.followUp).toContain("auto-mode semantic rule");
    expect(r.followUp).toContain("Sandbox Network Callback");
  });

  it("autoModeRulesetEnabled=false skips the ruleset even in auto mode", async () => {
    let loaderCalls = 0;
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetEnabled: false,
      autoModeRulesetLoader: () => {
        loaderCalls += 1;
        return null;
      },
    });
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "auto",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "bash", argv: ["-c", "echo hi"] },
      }),
      result("Bash"),
    );
    expect(loaderCalls).toBe(0);
    if (r.followUp) {
      expect(r.followUp).not.toContain("auto-mode rule");
    }
    expect(r.success).not.toBe(false);
  });

  it("caches the loaded ruleset across calls (loader fired once per workingDir)", async () => {
    let loaderCalls = 0;
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => {
        loaderCalls += 1;
        return null;
      },
    });
    const c = ctxWith("s1", {
      behavioralMode: "auto",
      workingDir: "/tmp/auto-mode-test",
      toolCommand: { argv0: "git", argv: ["status"] },
    });
    await runAfter(m, c, result("Bash"));
    await runAfter(m, c, result("Bash"));
    await runAfter(m, c, result("Bash"));
    expect(loaderCalls).toBe(1);
  });

  it("falls back to defaultRuleset() when the loader throws (honest stub)", async () => {
    const m = createToolFlowGateMiddleware({
      rulesProvider: () => [],
      autoModeRulesetLoader: () => {
        throw new Error("schema validation failed at /tmp/auto-mode.json");
      },
    });
    // `npm view` is semantically allowed, but not present in the old
    // exact-match defaultRuleset(); this proves a loader failure still
    // falls through to defaultRuleset() rather than crashing/skipping.
    const r = await runAfter(
      m,
      ctxWith("s1", {
        behavioralMode: "auto",
        workingDir: "/tmp/auto-mode-test",
        toolCommand: { argv0: "npm", argv: ["view", "wotann", "version"] },
      }),
      result("Bash"),
    );
    expect(r.followUp).toContain("auto-mode rule");
    expect(r.followUp).toContain("defaultAction=deny");
    expect(r.success).toBe(false);
  });
});
