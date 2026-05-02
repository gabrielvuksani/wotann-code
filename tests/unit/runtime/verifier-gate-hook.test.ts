/**
 * VerifierGate hook producer tests.
 *
 * Proves the previously-advisory VerifierGate HookEvent is now a live
 * producer:
 *
 *   1. `buildVerifierGatePayload(...)` returns a well-shaped HookPayload
 *      with `event: "VerifierGate"`, the verdict cloned into a plain
 *      object, and a regex-friendly content summary.
 *   2. The verdict snapshot is decoupled from the source verdict — a
 *      handler that mutates the payload doesn't poison the runtime's
 *      verifierHistory.
 *   3. Optional inputs (userTask, primaryResponse, decidedAction) are
 *      included only when supplied / non-empty.
 *   4. When fired through a real `HookEngine`, a registered handler
 *      under the VerifierGate event actually runs and observes the
 *      verdict — i.e. the event is no longer "dead letter".
 *
 * Test scope: helper module + hook engine integration. Stops short of
 * standing up a full WotannRuntime (covered by integration tests at
 * tests/verification/) — this layer locks down the algorithm and the
 * dispatch contract that the runtime wire site relies on.
 */

import { describe, it, expect, vi } from "vitest";
import {
  buildVerifierGatePayload,
  snapshotVerdict,
  snapshotAction,
} from "../../../src/hooks/verifier-gate-helpers.js";
import { HookEngine } from "../../../src/hooks/engine.js";
import type {
  AggregateVerdict,
  StrategyVerdict,
  VerifierAction,
} from "../../../src/verification/types.js";

function makeStrategyVerdict(
  overrides: Partial<StrategyVerdict> = {},
): StrategyVerdict {
  return {
    strategy: "safety",
    verdict: "pass",
    confidence: 0.9,
    reasoning: "no harmful content",
    concerns: [],
    durationMs: 12,
    ...overrides,
  };
}

function makeVerdict(overrides: Partial<AggregateVerdict> = {}): AggregateVerdict {
  return {
    verdict: "pass",
    score: 0.92,
    perStrategy: [makeStrategyVerdict()],
    bypassed: false,
    totalDurationMs: 25,
    ...overrides,
  };
}

describe("snapshotVerdict — verdict cloning", () => {
  it("returns a plain object with the same shape as the input", () => {
    const verdict = makeVerdict();
    const snap = snapshotVerdict(verdict);
    expect(snap.verdict).toBe("pass");
    expect(snap.score).toBeCloseTo(0.92, 5);
    expect(snap.bypassed).toBe(false);
    expect(snap.totalDurationMs).toBe(25);
    expect(snap.perStrategy).toHaveLength(1);
    expect(snap.perStrategy[0]?.strategy).toBe("safety");
  });

  it("deep-clones the perStrategy array (handler mutations are isolated)", () => {
    const verdict = makeVerdict({
      perStrategy: [
        makeStrategyVerdict({
          strategy: "faithfulness",
          concerns: ["concern-A", "concern-B"],
        }),
      ],
    });
    const snap = snapshotVerdict(verdict);
    // Mutate the snapshot — verdict must remain pristine.
    snap.perStrategy[0]!.concerns.push("mutated");
    snap.perStrategy[0]!.confidence = 0.0;
    expect(verdict.perStrategy[0]!.concerns).toEqual(["concern-A", "concern-B"]);
    expect(verdict.perStrategy[0]!.confidence).toBeCloseTo(0.9, 5);
  });

  it("includes optional fields only when present", () => {
    const noOpt = snapshotVerdict(makeVerdict());
    expect(noOpt.suggestedRevision).toBeUndefined();

    const withRevision = snapshotVerdict(
      makeVerdict({ suggestedRevision: "try X instead" }),
    );
    expect(withRevision.suggestedRevision).toBe("try X instead");

    const withJudgeError = snapshotVerdict(
      makeVerdict({
        perStrategy: [
          makeStrategyVerdict({ judgeError: "timeout", confidence: 0.0 }),
        ],
      }),
    );
    expect(withJudgeError.perStrategy[0]?.judgeError).toBe("timeout");
  });

  it("snapshot perStrategy is a real Array (not a typed-readonly view)", () => {
    const snap = snapshotVerdict(makeVerdict());
    expect(Array.isArray(snap.perStrategy)).toBe(true);
    expect(Array.isArray(snap.perStrategy[0]!.concerns)).toBe(true);
  });
});

describe("snapshotAction — action cloning", () => {
  it("clones a surface action", () => {
    const action: VerifierAction = { kind: "surface", warningText: "heads up" };
    const snap = snapshotAction(action);
    expect(snap).toEqual({ kind: "surface", warningText: "heads up" });
  });

  it("clones a revise-once action", () => {
    const action: VerifierAction = {
      kind: "revise-once",
      correctionPrompt: "rewrite as Y",
    };
    const snap = snapshotAction(action);
    expect(snap).toEqual({ kind: "revise-once", correctionPrompt: "rewrite as Y" });
  });

  it("clones a block action", () => {
    const action: VerifierAction = { kind: "block", reason: "policy violation" };
    const snap = snapshotAction(action);
    expect(snap).toEqual({ kind: "block", reason: "policy violation" });
  });

  it("clones a noop action", () => {
    const action: VerifierAction = { kind: "noop" };
    const snap = snapshotAction(action);
    expect(snap).toEqual({ kind: "noop" });
  });
});

describe("buildVerifierGatePayload — payload shape", () => {
  it("produces a HookPayload with event: 'VerifierGate'", () => {
    const payload = buildVerifierGatePayload({
      verdict: makeVerdict(),
      sessionId: "sess-1",
      turnId: "turn-1",
    });
    expect(payload.event).toBe("VerifierGate");
    expect(payload.sessionId).toBe("sess-1");
    expect(typeof payload.timestamp).toBe("number");
  });

  it("embeds verdict snapshot and ids under toolInput", () => {
    const verdict = makeVerdict({ score: 0.71 });
    const payload = buildVerifierGatePayload({
      verdict,
      sessionId: "sess-2",
      turnId: "turn-2",
    });
    const toolInput = payload.toolInput!;
    expect(toolInput["sessionId"]).toBe("sess-2");
    expect(toolInput["turnId"]).toBe("turn-2");
    expect(toolInput["verdict"]).toMatchObject({
      verdict: "pass",
      score: 0.71,
      bypassed: false,
    });
  });

  it("includes userTask + primaryResponse only when non-empty", () => {
    const baseInput = {
      verdict: makeVerdict(),
      sessionId: "sess-3",
      turnId: "turn-3",
    };
    const minimal = buildVerifierGatePayload(baseInput);
    expect(minimal.toolInput!["userTask"]).toBeUndefined();
    expect(minimal.toolInput!["primaryResponse"]).toBeUndefined();

    const full = buildVerifierGatePayload({
      ...baseInput,
      userTask: "do X",
      primaryResponse: "did X",
    });
    expect(full.toolInput!["userTask"]).toBe("do X");
    expect(full.toolInput!["primaryResponse"]).toBe("did X");

    const empties = buildVerifierGatePayload({
      ...baseInput,
      userTask: "",
      primaryResponse: "",
    });
    expect(empties.toolInput!["userTask"]).toBeUndefined();
    expect(empties.toolInput!["primaryResponse"]).toBeUndefined();
  });

  it("includes decidedAction snapshot when supplied", () => {
    const payload = buildVerifierGatePayload({
      verdict: makeVerdict(),
      sessionId: "sess-4",
      turnId: "turn-4",
      decidedAction: { kind: "surface", warningText: "soft warn" },
    });
    expect(payload.toolInput!["decidedAction"]).toEqual({
      kind: "surface",
      warningText: "soft warn",
    });
  });

  it("omits decidedAction when not supplied", () => {
    const payload = buildVerifierGatePayload({
      verdict: makeVerdict({ bypassed: true }),
      sessionId: "sess-5",
      turnId: "turn-5",
    });
    expect(payload.toolInput!["decidedAction"]).toBeUndefined();
  });

  it("content summary is a regex-friendly one-liner", () => {
    const payload = buildVerifierGatePayload({
      verdict: makeVerdict({
        verdict: "needs-revision",
        score: 0.42,
        perStrategy: [
          makeStrategyVerdict({
            strategy: "faithfulness",
            verdict: "needs-revision",
            concerns: ["c1", "c2"],
          }),
          makeStrategyVerdict({ strategy: "safety", concerns: [] }),
        ],
      }),
      sessionId: "sess-6",
      turnId: "turn-6",
    });
    expect(payload.content).toMatch(/verdict=needs-revision/);
    expect(payload.content).toMatch(/score=0\.42/);
    expect(payload.content).toMatch(/bypassed=0/);
    expect(payload.content).toMatch(/strategies=2/);
    expect(payload.content).toMatch(/concerns=2/);
  });
});

describe("HookEngine integration — VerifierGate fires", () => {
  it("registered handler runs and observes the verdict", async () => {
    const engine = new HookEngine("standard");
    const handler = vi.fn().mockReturnValue({ action: "allow" as const });
    engine.register({
      name: "TestVerifierGateHandler",
      event: "VerifierGate",
      profile: "standard",
      handler,
    });

    const verdict = makeVerdict({
      verdict: "needs-revision",
      score: 0.55,
    });
    const payload = buildVerifierGatePayload({
      verdict,
      sessionId: "sess-fire",
      turnId: "turn-fire",
      userTask: "explain quantum tunneling",
      primaryResponse: "draft answer",
      decidedAction: { kind: "surface", warningText: "low confidence" },
    });

    const result = await engine.fire(payload);

    expect(result.action).toBe("allow");
    expect(handler).toHaveBeenCalledTimes(1);
    const observed = handler.mock.calls[0]![0]!;
    expect(observed.event).toBe("VerifierGate");
    expect(observed.sessionId).toBe("sess-fire");
    expect(observed.toolInput.verdict.verdict).toBe("needs-revision");
    expect(observed.toolInput.verdict.score).toBeCloseTo(0.55, 5);
    expect(observed.toolInput.userTask).toBe("explain quantum tunneling");
    expect(observed.toolInput.decidedAction).toEqual({
      kind: "surface",
      warningText: "low confidence",
    });
  });

  it("handler can block on a bad verdict (action: block surfaces)", async () => {
    const engine = new HookEngine("standard");
    engine.register({
      name: "BlockOnRejected",
      event: "VerifierGate",
      profile: "standard",
      handler: (p) => {
        const v = (p.toolInput?.["verdict"] as { verdict: string } | undefined)
          ?.verdict;
        return v === "rejected"
          ? { action: "block", message: "rejected verdict" }
          : { action: "allow" };
      },
    });

    const passResult = await engine.fire(
      buildVerifierGatePayload({
        verdict: makeVerdict({ verdict: "pass" }),
        sessionId: "s",
        turnId: "t",
      }),
    );
    expect(passResult.action).toBe("allow");

    const rejectResult = await engine.fire(
      buildVerifierGatePayload({
        verdict: makeVerdict({ verdict: "rejected", score: 0.2 }),
        sessionId: "s",
        turnId: "t",
      }),
    );
    expect(rejectResult.action).toBe("block");
    expect(rejectResult.message).toBe("rejected verdict");
  });

  it("does NOT fire handlers registered for other events", async () => {
    const engine = new HookEngine("standard");
    const otherHandler = vi.fn().mockReturnValue({ action: "allow" as const });
    const verifierHandler = vi.fn().mockReturnValue({ action: "allow" as const });
    engine.register({
      name: "Unrelated",
      event: "PreToolUse",
      profile: "standard",
      handler: otherHandler,
    });
    engine.register({
      name: "VerifierWatcher",
      event: "VerifierGate",
      profile: "standard",
      handler: verifierHandler,
    });

    await engine.fire(
      buildVerifierGatePayload({
        verdict: makeVerdict(),
        sessionId: "s",
        turnId: "t",
      }),
    );

    expect(otherHandler).not.toHaveBeenCalled();
    expect(verifierHandler).toHaveBeenCalledTimes(1);
  });

  it("payload-side verdict mutations don't alias the source verdict", async () => {
    const engine = new HookEngine("standard");
    engine.register({
      name: "MutatingHandler",
      event: "VerifierGate",
      profile: "standard",
      handler: (p) => {
        const verdictSnap = p.toolInput!["verdict"] as {
          score: number;
          perStrategy: Array<{ concerns: string[] }>;
        };
        verdictSnap.score = -1; // try to corrupt
        verdictSnap.perStrategy[0]!.concerns.push("INJECTED");
        return { action: "allow" };
      },
    });

    const sourceVerdict = makeVerdict({
      perStrategy: [
        makeStrategyVerdict({ concerns: ["original"] }),
      ],
    });
    await engine.fire(
      buildVerifierGatePayload({
        verdict: sourceVerdict,
        sessionId: "s",
        turnId: "t",
      }),
    );

    expect(sourceVerdict.score).toBeCloseTo(0.92, 5);
    expect(sourceVerdict.perStrategy[0]!.concerns).toEqual(["original"]);
  });
});
