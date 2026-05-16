/**
 * Tests for src/middleware/non-interactive.ts.
 *
 * Coverage strategy:
 *   - detectNonInteractiveMode reads env vars in priority order
 *   - detectClarificationQuestions matches across all patterns
 *   - detectClarificationQuestions misses non-questions
 *   - NonInteractiveMiddleware: constructor honors force flag
 *   - isActive() + setNonInteractive()
 *   - getState shape
 *   - reset() clears counters
 *   - Pipeline adapter:
 *     - before-hook appends NON_INTERACTIVE_DIRECTIVE when active
 *     - before-hook is no-op when inactive
 *     - after-hook adds followUp on clarification detection
 *     - after-hook is no-op when inactive
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  NonInteractiveMiddleware,
  createNonInteractiveMiddleware,
  detectNonInteractiveMode,
  detectClarificationQuestions,
} from "../../src/middleware/non-interactive.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {
    WOTANN_NON_INTERACTIVE: process.env["WOTANN_NON_INTERACTIVE"],
    CI: process.env["CI"],
    GITHUB_ACTIONS: process.env["GITHUB_ACTIONS"],
    GITLAB_CI: process.env["GITLAB_CI"],
    TERMINALBENCH: process.env["TERMINALBENCH"],
    TB_RUNNER: process.env["TB_RUNNER"],
  };
  for (const k of Object.keys(savedEnv)) {
    delete process.env[k];
  }
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
});

function makeContext(): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "Your task",
    recentHistory: [],
    workingDir: "/tmp",
  };
}

function makeResult(partial: Partial<AgentResult>): AgentResult {
  return { content: "", success: true, ...partial };
}

describe("detectNonInteractiveMode", () => {
  it("returns true for WOTANN_NON_INTERACTIVE=1", () => {
    process.env["WOTANN_NON_INTERACTIVE"] = "1";
    expect(detectNonInteractiveMode()).toBe(true);
  });

  it("returns true for CI=true", () => {
    process.env["CI"] = "true";
    expect(detectNonInteractiveMode()).toBe(true);
  });

  it("returns true for GITHUB_ACTIONS=true", () => {
    process.env["GITHUB_ACTIONS"] = "true";
    expect(detectNonInteractiveMode()).toBe(true);
  });

  it("returns true for TERMINALBENCH=1", () => {
    process.env["TERMINALBENCH"] = "1";
    expect(detectNonInteractiveMode()).toBe(true);
  });

  it("returns true when stdout is not a TTY", () => {
    // In test runner, process.stdout.isTTY is typically false/undefined.
    // We rely on the natural test environment for this check.
    const expected = !process.stdout.isTTY;
    expect(detectNonInteractiveMode()).toBe(expected);
  });
});

describe("detectClarificationQuestions", () => {
  it("matches 'would you like'", () => {
    const r = detectClarificationQuestions("Would you like me to refactor?");
    expect(r.detected).toBe(true);
    expect(r.patterns.length).toBeGreaterThan(0);
  });

  it("matches 'shall I'", () => {
    const r = detectClarificationQuestions("Shall I proceed?");
    expect(r.detected).toBe(true);
  });

  it("matches 'could you clarify'", () => {
    const r = detectClarificationQuestions("Could you clarify what you mean?");
    expect(r.detected).toBe(true);
  });

  it("matches 'before I proceed'", () => {
    const r = detectClarificationQuestions("Before I proceed, let me ask...");
    expect(r.detected).toBe(true);
  });

  it("does not match a plain statement", () => {
    const r = detectClarificationQuestions("I refactored the auth module.");
    expect(r.detected).toBe(false);
  });

  it("does not match a question that isn't asking for clarification", () => {
    const r = detectClarificationQuestions("Is this the file?");
    expect(r.detected).toBe(false);
  });
});

describe("NonInteractiveMiddleware - class", () => {
  it("constructor with forceNonInteractive=true ignores env", () => {
    const mw = new NonInteractiveMiddleware(true);
    expect(mw.isActive()).toBe(true);
  });

  it("constructor with forceNonInteractive=false ignores env", () => {
    process.env["CI"] = "true";
    const mw = new NonInteractiveMiddleware(false);
    expect(mw.isActive()).toBe(false);
  });

  it("setNonInteractive flips the state", () => {
    const mw = new NonInteractiveMiddleware(false);
    mw.setNonInteractive(true);
    expect(mw.isActive()).toBe(true);
  });

  it("getState returns shape with suppressedCount + isNonInteractive", () => {
    const mw = new NonInteractiveMiddleware(true);
    const state = mw.getState();
    expect(state.isNonInteractive).toBe(true);
    expect(state.suppressedCount).toBe(0);
    expect(state.lastSuppressedTurn).toBe(0);
  });

  it("reset() clears counters", () => {
    const mw = new NonInteractiveMiddleware(true);
    mw.reset();
    expect(mw.getState().suppressedCount).toBe(0);
  });
});

describe("createNonInteractiveMiddleware - before hook", () => {
  it("appends the NON_INTERACTIVE_DIRECTIVE when active", async () => {
    const mw = new NonInteractiveMiddleware(true);
    const adapter = createNonInteractiveMiddleware(mw);
    const ctx = await adapter.before!(makeContext());
    expect(ctx.userMessage).toContain("NON-INTERACTIVE MODE ACTIVE");
    expect(ctx.needsClarification).toBe(false);
    expect(ctx.ambiguityScore).toBe(0);
  });

  it("is a no-op when inactive (no directive appended)", async () => {
    const mw = new NonInteractiveMiddleware(false);
    const adapter = createNonInteractiveMiddleware(mw);
    const ctx = await adapter.before!(makeContext());
    expect(ctx.userMessage).not.toContain("NON-INTERACTIVE MODE ACTIVE");
  });
});

describe("createNonInteractiveMiddleware - after hook", () => {
  it("adds followUp when clarification is detected", async () => {
    const mw = new NonInteractiveMiddleware(true);
    const adapter = createNonInteractiveMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({ content: "Would you like me to proceed?" }),
    );
    expect(result.followUp).toContain("SUPPRESSION");
  });

  it("does not add followUp when no clarification", async () => {
    const mw = new NonInteractiveMiddleware(true);
    const adapter = createNonInteractiveMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({ content: "I made the change." }),
    );
    expect(result.followUp).toBeUndefined();
  });

  it("after-hook is no-op when inactive", async () => {
    const mw = new NonInteractiveMiddleware(false);
    const adapter = createNonInteractiveMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({ content: "Would you like me to proceed?" }),
    );
    expect(result.followUp).toBeUndefined();
  });
});

describe("createNonInteractiveMiddleware - adapter metadata", () => {
  it("has name='NonInteractive' and order=19", () => {
    const mw = new NonInteractiveMiddleware(false);
    const adapter = createNonInteractiveMiddleware(mw);
    expect(adapter.name).toBe("NonInteractive");
    expect(adapter.order).toBe(19);
  });
});
