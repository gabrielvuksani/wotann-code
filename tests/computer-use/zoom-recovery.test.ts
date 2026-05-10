/**
 * V9 T14.1 — ROI zoom recovery tests
 *
 * Exercises the wire-up that retires the museum status of
 * `PerceptionEngine.perceiveWithZoom` / `buildZoomAction` by giving
 * them a real runtime caller in `ComputerUseAgent.recoverWithZoom` +
 * `dispatchWithRecovery`.
 *
 * The tests stub out the real OS-level perception (screenshots,
 * accessibility tree) by injecting a fake PerceptionEngine that records
 * what regions it was asked to perceive, so we can assert the recovery
 * pipeline without touching the screen.
 */

import { describe, expect, it, vi } from "vitest";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";
import { PerceptionEngine } from "../../src/computer-use/perception-engine.js";
import type { ActionExecutor } from "../../src/computer-use/action-replay.js";
import type {
  CUGuardrails,
  Perception,
} from "../../src/computer-use/types.js";

const NO_GUARDRAILS: CUGuardrails = {
  blockedDomains: [],
  maxActionsPerMinute: 999,
  requirePermissionFor: [],
  redactPasswords: false,
};

function makePerception(overrides: Partial<Perception> = {}): Perception {
  return {
    screenshot: null,
    a11yTree: null,
    elements: [],
    activeWindow: {
      name: "Test",
      app: "Test",
      pid: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    timestamp: Date.now(),
    ...overrides,
  };
}

/**
 * Build an agent with a stubbed PerceptionEngine. The stub spies on
 * `perceiveWithZoom` so tests can assert the region it was asked to
 * crop without running real OCR / screencapture.
 */
function makeAgent(opts: { okExecutor?: boolean } = {}) {
  const perception = new PerceptionEngine("darwin");
  const perceiveWithZoomSpy = vi
    .spyOn(perception, "perceiveWithZoom")
    .mockImplementation(async (region?: unknown) => {
      const r = region as
        | { x: number; y: number; width: number; height: number }
        | undefined;
      if (r === undefined) {
        return { perception: makePerception(), zoom: null };
      }
      return {
        perception: makePerception(),
        region: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
    });

  const executor: ActionExecutor = {
    async execute() {
      return {
        outcome: opts.okExecutor === false ? "error: target not found" : "ok",
      };
    },
  };

  const agent = new ComputerUseAgent({
    perception,
    guardrails: NO_GUARDRAILS,
  });

  return { agent, perception, perceiveWithZoomSpy, executor };
}

describe("ComputerUseAgent.recoverWithZoom", () => {
  it("returns null when the failed action has no coordinate", async () => {
    const { agent, perceiveWithZoomSpy } = makeAgent();
    const result = await agent.recoverWithZoom(
      { type: "type", text: "hello" },
      "error: input field not focused",
    );
    expect(result).toBeNull();
    // perceiveWithZoom must NOT be invoked when there's nothing to zoom
    // around — recovery is honest about its scope.
    expect(perceiveWithZoomSpy).not.toHaveBeenCalled();
  });

  it("returns null for keyboard-only actions like `key`", async () => {
    const { agent } = makeAgent();
    const result = await agent.recoverWithZoom(
      { type: "key", keys: ["cmd", "c"] },
      "error: nothing copied",
    );
    expect(result).toBeNull();
  });

  it("centres a 200x200 region on the failed click coordinate", async () => {
    const { agent, perceiveWithZoomSpy } = makeAgent();
    const result = await agent.recoverWithZoom(
      { type: "click", at: { x: 500, y: 400 } },
      "error: missed target",
    );

    expect(result).not.toBeNull();
    if (result === null) return;

    // Region should be centred on (500, 400) with size 200.
    expect(result.zoomedAction.type).toBe("zoom");
    expect(result.zoomedAction.region.x).toBe(400); // 500 - 100
    expect(result.zoomedAction.region.y).toBe(300); // 400 - 100
    expect(result.zoomedAction.region.width).toBe(200);
    expect(result.zoomedAction.region.height).toBe(200);

    // perception.perceiveWithZoom must have been called with the same
    // region — this is the load-bearing assertion that retires the
    // museum status of perceiveWithZoom.
    expect(perceiveWithZoomSpy).toHaveBeenCalledOnce();
    expect(perceiveWithZoomSpy).toHaveBeenCalledWith({
      x: 400,
      y: 300,
      width: 200,
      height: 200,
    });
    expect(result.zoomedPerception.region).toEqual({
      x: 400,
      y: 300,
      width: 200,
      height: 200,
    });
    expect(result.failedOutcome).toBe("error: missed target");
  });

  it("clamps the region to non-negative coordinates near the screen edge", async () => {
    const { agent, perceiveWithZoomSpy } = makeAgent();
    // Click at (10, 20) — naive centring would put the region at
    // (-90, -80). The recovery flow clamps to (0, 0).
    const result = await agent.recoverWithZoom(
      { type: "click", at: { x: 10, y: 20 } },
      "error",
    );
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.zoomedAction.region.x).toBe(0);
    expect(result.zoomedAction.region.y).toBe(0);
    expect(perceiveWithZoomSpy).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 200,
      height: 200,
    });
  });

  it("uses the first point of a drag path as the zoom centre", async () => {
    const { agent, perceiveWithZoomSpy } = makeAgent();
    const result = await agent.recoverWithZoom(
      {
        type: "drag",
        path: [
          { x: 800, y: 600 },
          { x: 850, y: 650 },
        ],
      },
      "error: drag missed start handle",
    );
    expect(result).not.toBeNull();
    if (result === null) return;
    // Centred on the FIRST point (800, 600), not the midpoint or end.
    expect(result.zoomedAction.region.x).toBe(700);
    expect(result.zoomedAction.region.y).toBe(500);
    expect(perceiveWithZoomSpy).toHaveBeenCalledOnce();
  });
});

describe("ComputerUseAgent.dispatchWithRecovery", () => {
  it("returns no recovery when the action executes cleanly", async () => {
    const { agent, executor, perceiveWithZoomSpy } = makeAgent();
    const r = await agent.dispatchWithRecovery({
      action: { type: "click", at: { x: 100, y: 100 } },
      confidence: 0.99,
      executor,
    });
    expect(r.initial.status).toBe("executed");
    expect(r.recovery).toBeUndefined();
    expect(perceiveWithZoomSpy).not.toHaveBeenCalled();
  });

  it("triggers zoom recovery when the gate aborts a low-confidence click", async () => {
    const { agent, executor, perceiveWithZoomSpy } = makeAgent();
    const r = await agent.dispatchWithRecovery({
      action: { type: "click", at: { x: 700, y: 500 } },
      confidence: 0.05, // below the abort floor for navigation
      executor,
    });
    expect(r.initial.status).toBe("skipped");
    expect(r.recovery).toBeDefined();
    if (!r.recovery) return;
    expect(r.recovery.zoomedAction.region.x).toBe(600);
    expect(r.recovery.zoomedAction.region.y).toBe(400);
    expect(perceiveWithZoomSpy).toHaveBeenCalledOnce();
  });

  it("triggers zoom recovery when the executor returns an error-shaped outcome", async () => {
    const { agent, executor, perceiveWithZoomSpy } = makeAgent({
      okExecutor: false,
    });
    const r = await agent.dispatchWithRecovery({
      action: { type: "click", at: { x: 250, y: 175 } },
      confidence: 0.99,
      executor,
    });
    expect(r.initial.status).toBe("executed");
    if (r.initial.status === "executed") {
      expect(r.initial.outcome).toMatch(/error/i);
    }
    expect(r.recovery).toBeDefined();
    if (!r.recovery) return;
    // Centred on (250, 175) with size 200 → (150, 75).
    expect(r.recovery.zoomedAction.region).toEqual({
      x: 150,
      y: 75,
      width: 200,
      height: 200,
    });
    expect(perceiveWithZoomSpy).toHaveBeenCalledWith({
      x: 150,
      y: 75,
      width: 200,
      height: 200,
    });
  });

  it("does not attempt recovery for malformed (rejected) actions", async () => {
    const { agent, executor, perceiveWithZoomSpy } = makeAgent();
    const r = await agent.dispatchWithRecovery({
      action: { type: "totally-not-real" },
      confidence: 1.0,
      executor,
    });
    expect(r.initial.status).toBe("rejected");
    expect(r.recovery).toBeUndefined();
    // Rejected actions carry no `action` field so recovery is impossible.
    expect(perceiveWithZoomSpy).not.toHaveBeenCalled();
  });

  it("does not attempt recovery when the failed action has no coordinate", async () => {
    const { agent, perceiveWithZoomSpy } = makeAgent();
    // Type action that gets aborted at the gate — nothing to zoom around.
    const r = await agent.dispatchWithRecovery({
      action: { type: "type", text: "hi" },
      confidence: 0.05,
      executor: {
        async execute() {
          return { outcome: "ok" };
        },
      },
    });
    expect(r.initial.status).toBe("skipped");
    expect(r.recovery).toBeUndefined();
    expect(perceiveWithZoomSpy).not.toHaveBeenCalled();
  });
});
