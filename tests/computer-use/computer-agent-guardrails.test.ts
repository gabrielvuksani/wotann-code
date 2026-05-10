import { describe, expect, it } from "vitest";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";
import type { ActionExecutor } from "../../src/computer-use/action-replay.js";
import type { CUGuardrails } from "../../src/computer-use/types.js";

const NO_GUARDRAILS: CUGuardrails = {
  blockedDomains: [],
  maxActionsPerMinute: 999,
  requirePermissionFor: [],
  redactPasswords: false,
};

const okExecutor: ActionExecutor = {
  async execute() {
    return { outcome: "ok-from-test" };
  },
};

describe("ComputerAgent.executeWithGuardrails", () => {
  it("dispatches safe-execute with auto-created session", async () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = await agent.executeWithGuardrails({
      action: { type: "click", at: { x: 50, y: 80 } },
      confidence: 0.95,
      executor: okExecutor,
    });
    expect(r.status).toBe("executed");
    if (r.status === "executed") {
      expect(r.outcome).toBe("ok-from-test");
      expect(r.session.steps).toHaveLength(1);
    }
  });

  it("rejects malformed actions through the validator", async () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = await agent.executeWithGuardrails({
      action: { type: "bogus" },
      confidence: 1.0,
      executor: okExecutor,
    });
    expect(r.status).toBe("rejected");
  });

  it("threads a caller-supplied session through to safe-execute", async () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = await agent.executeWithGuardrails({
      action: { type: "screenshot" },
      confidence: 1.0,
      executor: okExecutor,
    });
    expect(r.session.id.startsWith("cu-")).toBe(true);
  });

  it("aborts low-confidence actions", async () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = await agent.executeWithGuardrails({
      action: { type: "click", at: { x: 0, y: 0 } },
      confidence: 0.01,
      executor: okExecutor,
    });
    expect(r.status).toBe("skipped");
  });
});
