/**
 * V9 T1.x — `computer.session.safeStep` RPC handler.
 *
 * Verifies the kairos-rpc.ts wire that routes a step through the safe-execute
 * composer (validateAction → confidence-gate → coordinate-scaling →
 * action-replay → executor dispatch) instead of the raw dispatch path used
 * by `computer.session.step`. The legacy handler keeps its non-guarded
 * behavior; new callers opt into guardrails via this RPC.
 *
 * Test strategy mirrors `kairos-rpc-cursor-emit.test.ts`:
 *   - Mock the `executeDesktopAction` import so dispatch is deterministic
 *     without depending on cliclick / xdotool being installed (QB#13: no
 *     environment-dependent assertions).
 *   - Drive the daemon RPC dispatcher exactly as a CLI/desktop/iOS client
 *     would (JSON-RPC envelope, handleMessage call), so the test exercises
 *     the parsing + routing seams alongside the handler body.
 *
 * Coverage (6 cases):
 *   1. malformed action → status="rejected" before any state-machine touch
 *   2. low-confidence input action → status="skipped" (gate aborts)
 *   3. high-confidence read-only action → status="executed"
 *   4. caller-threaded ReplaySession accumulates a NEW step in returned
 *      replaySession (immutability — input session is not mutated)
 *   5. ScaleContext remap: view-space coord {640,400} dispatches to
 *      screen-space {1280,800} when scale doubles each axis
 *   6. executor error captured as recorded outcome (no throw out of RPC)
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

// Mock platform-bindings so executeDesktopAction is deterministic.
// Other exports (DesktopAction, RouteResult types) are erased at runtime
// — TypeScript types don't need to be re-mocked.
vi.mock("../../src/computer-use/platform-bindings.js", () => ({
  executeDesktopAction: vi.fn(),
}));

import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";
import { executeDesktopAction } from "../../src/computer-use/platform-bindings.js";
import type { ReplaySession } from "../../src/computer-use/action-replay.js";
import type { WotannRuntime } from "../../src/core/runtime.js";

// ── Helpers ────────────────────────────────────────────────

let nextId = 1;
function makeRequest(method: string, params?: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id: nextId++ });
}

async function call(
  handler: KairosRPCHandler,
  method: string,
  params?: Record<string, unknown>,
): Promise<RPCResponse> {
  const raw = makeRequest(method, params);
  const res = await handler.handleMessage(raw);
  // computer.session handlers are non-streaming — always RPCResponse.
  return res as RPCResponse;
}

type SessionDto = { id: string; status: string };

/** Create + claim a session so it's ready to receive a step. */
async function makeReadySession(handler: KairosRPCHandler): Promise<{
  sessionId: string;
  deviceId: string;
}> {
  const deviceId = "desktop-test";
  const created = await call(handler, "computer.session.create", {
    creatorDeviceId: "phone-test",
    taskSpec: { task: "safeStep test" },
  });
  const sessionId = (created.result as SessionDto).id;
  await call(handler, "computer.session.claim", { sessionId, deviceId });
  return { sessionId, deviceId };
}

const mockedExecute = executeDesktopAction as unknown as Mock;

// ── Tests ──────────────────────────────────────────────────

describe("kairos-rpc computer.session.safeStep (V9 safe-execute wire)", () => {
  let handler: KairosRPCHandler;

  beforeEach(() => {
    handler = new KairosRPCHandler();
    handler.setRuntime({
      authorizeTaintAction: async () => ({ ok: true }),
      getWorkingDir: () => process.cwd(),
    } as unknown as WotannRuntime);
    nextId = 1;
    mockedExecute.mockReset();
    // Default: every dispatched action succeeds. Tests override (e.g.
    // case 6 forces an error envelope from the route table).
    mockedExecute.mockReturnValue({ success: true, output: "ok" });
  });

  // ── 1. Malformed action rejected ─────────────────────────
  it("rejects malformed action shape before touching the state machine", async () => {
    const { sessionId, deviceId } = await makeReadySession(handler);

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      // intentionally invalid: unknown action type
      action: { type: "totally-not-a-real-action" },
      confidence: 0.95,
    });

    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("rejected");
    // Reason carries the validation prefix from safe-execute
    expect(String(body["outcome"])).toMatch(/validation/);
    // Dispatch must NOT have been called when validation rejects
    expect(mockedExecute).not.toHaveBeenCalled();
    // No step recorded into the replay session on rejection
    const replay = body["replaySession"] as ReplaySession;
    expect(replay.steps).toHaveLength(0);
  });

  // ── 2. Low-confidence aborted (gate) ─────────────────────
  it("aborts low-confidence input actions via the confidence gate", async () => {
    const { sessionId, deviceId } = await makeReadySession(handler);

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      action: { type: "click", at: { x: 10, y: 20 } },
      // input sensitivity defaults: abortBelow=0.4 → 0.05 aborts
      confidence: 0.05,
    });

    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("skipped");
    // dispatch never reached — gate intercepted before executor
    expect(mockedExecute).not.toHaveBeenCalled();
    // step IS appended (so the audit trail captures the abort)
    const replay = body["replaySession"] as ReplaySession;
    expect(replay.steps).toHaveLength(1);
    expect(replay.steps[0]?.outcome).toMatch(/aborted/);
  });

  // ── 3. High-confidence executed ──────────────────────────
  it("executes a high-confidence read-only action through the dispatch table", async () => {
    const { sessionId, deviceId } = await makeReadySession(handler);

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      action: { type: "screenshot" },
      confidence: 0.99, // read-only executes above 0.5
    });

    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("executed");
    // Dispatch reached the route table — screenshot maps to the "screenshot"
    // action and `executeDesktopAction` was invoked exactly once.
    expect(mockedExecute).toHaveBeenCalledTimes(1);
    expect(mockedExecute.mock.calls[0]?.[0]).toMatchObject({ action: "screenshot" });
    const replay = body["replaySession"] as ReplaySession;
    expect(replay.steps).toHaveLength(1);
    // outcome flowed back from the executor mock
    expect(replay.steps[0]?.outcome).toBe("ok");
  });

  // ── 4. Session threading + immutability ──────────────────
  it("appends to a caller-threaded ReplaySession without mutating the input", async () => {
    const { sessionId, deviceId } = await makeReadySession(handler);
    const inputReplay = {
      id: "external-session-id",
      startedAt: 1_700_000_000_000,
      // pre-existing step the caller has already recorded
      steps: [
        {
          index: 0,
          action: { type: "screenshot" },
          outcome: "prior",
          timestamp: 1_700_000_000_001,
        },
      ],
    };

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      action: { type: "screenshot" },
      confidence: 0.99,
      session: inputReplay,
    });

    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("executed");
    const replay = body["replaySession"] as ReplaySession;
    // Returned session preserves the threaded id so callers can correlate
    expect(replay.id).toBe("external-session-id");
    expect(replay.startedAt).toBe(1_700_000_000_000);
    // New step is appended on top of the prior one (length grows by 1)
    expect(replay.steps).toHaveLength(2);
    expect(replay.steps[0]?.outcome).toBe("prior");
    expect(replay.steps[1]?.outcome).toBe("ok");
    // QB#1 immutable: the caller's input array MUST NOT have been mutated
    expect(inputReplay.steps).toHaveLength(1);
  });

  // ── 5. ScaleContext remap ────────────────────────────────
  it("remaps view-space coordinates to screen-space via ScaleContext", async () => {
    const { sessionId, deviceId } = await makeReadySession(handler);

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      // model emits a click at the center of an 1280×800 view
      action: { type: "click", at: { x: 640, y: 400 } },
      // override: treat clicks as read-only so 0.6 confidence executes
      // (clicks default to "input" sensitivity which gates ambiguous-band)
      sensitivity: "read-only",
      confidence: 0.99,
      // 2× scale on each axis: view 1280×800 → screen 2560×1600
      scale: {
        screenWidth: 2560,
        screenHeight: 1600,
        viewWidth: 1280,
        viewHeight: 800,
      },
    });

    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("executed");
    expect(mockedExecute).toHaveBeenCalledTimes(1);
    // The dispatched action carries the REMAPPED coordinates — the
    // safe-execute coordinate-scaling step doubled both axes.
    const dispatched = mockedExecute.mock.calls[0]?.[0] as {
      action: string;
      params: Record<string, string>;
    };
    expect(dispatched.action).toBe("click");
    expect(dispatched.params["x"]).toBe("1280");
    expect(dispatched.params["y"]).toBe("800");
  });

  // ── 6. Executor error captured ───────────────────────────
  it("captures executor failure into the recorded outcome (no throw)", async () => {
    // Force the route handler to report failure — translation succeeds,
    // dispatch reached, but the route reports backend missing.
    mockedExecute.mockReturnValue({ success: false, output: "backend missing" });
    const { sessionId, deviceId } = await makeReadySession(handler);

    const r = await call(handler, "computer.session.safeStep", {
      sessionId,
      deviceId,
      action: { type: "screenshot" },
      confidence: 0.99,
    });

    // No exception out of the RPC — failures flow into the response envelope.
    expect(r.error).toBeUndefined();
    const body = r.result as Record<string, unknown>;
    expect(body["status"]).toBe("executed");
    expect(mockedExecute).toHaveBeenCalledTimes(1);
    const replay = body["replaySession"] as ReplaySession;
    expect(replay.steps).toHaveLength(1);
    // Recorded outcome carries the error prefix from safe-execute
    expect(replay.steps[0]?.outcome).toMatch(/error/);
  });

  // ── Param validation (defensive coverage) ────────────────
  it("rejects missing required params with descriptive errors", async () => {
    // sessionId missing
    const r1 = await call(handler, "computer.session.safeStep", {
      deviceId: "d",
      action: { type: "screenshot" },
      confidence: 0.9,
    });
    expect(r1.error).toBeDefined();
    expect(String(r1.error?.message)).toMatch(/sessionId/);

    // confidence missing
    const r2 = await call(handler, "computer.session.safeStep", {
      sessionId: "s",
      deviceId: "d",
      action: { type: "screenshot" },
    });
    expect(r2.error).toBeDefined();
    expect(String(r2.error?.message)).toMatch(/confidence/);

    // action missing
    const r3 = await call(handler, "computer.session.safeStep", {
      sessionId: "s",
      deviceId: "d",
      confidence: 0.9,
    });
    expect(r3.error).toBeDefined();
    expect(String(r3.error?.message)).toMatch(/action/);
  });
});
