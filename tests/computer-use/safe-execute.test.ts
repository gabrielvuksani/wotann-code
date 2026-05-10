import { describe, expect, it, vi } from "vitest";
import {
  safeExecute,
  type SafeExecuteRequest,
} from "../../src/computer-use/safe-execute.js";
import {
  startRecording,
  type ActionExecutor,
} from "../../src/computer-use/action-replay.js";
import type { ScaleContext } from "../../src/computer-use/coordinate-scaling.js";

const okExecutor: ActionExecutor = {
  async execute() {
    return { outcome: "ok" };
  },
};

function baseReq(overrides: Partial<SafeExecuteRequest> = {}): SafeExecuteRequest {
  return {
    action: { type: "click", at: { x: 100, y: 200 } },
    confidence: 0.95,
    session: startRecording("test-session"),
    executor: okExecutor,
    ...overrides,
  };
}

describe("safeExecute", () => {
  it("rejects malformed actions before any other step", async () => {
    const r = await safeExecute(
      baseReq({ action: { type: "totally-not-real" } }),
    );
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") {
      expect(r.reason).toMatch(/validation/);
      expect(r.session.steps).toHaveLength(0);
    }
  });

  it("aborts when confidence is below the abort floor", async () => {
    const r = await safeExecute(baseReq({ confidence: 0.05 }));
    expect(r.status).toBe("skipped");
    if (r.status === "skipped") {
      expect(r.session.steps).toHaveLength(1);
      expect(r.session.steps[0]?.outcome).toMatch(/aborted/);
    }
  });

  it("asks for user confirmation in the ambiguous band", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const r = await safeExecute(
      baseReq({ confidence: 0.6, confirm }),
    );
    expect(confirm).toHaveBeenCalledOnce();
    expect(r.status).toBe("executed");
  });

  it("declines execution when user rejects ask-user prompt", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    const r = await safeExecute(
      baseReq({ confidence: 0.6, confirm }),
    );
    expect(r.status).toBe("skipped");
    if (r.status === "skipped") {
      expect(r.reason).toMatch(/declined/);
    }
  });

  it("skips execution when ask-user verdict has no confirm function", async () => {
    const r = await safeExecute(baseReq({ confidence: 0.6 }));
    expect(r.status).toBe("skipped");
    if (r.status === "skipped") {
      expect(r.reason).toMatch(/no confirm/);
    }
  });

  it("always confirms destructive actions even at maximum confidence", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const r = await safeExecute(
      baseReq({
        confidence: 1.0,
        sensitivity: "destructive",
        confirm,
      }),
    );
    expect(confirm).toHaveBeenCalledOnce();
    expect(r.status).toBe("executed");
  });

  it("dispatches to executor and records the step on success", async () => {
    let received: unknown;
    const executor: ActionExecutor = {
      async execute(a) {
        received = a;
        return { outcome: "click-completed" };
      },
    };
    const r = await safeExecute(baseReq({ executor }));
    expect(r.status).toBe("executed");
    if (r.status === "executed") {
      expect(r.session.steps).toHaveLength(1);
      expect(r.session.steps[0]?.outcome).toBe("click-completed");
    }
    expect(received).toEqual({ type: "click", at: { x: 100, y: 200 } });
  });

  it("captures executor errors as recorded outcomes (no throw)", async () => {
    const executor: ActionExecutor = {
      async execute() {
        throw new Error("driver crashed");
      },
    };
    const r = await safeExecute(baseReq({ executor }));
    expect(r.status).toBe("executed");
    if (r.status === "executed") {
      expect(r.outcome).toMatch(/error: driver crashed/);
    }
  });

  it("remaps view-space coordinates to screen-space when scale provided", async () => {
    const scale: ScaleContext = {
      screenWidth: 2880,
      screenHeight: 1800,
      viewWidth: 1280,
      viewHeight: 800,
    };
    let receivedAt = { x: 0, y: 0 };
    const executor: ActionExecutor = {
      async execute(a) {
        if (a.type === "click") receivedAt = a.at;
        return { outcome: "ok" };
      },
    };
    const r = await safeExecute(
      baseReq({
        action: { type: "click", at: { x: 640, y: 400 } },
        scale,
        executor,
      }),
    );
    expect(r.status).toBe("executed");
    expect(receivedAt.x).toBe(1440);
    expect(receivedAt.y).toBe(900);
  });

  it("remaps zoom region coordinates", async () => {
    const scale: ScaleContext = {
      screenWidth: 2560,
      screenHeight: 1600,
      viewWidth: 1280,
      viewHeight: 800,
    };
    let received: unknown;
    const executor: ActionExecutor = {
      async execute(a) {
        received = a;
        return { outcome: "ok" };
      },
    };
    await safeExecute(
      baseReq({
        action: {
          type: "zoom",
          region: { x: 100, y: 50, w: 200, h: 100 },
        },
        scale,
        executor,
      }),
    );
    expect(received).toEqual({
      type: "zoom",
      region: { x: 200, y: 100, w: 400, h: 200 },
    });
  });

  it("threads session immutably across calls", async () => {
    const s0 = startRecording("threaded");
    const r1 = await safeExecute(baseReq({ session: s0 }));
    expect(r1.session).not.toBe(s0);
    expect(s0.steps).toHaveLength(0);
    expect(r1.session.steps).toHaveLength(1);
    if (r1.status === "executed") {
      const r2 = await safeExecute(baseReq({ session: r1.session }));
      expect(r2.session.steps).toHaveLength(2);
    }
  });
});
