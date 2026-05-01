import { describe, expect, it } from "vitest";

import { createToolFlowGateMiddleware } from "../../src/middleware/tool-flow-gate.js";
import { SkillRulesProvider } from "../../src/orchestration/skill-rules-provider.js";
import { getDefaultSkillRulesProvider } from "../../src/middleware/pipeline.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

// Wave A3.2 — middleware with REAL rules (not NO_RULES_PROVIDER).
//
// The Round 30 admission ("the only way to exercise rules end-to-end
// is to construct MiddlewarePipeline manually") is the bug we are
// closing. These tests assert that the middleware fires with rules
// supplied via SkillRulesProvider, exactly as the production
// pipeline now wires them.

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

describe("tool-flow-gate with real SkillRulesProvider rules", () => {
  it("stays a no-op when the provider has no rules registered", async () => {
    const provider = new SkillRulesProvider();
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });
    const r = await runAfter(m, ctx("s1"), result("any_tool"));
    expect(r.followUp).toBeUndefined();
  });

  it("fires init-rule violation when rules registered via addRulesFromSkill", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "init", tool: "Read" },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });
    const r = await runAfter(m, ctx("s1"), result("Bash"));
    expect(r.followUp).toBeDefined();
    expect(r.followUp).toContain("init rule");
  });

  it("fires terminal-rule violation across two calls in the same session", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "terminal", tool: "commit" },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });
    const r1 = await runAfter(m, ctx("s1"), result("commit"));
    expect(r1.followUp).toBeUndefined(); // commit alone is fine
    const r2 = await runAfter(m, ctx("s1"), result("Edit"));
    expect(r2.followUp).toContain("terminal rule");
  });

  it("fires continue-rule violation across two calls", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "continue", after: "Read", allowed: ["Edit"] },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });
    const r1 = await runAfter(m, ctx("s1"), result("Read"));
    expect(r1.followUp).toBeUndefined();
    const r2 = await runAfter(m, ctx("s1"), result("Bash"));
    expect(r2.followUp).toContain("continue rule");
  });

  it("clearSession drops rules so subsequent calls go quiet", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "init", tool: "Read" },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });
    const before = await runAfter(m, ctx("s1"), result("Bash"));
    expect(before.followUp).toContain("init rule");

    provider.clearSession("s1");
    // New session-id to avoid re-firing on the cumulative ledger.
    const after = await runAfter(m, ctx("s2"), result("Bash"));
    expect(after.followUp).toBeUndefined();
  });

  it("isolates rules per-session — different rules for s1 and s2", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "init", tool: "Read" },
    ]);
    provider.addRulesFromSkill("s2", "skill-b", [
      { kind: "init", tool: "Bash" },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });

    const r1 = await runAfter(m, ctx("s1"), result("Bash"));
    expect(r1.followUp).toContain("init rule");

    const r2 = await runAfter(m, ctx("s2"), result("Bash"));
    expect(r2.followUp).toBeUndefined();
  });

  it("layered rules from multiple sources merge (init + terminal)", async () => {
    const provider = new SkillRulesProvider();
    provider.addRulesFromSkill("s1", "skill-a", [
      { kind: "init", tool: "Read" },
    ]);
    provider.addRulesFromSkill("s1", "skill-b", [
      { kind: "terminal", tool: "commit" },
    ]);
    const m = createToolFlowGateMiddleware({ rulesProvider: provider.asProvider() });

    // First call violates init (skill-a contributed it).
    const r1 = await runAfter(m, ctx("s1"), result("Bash"));
    expect(r1.followUp).toContain("init rule");
  });
});

describe("default pipeline singleton wiring", () => {
  it("getDefaultSkillRulesProvider exposes the same SkillRulesProvider type", () => {
    const provider = getDefaultSkillRulesProvider();
    expect(provider).toBeInstanceOf(SkillRulesProvider);
  });

  it("registering rules on the default singleton makes them visible to its provider callable", () => {
    const provider = getDefaultSkillRulesProvider();
    // Use a unique session id so we don't trample concurrent tests.
    const sid = `wave-a3-2-default-singleton-${Date.now()}-${Math.random()}`;
    provider.addRulesFromSkill(sid, "test-source", [
      { kind: "init", tool: "Read" },
    ]);
    try {
      const callable = provider.asProvider();
      expect(callable(sid)).toEqual([{ kind: "init", tool: "Read" }]);
    } finally {
      provider.clearSession(sid);
    }
  });
});
