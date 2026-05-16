/**
 * Phase-2 wire-up tests for ComputerUseAgent.
 *
 * Covers:
 *   1. action-history-compactor threshold trigger inside `dispatch()`:
 *      - Below threshold: every step verbatim, summary empty.
 *      - Above threshold: older steps folded, last N kept verbatim.
 *      - Custom threshold honoured (constructor option).
 *      - Default threshold = 50.
 *
 *   2. ui-tars-action-parser auto-selection inside `parseAction()`:
 *      - When modelId matches /ui-tars/i, DSL text parses into a CUAction.
 *      - When modelId does NOT match, DSL input falls through to JSON
 *        (and returns null when no JSON either).
 *      - DSL parse failure under UI-TARS falls back to JSON when the
 *        response happens to be JSON.
 *      - Each UI-TARS action kind maps to the right CUAction variant.
 *
 *   3. action-repertoire `getRepertoire()` returns the agent's snapshot:
 *      - Atomic action types are exposed.
 *      - API routes are exposed (count matches the route table).
 *      - Threshold is included.
 *      - Returned object is frozen (QB#1 immutable).
 *
 *   4. Static helper `uiTarsToCUAction()` covers every UI-TARS kind.
 */
import { describe, expect, it } from "vitest";
import {
  ComputerUseAgent,
  DEFAULT_HISTORY_COMPACTION_THRESHOLD,
} from "../../src/computer-use/computer-agent.js";
import {
  appendStep,
  startRecording,
  type ReplaySession,
} from "../../src/computer-use/action-replay.js";
import type { AtomicAction } from "../../src/computer-use/action-repertoire.js";
import type { CUGuardrails } from "../../src/computer-use/types.js";

const NO_GUARDRAILS: CUGuardrails = {
  blockedDomains: [],
  maxActionsPerMinute: 100_000,
  requirePermissionFor: [],
  redactPasswords: false,
};

/** Build a recorded session with N click steps for compaction tests. */
function makeSessionWithSteps(id: string, n: number, startTs = 1_000): ReplaySession {
  let session = startRecording(id, () => startTs);
  for (let i = 0; i < n; i += 1) {
    const action: AtomicAction = {
      type: "click",
      at: { x: i, y: i * 2 },
    };
    session = appendStep(session, action, "ok", { note: `step-${i}` }, () => startTs + i + 1);
  }
  return session;
}

// ── 1. action-history-compactor threshold wire ─────────────────────

describe("dispatch() — action-history-compactor threshold wire", () => {
  it("default threshold is 50 (matches the documented constant)", () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    expect(agent.getHistoryCompactionThreshold()).toBe(50);
    expect(DEFAULT_HISTORY_COMPACTION_THRESHOLD).toBe(50);
  });

  it("below threshold: every step verbatim, summary is empty", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      historyCompactionThreshold: 50,
    });
    const session = makeSessionWithSteps("below-thresh", 10);
    const r = await agent.dispatch("anything not in api route table", {}, session);
    expect(r.history).not.toBeNull();
    expect(r.history?.totalSteps).toBe(10);
    expect(r.history?.compressedSteps).toBe(0);
    expect(r.history?.verbatim).toHaveLength(10);
    expect(r.history?.summary).toBe("");
  });

  it("above threshold: older steps folded, last 5 kept verbatim", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      historyCompactionThreshold: 50,
    });
    const session = makeSessionWithSteps("above-thresh", 60);
    const r = await agent.dispatch("anything not in api route table", {}, session);
    expect(r.history).not.toBeNull();
    expect(r.history?.totalSteps).toBe(60);
    expect(r.history?.compressedSteps).toBe(55);
    expect(r.history?.verbatim).toHaveLength(5);
    expect(r.history?.summary.length).toBeGreaterThan(0);
  });

  it("custom threshold (constructor option) is honoured", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      historyCompactionThreshold: 3,
    });
    const session = makeSessionWithSteps("custom-thresh", 6);
    const r = await agent.dispatch("anything not in api route table", {}, session);
    expect(r.history?.totalSteps).toBe(6);
    // threshold=3 → > 3 triggers compaction; default tail=5; 6-5=1
    expect(r.history?.compressedSteps).toBe(1);
    expect(r.history?.verbatim).toHaveLength(5);
  });

  it("threshold of 0 with empty session falls through (no history null when session given)", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      historyCompactionThreshold: 0,
    });
    const session = makeSessionWithSteps("empty", 0);
    const r = await agent.dispatch("anything not in api route table", {}, session);
    expect(r.history?.totalSteps).toBe(0);
    expect(r.history?.compressedSteps).toBe(0);
    expect(r.history?.verbatim).toHaveLength(0);
  });

  it("history is null when no session is threaded into dispatch", async () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = await agent.dispatch("anything not in api route table", {});
    expect(r.history).toBeNull();
  });

  it("non-finite / negative thresholds fall back to the default", () => {
    const a = new ComputerUseAgent({ historyCompactionThreshold: Number.NaN });
    expect(a.getHistoryCompactionThreshold()).toBe(50);
    const b = new ComputerUseAgent({ historyCompactionThreshold: -10 });
    expect(b.getHistoryCompactionThreshold()).toBe(50);
  });

  it("the compaction kicks in BEFORE the prompt is built (folded summary visible in prompt)", async () => {
    const agent = new ComputerUseAgent({
      guardrails: NO_GUARDRAILS,
      historyCompactionThreshold: 5,
    });
    const session = makeSessionWithSteps("prompt-fold", 20);
    const r = await agent.dispatch("anything not in api route table", {}, session);
    expect(r.mode).toBe("text-mediated");
    // The prompt must reference the compacted summary section so the
    // model sees "Action history so far" with summarized + verbatim
    // counts that match the history result.
    expect(r.prompt).toContain("Action history so far");
    expect(r.prompt).toContain(`${r.history?.compressedSteps} summarized`);
    expect(r.prompt).toContain(`${r.history?.verbatim.length} verbatim`);
  });
});

// ── 2. ui-tars-action-parser auto-select wire ──────────────────────

describe("parseAction() — ui-tars-action-parser auto-select", () => {
  it("ui-tars modelId routes DSL click into a CUAction", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("click(100, 200)", "ui-tars-7b");
    expect(a).toEqual({ type: "click", x: 100, y: 200, button: "left" });
  });

  it("ui-tars modelId routes DSL type into a CUAction with text", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction('type("hello world")', "UI-TARS-Desktop");
    expect(a).toEqual({ type: "type", text: "hello world" });
  });

  it("ui-tars modelId routes DSL scroll into a CUAction with direction+amount", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction('scroll("down", 5)', "ui-tars-2b");
    expect(a).toEqual({ type: "scroll", direction: "down", amount: 5 });
  });

  it("ui-tars modelId routes DSL key into a CUAction with combo", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction('key("enter")', "ui-tars-x");
    expect(a).toEqual({ type: "key", combo: "enter" });
  });

  it("ui-tars modelId routes DSL wait into a CUAction with ms", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("wait(500)", "ui-tars");
    expect(a).toEqual({ type: "wait", ms: 500 });
  });

  it("ui-tars modelId routes DSL drag into a CUAction with start/end coords", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("drag(10, 20, 30, 40)", "ui-tars");
    expect(a).toEqual({ type: "drag", startX: 10, startY: 20, endX: 30, endY: 40 });
  });

  it("ui-tars modelId routes DSL right_click into a CUAction with button=right", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("right_click(7, 8)", "ui-tars");
    expect(a).toEqual({ type: "click", x: 7, y: 8, button: "right" });
  });

  it("ui-tars modelId routes DSL double_click into a CUAction.double_click", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("double_click(7, 8)", "ui-tars");
    expect(a).toEqual({ type: "double_click", x: 7, y: 8 });
  });

  it("ui-tars modelId routes DSL screenshot into a CUAction.screenshot", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("screenshot()", "ui-tars");
    expect(a).toEqual({ type: "screenshot" });
  });

  it("non-ui-tars modelId ignores DSL and only parses JSON", () => {
    const agent = new ComputerUseAgent();
    // DSL text is NOT valid JSON; without UI-TARS routing this returns null.
    const a = agent.parseAction("click(100, 200)", "claude-sonnet-4-5");
    expect(a).toBeNull();
  });

  it("ui-tars modelId falls back to JSON when DSL fails but JSON is present", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction(
      'Some leading text {"type": "click", "elementIndex": 3}',
      "ui-tars-7b",
    );
    expect(a).toEqual({ type: "click", elementIndex: 3 });
  });

  it("no modelId argument keeps the legacy JSON-only path", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction('{"type": "click", "elementIndex": 7}');
    expect(a).toEqual({ type: "click", elementIndex: 7 });
  });

  it("ui-tars modelId returns null when input is neither DSL nor JSON", () => {
    const agent = new ComputerUseAgent();
    const a = agent.parseAction("totally unparseable garbage", "ui-tars");
    expect(a).toBeNull();
  });
});

// ── 3. action-repertoire getRepertoire() wire ──────────────────────

describe("getRepertoire() — action-repertoire wire", () => {
  it("returns a frozen snapshot of atomic actions + api routes + threshold", () => {
    const agent = new ComputerUseAgent({ guardrails: NO_GUARDRAILS });
    const r = agent.getRepertoire();
    expect(Object.isFrozen(r)).toBe(true);
    expect(r.atomicActions.length).toBeGreaterThan(0);
    expect(r.apiRoutes.length).toBeGreaterThan(0);
    expect(r.historyCompactionThreshold).toBe(50);
  });

  it("atomicActions includes every required AtomicAction type", () => {
    const agent = new ComputerUseAgent();
    const r = agent.getRepertoire();
    // Spot-check the most-used ones; the full list comes from
    // action-repertoire.allAtomicActionTypes.
    for (const required of ["click", "type", "scroll", "drag", "key", "wait", "screenshot"]) {
      expect(r.atomicActions).toContain(required);
    }
  });

  it("apiRoutes are the agent's configured route table", () => {
    const customRoute = {
      pattern: /\bfoo\b/,
      handler: "foo.handler",
      description: "test route",
    };
    const agent = new ComputerUseAgent({ apiRoutes: [customRoute] });
    const r = agent.getRepertoire();
    expect(r.apiRoutes).toHaveLength(1);
    expect(r.apiRoutes[0]?.handler).toBe("foo.handler");
  });

  it("threshold matches the agent's configured value", () => {
    const agent = new ComputerUseAgent({ historyCompactionThreshold: 17 });
    expect(agent.getRepertoire().historyCompactionThreshold).toBe(17);
  });
});

// ── 4. Static helper uiTarsToCUAction ──────────────────────────────

describe("uiTarsToCUAction — static adapter", () => {
  it("maps every documented UI-TARS kind onto a CUAction", () => {
    const cases: Array<{
      ut: Parameters<typeof ComputerUseAgent.uiTarsToCUAction>[0];
      expected: Record<string, unknown>;
    }> = [
      { ut: { kind: "click", x: 1, y: 2 }, expected: { type: "click", x: 1, y: 2, button: "left" } },
      {
        ut: { kind: "double_click", x: 1, y: 2 },
        expected: { type: "double_click", x: 1, y: 2 },
      },
      {
        ut: { kind: "right_click", x: 1, y: 2 },
        expected: { type: "click", x: 1, y: 2, button: "right" },
      },
      { ut: { kind: "type", text: "abc" }, expected: { type: "type", text: "abc" } },
      {
        ut: { kind: "scroll", direction: "down", amount: 5 },
        expected: { type: "scroll", direction: "down", amount: 5 },
      },
      {
        ut: { kind: "drag", x1: 1, y1: 2, x2: 3, y2: 4 },
        expected: { type: "drag", startX: 1, startY: 2, endX: 3, endY: 4 },
      },
      { ut: { kind: "key", key: "enter" }, expected: { type: "key", combo: "enter" } },
      { ut: { kind: "wait", ms: 100 }, expected: { type: "wait", ms: 100 } },
      { ut: { kind: "screenshot" }, expected: { type: "screenshot" } },
    ];
    for (const c of cases) {
      expect(ComputerUseAgent.uiTarsToCUAction(c.ut)).toEqual(c.expected);
    }
  });
});
