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
