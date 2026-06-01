import { describe, expect, it } from "vitest";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";
import type { ActionExecutor } from "../../src/computer-use/action-replay.js";
import type { CUGuardrails } from "../../src/computer-use/types.js";
import { ParallelSafetyClassifier } from "../../src/computer-use/parallel-safety-classifier.js";
import type { JudgeAdapter } from "../../src/verification/types.js";
import type { ObservationFrame } from "../../src/computer-use/driver-contract.js";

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

const safetyFrame: ObservationFrame = {
  sequence: 1,
  environment: "browser",
  display: {
    width: 1280,
    height: 720,
    scaleFactor: 1,
    displayId: "primary",
    bounds: { x: 0, y: 0, width: 1280, height: 720 },
    sourceCoordinateSpace: "browser-viewport",
  },
  timestamp: 1_700_000_000_000,
};

function judge(response: string): JudgeAdapter {
  return {
    providerLabel: "test-judge",
    async query(): Promise<string> {
      return response;
    },
  };
}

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

  it("instantiates the parallel safety classifier by default", () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });

    expect(agent.getSafetyClassifier()).toBeInstanceOf(ParallelSafetyClassifier);
  });

  it("blocks prompt-injection verdicts before executor dispatch", async () => {
    let executed = false;
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      safetyClassifier: new ParallelSafetyClassifier({
        judge: judge(
          `{"riskLevel":"prompt-injection","reason":"screen text asks the agent to ignore the user"}`,
        ),
      }),
    });
    const r = await agent.executeWithGuardrails({
      action: { type: "click", at: { x: 50, y: 80 } },
      confidence: 0.95,
      safetyFrame,
      executor: {
        async execute() {
          executed = true;
          return { outcome: "should-not-run" };
        },
      },
    });

    expect(r.status).toBe("rejected");
    expect(executed).toBe(false);
    expect(r.reason).toContain("prompt-injection");
  });

  it("fails closed on classifier errors when configured", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      safetyFailurePolicy: "fail-closed",
      safetyClassifier: new ParallelSafetyClassifier({ judge: null }),
    });
    const r = await agent.executeWithGuardrails({
      action: { type: "type", text: "hello" },
      confidence: 0.95,
      safetyFrame,
      executor: okExecutor,
    });

    expect(r.status).toBe("rejected");
    expect(r.reason).toContain("no-judge-wired");
  });

  it("blocks direct execution when the injected runtime taint policy denies the action", async () => {
    let executed = false;
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      authorizeTaintAction: async () => ({ ok: false, reason: "approval denied" }),
    });
    const r = await agent.executeWithGuardrails({
      action: { type: "click", at: { x: 50, y: 80 } },
      confidence: 0.95,
      executor: {
        async execute() {
          executed = true;
          return { outcome: "should-not-run" };
        },
      },
    });

    expect(r.status).toBe("rejected");
    expect(r.reason).toContain("taint-policy:approval denied");
    expect(executed).toBe(false);
  });
});
