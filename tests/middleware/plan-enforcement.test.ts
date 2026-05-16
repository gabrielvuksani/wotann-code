/**
 * Tests for src/middleware/plan-enforcement.ts.
 *
 * Coverage strategy:
 *   - detectInlinePlan recognizes markdown plan headers, numbered lists, etc.
 *   - PlanEnforcementMiddleware: always-allowed tools pass without plan
 *   - Modifying tools blocked without plan; block message has actionable text
 *   - Planning tools (TaskCreate, TodoWrite) mark plan as created
 *   - markPlanCreated() externally unblocks
 *   - Inline plan in assistant content unblocks
 *   - shouldSkipEnforcement gates simple tasks (low complexity)
 *   - setEnforcing(false) allows everything
 *   - reset() clears state
 *   - Pipeline adapter sets success=false on block; turn counter advances
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  PlanEnforcementMiddleware,
  createPlanEnforcementMiddleware,
  detectInlinePlan,
} from "../../src/middleware/plan-enforcement.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

function makeContext(complexity?: "low" | "medium" | "high"): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "do x",
    recentHistory: [],
    workingDir: "/tmp/work",
    complexity,
  };
}

function makeResult(partial: Partial<AgentResult>): AgentResult {
  return { content: "", success: true, ...partial };
}

describe("detectInlinePlan", () => {
  it("detects '## Plan' header", () => {
    expect(detectInlinePlan("## Plan\n- step 1\n- step 2")).toBe(true);
  });

  it("detects numbered list with 3+ items", () => {
    expect(detectInlinePlan("1. First\n2. Second\n3. Third")).toBe(true);
  });

  it("detects 'step 1...step 2...step 3' prose", () => {
    expect(
      detectInlinePlan("First, step 1: read. Then step 2: write. Finally step 3: verify."),
    ).toBe(true);
  });

  it("detects '## Implementation Plan' header variant", () => {
    expect(detectInlinePlan("## Implementation Plan\nLorem ipsum.")).toBe(true);
  });

  it("returns false on plain prose without plan markers", () => {
    expect(detectInlinePlan("I'll just go ahead and fix it.")).toBe(false);
  });
});

describe("PlanEnforcementMiddleware - always-allowed tools", () => {
  let mw: PlanEnforcementMiddleware;

  beforeEach(() => {
    mw = new PlanEnforcementMiddleware();
  });

  it("Read is always allowed without a plan", () => {
    expect(mw.checkToolCall("Read")).toBeNull();
  });

  it("Glob, Grep, WebSearch, WebFetch are always allowed", () => {
    expect(mw.checkToolCall("Glob")).toBeNull();
    expect(mw.checkToolCall("Grep")).toBeNull();
    expect(mw.checkToolCall("WebSearch")).toBeNull();
    expect(mw.checkToolCall("WebFetch")).toBeNull();
  });

  it("TaskCreate is allowed AND marks plan created", () => {
    expect(mw.checkToolCall("TaskCreate")).toBeNull();
    expect(mw.hasPlan()).toBe(true);
  });

  it("TodoWrite marks plan created", () => {
    mw.recordToolCall("TodoWrite");
    expect(mw.hasPlan()).toBe(true);
  });
});

describe("PlanEnforcementMiddleware - modifying tools", () => {
  let mw: PlanEnforcementMiddleware;

  beforeEach(() => {
    mw = new PlanEnforcementMiddleware();
  });

  it("Blocks Write without a plan", () => {
    const block = mw.checkToolCall("Write");
    expect(block).not.toBeNull();
    expect(block!).toContain("BLOCKED");
    expect(block!).toContain("Write");
  });

  it("Blocks Edit without a plan", () => {
    expect(mw.checkToolCall("Edit")).not.toBeNull();
  });

  it("Blocks Bash without a plan", () => {
    expect(mw.checkToolCall("Bash")).not.toBeNull();
  });

  it("Allows Write once a plan exists", () => {
    mw.markPlanCreated();
    expect(mw.checkToolCall("Write")).toBeNull();
  });

  it("Increments blockedAttempts counter on each block", () => {
    mw.checkToolCall("Write");
    mw.checkToolCall("Write");
    expect(mw.getState().blockedAttempts).toBe(2);
  });
});

describe("PlanEnforcementMiddleware - inline plan detection", () => {
  let mw: PlanEnforcementMiddleware;

  beforeEach(() => {
    mw = new PlanEnforcementMiddleware();
  });

  it("checkAssistantContent flips plan state when content has a plan", () => {
    const has = mw.checkAssistantContent("## Plan\n1. step 1\n2. step 2\n3. step 3");
    expect(has).toBe(true);
    expect(mw.hasPlan()).toBe(true);
    expect(mw.getState().planMethod).toBe("inline");
  });

  it("checkAssistantContent does not flip on prose without plan markers", () => {
    expect(mw.checkAssistantContent("Just going to fix it.")).toBe(false);
    expect(mw.hasPlan()).toBe(false);
  });
});

describe("PlanEnforcementMiddleware - complexity gating", () => {
  it("skips enforcement when complexity is at threshold", () => {
    const mw = new PlanEnforcementMiddleware("low");
    expect(mw.checkToolCall("Write", "low")).toBeNull();
  });

  it("enforces on medium+ when threshold is low", () => {
    const mw = new PlanEnforcementMiddleware("low");
    expect(mw.checkToolCall("Write", "medium")).not.toBeNull();
  });

  it("setEnforcing(false) disables all blocking", () => {
    const mw = new PlanEnforcementMiddleware();
    mw.setEnforcing(false);
    expect(mw.checkToolCall("Write")).toBeNull();
  });
});

describe("PlanEnforcementMiddleware - reset", () => {
  it("clears all state and restores enforcement", () => {
    const mw = new PlanEnforcementMiddleware();
    mw.markPlanCreated();
    mw.checkToolCall("Write");
    mw.advanceTurn();
    mw.reset();
    expect(mw.hasPlan()).toBe(false);
    expect(mw.getState().blockedAttempts).toBe(0);
    expect(mw.getState().enforcing).toBe(true);
  });
});

describe("createPlanEnforcementMiddleware adapter", () => {
  it("has name='PlanEnforcement' and order=20", () => {
    const mw = new PlanEnforcementMiddleware();
    const adapter = createPlanEnforcementMiddleware(mw);
    expect(adapter.name).toBe("PlanEnforcement");
    expect(adapter.order).toBe(20);
  });

  it("before-hook advances turn counter", () => {
    const mw = new PlanEnforcementMiddleware();
    const adapter = createPlanEnforcementMiddleware(mw);
    adapter.before!(makeContext());
    adapter.before!(makeContext());
    // State.planCreatedAtTurn starts at 0; advancing turns is observable
    // when a plan is recorded
    mw.markPlanCreated();
    expect(mw.getState().planCreatedAtTurn).toBeGreaterThanOrEqual(2);
  });

  it("after-hook blocks Write without plan and attaches followUp", async () => {
    const mw = new PlanEnforcementMiddleware();
    const adapter = createPlanEnforcementMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({ toolName: "Write" }),
    );
    expect(result.success).toBe(false);
    expect(result.followUp).toContain("BLOCKED");
  });
});
