/**
 * Unit tests for the orchestration RPC handlers (Round 33 cross-surface
 * parity closure). The handlers live in
 * `src/daemon/rpc-handlers/orchestration-rpc.ts` and are registered into a
 * Map<string, Handler> so the daemon, the CLI, and tests share the same
 * code path (QB #14 — real-code-path tests).
 *
 * One fixture-input per RPC, plus registration and graceful-error
 * coverage across all eleven methods:
 *   - handoffs.execute, flow.runSequential, flow.runParallel,
 *     flow.runLoop, persistence.nextStrategy, paused.transition,
 *     replan.maybe, spec.parse, spec.computeDeltas, crew.assemble,
 *     dag.runDag.
 */

import { describe, expect, it } from "vitest";
import {
  registerOrchestrationHandlers,
  type Handler,
} from "../../src/daemon/rpc-handlers/orchestration-rpc.js";

function makeHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerOrchestrationHandlers(handlers);
  return handlers;
}

const ALL_METHODS = [
  "handoffs.execute",
  "flow.runSequential",
  "flow.runParallel",
  "flow.runLoop",
  "persistence.nextStrategy",
  "paused.transition",
  "replan.maybe",
  "spec.parse",
  "spec.computeDeltas",
  "crew.assemble",
  "dag.runDag",
] as const;

describe("orchestration-rpc — registration", () => {
  it("registers every advertised method on the handler map", () => {
    const handlers = makeHandlers();
    for (const m of ALL_METHODS) {
      expect(handlers.has(m), `missing method: ${m}`).toBe(true);
    }
    // 11 RPCs exactly.
    expect(handlers.size).toBe(ALL_METHODS.length);
  });

  it("is idempotent — re-registering doesn't grow the map", () => {
    const handlers = makeHandlers();
    const before = handlers.size;
    registerOrchestrationHandlers(handlers);
    registerOrchestrationHandlers(handlers);
    expect(handlers.size).toBe(before);
  });
});

describe("handoffs.execute", () => {
  it("returns an honest failure outcome for a self-handoff", async () => {
    const handler = makeHandlers().get("handoffs.execute")!;
    const out = (await handler({
      fromAgent: "router",
      toAgent: "router",
      context: { reason: { category: "router", summary: "loop" } },
    })) as { ok: boolean; error?: string };
    expect(out.ok).toBe(false);
    expect(typeof out.error).toBe("string");
  });

  it("acknowledges a normal handoff with a payload echo", async () => {
    const handler = makeHandlers().get("handoffs.execute")!;
    const out = (await handler({
      fromAgent: "router",
      toAgent: "specialist",
      context: {
        reason: { category: "specialist", summary: "needs sql expert" },
        payload: { question: "select 1" },
        history: [{ role: "user", content: "hi" }],
      },
    })) as { ok: boolean; result?: { acknowledged: boolean; payload: unknown } };
    expect(out.ok).toBe(true);
    expect(out.result?.acknowledged).toBe(true);
    expect(out.result?.payload).toEqual({ question: "select 1" });
  });
});

describe("flow.* (no-llm-supplied envelope)", () => {
  it("flow.runSequential returns the empty-step real outcome when no steps given", async () => {
    const handler = makeHandlers().get("flow.runSequential")!;
    const out = (await handler({ steps: [] })) as { ok: boolean; steps: readonly unknown[] };
    expect(out.ok).toBe(true);
    expect(out.steps.length).toBe(0);
  });

  it("flow.runParallel returns no-llm-supplied envelope for non-empty steps over JSON-RPC", async () => {
    const handler = makeHandlers().get("flow.runParallel")!;
    const out = (await handler({ steps: [{ ref: "noop" }] })) as {
      ok: boolean;
      error?: string;
      hint?: string;
    };
    expect(out.ok).toBe(false);
    expect(out.error).toBe("no-llm-supplied");
    expect(typeof out.hint).toBe("string");
  });

  it("flow.runLoop runs the empty-step path when 'step' is omitted", async () => {
    const handler = makeHandlers().get("flow.runLoop")!;
    const out = (await handler({ maxIterations: 1 })) as {
      ok: boolean;
      stoppedReason: string;
    };
    expect(typeof out.ok).toBe("boolean");
    expect(typeof out.stoppedReason).toBe("string");
  });

  it("flow.runLoop rejects missing maxIterations with -32602", async () => {
    const handler = makeHandlers().get("flow.runLoop")!;
    await expect(handler({})).rejects.toMatchObject({ code: -32602 });
  });
});

describe("persistence.nextStrategy", () => {
  it("returns a continue-with-reframe outcome when below threshold", async () => {
    const handler = makeHandlers().get("persistence.nextStrategy")!;
    const out = (await handler({
      failures: 1,
      lastTask: { prompt: "do the thing", error: "rate-limited", contextTokens: 1000 },
    })) as { giveUp: boolean; reframedPrompt?: string; escalatedContext?: number };
    expect(out.giveUp).toBe(false);
    expect(typeof out.reframedPrompt).toBe("string");
    expect(typeof out.escalatedContext).toBe("number");
  });
});

describe("paused.transition", () => {
  it("pauseAwaiting transitions a running state to paused_awaiting_input", async () => {
    const handler = makeHandlers().get("paused.transition")!;
    const out = (await handler({
      action: "pauseAwaiting",
      state: { status: "running", pauseReason: null, lastInput: null, transitionCount: 0 },
      reason: "needs MFA code",
    })) as { status: string; pauseReason: string };
    expect(out.status).toBe("paused_awaiting_input");
    expect(out.pauseReason).toBe("needs MFA code");
  });

  it("rejects unknown actions with -32602 (graceful)", async () => {
    const handler = makeHandlers().get("paused.transition")!;
    await expect(
      handler({
        action: "fly-to-mars",
        state: { status: "running" },
      }),
    ).rejects.toMatchObject({ code: -32602 });
  });
});

describe("replan.maybe", () => {
  it("returns replanned=false when threshold not crossed", async () => {
    const handler = makeHandlers().get("replan.maybe")!;
    const out = (await handler({
      threshold: 3,
      plan: { id: "p1", tasks: [{ id: "t1", description: "do", status: "pending" }] },
      failures: [{ taskId: "t1", reason: "boom", ts: 1 }],
    })) as { replanned: boolean };
    expect(out.replanned).toBe(false);
  });

  it("returns replanned=true with fixture-skip-failed when threshold crossed", async () => {
    const handler = makeHandlers().get("replan.maybe")!;
    const out = (await handler({
      threshold: 2,
      plan: { id: "p1", tasks: [{ id: "t1", description: "do", status: "pending" }] },
      failures: [
        { taskId: "t1", reason: "boom", ts: 1 },
        { taskId: "t1", reason: "boom2", ts: 2 },
      ],
    })) as { replanned: boolean; source?: string };
    expect(out.replanned).toBe(true);
    expect(out.source).toBe("fixture-skip-failed");
  });
});

describe("spec.parse + spec.computeDeltas", () => {
  it("spec.parse extracts the three sections from markdown", async () => {
    const handler = makeHandlers().get("spec.parse")!;
    const md = [
      "# Two-State Spec",
      "",
      "## Current State",
      "stuff",
      "",
      "## Desired State",
      "better stuff",
      "",
      "## Deltas",
      "- add: more good",
    ].join("\n");
    const out = (await handler({ markdown: md })) as {
      currentState: string;
      desiredState: string;
      deltas: readonly { kind: string; description: string }[];
    };
    expect(out.currentState).toBe("stuff");
    expect(out.desiredState).toBe("better stuff");
    expect(out.deltas.length).toBe(1);
    expect(out.deltas[0]?.kind).toBe("add");
  });

  it("spec.computeDeltas reports add/remove for line diffs", async () => {
    const handler = makeHandlers().get("spec.computeDeltas")!;
    const out = (await handler({
      current: "alpha\nbeta",
      desired: "alpha\ngamma",
    })) as { deltas: readonly { kind: "add" | "remove"; description: string }[] };
    expect(out.deltas.some((d) => d.kind === "remove" && d.description === "beta")).toBe(true);
    expect(out.deltas.some((d) => d.kind === "add" && d.description === "gamma")).toBe(true);
  });

  it("spec.parse rejects missing markdown with -32602", async () => {
    const handler = makeHandlers().get("spec.parse")!;
    await expect(handler({})).rejects.toMatchObject({ code: -32602 });
  });
});

describe("crew.assemble", () => {
  it("returns a typed roster for known role IDs", async () => {
    const handler = makeHandlers().get("crew.assemble")!;
    const out = (await handler({
      roles: ["Researcher", "Engineer"],
    })) as {
      roles: readonly { id: string; title: string; toolAffinity: readonly string[] }[];
    };
    expect(out.roles.length).toBe(2);
    expect(out.roles.map((r) => r.id)).toEqual(["Researcher", "Engineer"]);
  });

  it("rejects unknown role IDs with -32602 (graceful)", async () => {
    const handler = makeHandlers().get("crew.assemble")!;
    await expect(handler({ roles: ["Wizard"] })).rejects.toMatchObject({ code: -32602 });
  });

  it("rejects empty roles array with -32602", async () => {
    const handler = makeHandlers().get("crew.assemble")!;
    await expect(handler({ roles: [] })).rejects.toMatchObject({ code: -32602 });
  });
});

describe("dag.runDag", () => {
  it("topologically schedules a small DAG with the built-in pure runner", async () => {
    const handler = makeHandlers().get("dag.runDag")!;
    const out = (await handler({
      dag: {
        tasks: [
          { id: "a", type: "noop", deps: [] },
          { id: "b", type: "noop", deps: ["a"] },
        ],
      },
    })) as {
      ok: boolean;
      executedWaves: readonly (readonly string[])[];
      results: Record<string, unknown>;
    };
    expect(out.ok).toBe(true);
    expect(out.executedWaves.length).toBe(2);
    expect(out.executedWaves[0]).toEqual(["a"]);
    expect(out.executedWaves[1]).toEqual(["b"]);
    expect(Object.keys(out.results).sort()).toEqual(["a", "b"]);
  });

  it("returns ok=false with an error string on a cycle (graceful)", async () => {
    const handler = makeHandlers().get("dag.runDag")!;
    const out = (await handler({
      dag: {
        tasks: [
          { id: "a", type: "noop", deps: ["b"] },
          { id: "b", type: "noop", deps: ["a"] },
        ],
      },
    })) as { ok: boolean; error?: string };
    expect(out.ok).toBe(false);
    expect(typeof out.error).toBe("string");
    expect(out.error).toMatch(/cycle/i);
  });
});
