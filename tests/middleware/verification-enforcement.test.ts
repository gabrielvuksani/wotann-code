/**
 * Tests for src/middleware/verification-enforcement.ts.
 *
 * Coverage strategy:
 *   - isCodeFile detects each supported extension; rejects others
 *   - VerificationEnforcementMiddleware: trackToolResult records writes
 *   - trackToolResult records bash typecheck + test results
 *   - checkCompletion returns null when no completion claim
 *   - checkCompletion returns null when checklist passes
 *   - checkCompletion returns block message when checks fail
 *   - getState reflects all tracked surface
 *   - reset() clears state + the underlying checklist
 *   - Pipeline adapter (createVerificationEnforcementMiddleware) sets
 *     success=false and attaches followUp on block
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  VerificationEnforcementMiddleware,
  createVerificationEnforcementMiddleware,
  isCodeFile,
  containsStubMarkers,
} from "../../src/middleware/verification-enforcement.js";
import { PreCompletionChecklistMiddleware } from "../../src/middleware/pre-completion-checklist.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

function makeContext(): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "do something",
    recentHistory: [],
    workingDir: "/tmp/work",
  };
}

function makeResult(partial: Partial<AgentResult>): AgentResult {
  return {
    content: "",
    success: true,
    ...partial,
  };
}

describe("isCodeFile", () => {
  it("returns true for .ts, .tsx, .js, .py, .go, .rs", () => {
    expect(isCodeFile("/foo.ts")).toBe(true);
    expect(isCodeFile("/foo.tsx")).toBe(true);
    expect(isCodeFile("/foo.js")).toBe(true);
    expect(isCodeFile("/foo.py")).toBe(true);
    expect(isCodeFile("/foo.go")).toBe(true);
    expect(isCodeFile("/foo.rs")).toBe(true);
  });

  it("returns false for non-code extensions", () => {
    expect(isCodeFile("/README.md")).toBe(false);
    expect(isCodeFile("/data.json")).toBe(false);
    expect(isCodeFile("/image.png")).toBe(false);
  });
});

describe("containsStubMarkers (re-export)", () => {
  it("detects TODO comment", () => {
    expect(containsStubMarkers("// TODO: implement me")).toBe(true);
  });

  it("returns false on clean content", () => {
    expect(containsStubMarkers("function add(a,b){return a+b;}")).toBe(false);
  });
});

describe("VerificationEnforcementMiddleware - tracking", () => {
  let checklist: PreCompletionChecklistMiddleware;
  let mw: VerificationEnforcementMiddleware;

  beforeEach(() => {
    checklist = new PreCompletionChecklistMiddleware();
    mw = new VerificationEnforcementMiddleware(checklist);
  });

  it("trackToolResult records Write modifications", () => {
    mw.trackToolResult({
      toolName: "Write",
      filePath: "/foo.ts",
      content: "console.log('hi')",
      success: true,
    });
    const state = mw.getState();
    expect(state.modifiedFiles).toContain("/foo.ts");
  });

  it("trackToolResult records Edit modifications", () => {
    mw.trackToolResult({
      toolName: "Edit",
      filePath: "/bar.ts",
      content: "let x = 1",
      success: true,
    });
    const state = mw.getState();
    expect(state.modifiedFiles).toContain("/bar.ts");
  });

  it("trackToolResult records typecheck run via Bash", () => {
    mw.trackToolResult({
      toolName: "Bash",
      content: "npx tsc --noEmit",
      success: true,
    });
    const state = mw.getState();
    expect(state.typecheckRan).toBe(true);
    expect(state.typecheckPassed).toBe(true);
  });

  it("trackToolResult records test run via Bash", () => {
    mw.trackToolResult({
      toolName: "Bash",
      content: "vitest run",
      success: false,
    });
    const state = mw.getState();
    expect(state.testsRan).toBe(true);
    expect(state.testsPassed).toBe(false);
  });

  it("trackToolResult ignores Read", () => {
    mw.trackToolResult({
      toolName: "Read",
      filePath: "/foo.ts",
      content: "",
      success: true,
    });
    expect(mw.getState().modifiedFiles.length).toBe(0);
  });
});

describe("VerificationEnforcementMiddleware - checkCompletion", () => {
  let checklist: PreCompletionChecklistMiddleware;
  let mw: VerificationEnforcementMiddleware;

  beforeEach(() => {
    checklist = new PreCompletionChecklistMiddleware();
    mw = new VerificationEnforcementMiddleware(checklist);
  });

  it("returns null when no completion claim", () => {
    expect(mw.checkCompletion("Here is my progress so far.")).toBeNull();
  });

  it("returns null when no modifications happened (vacuously passes)", () => {
    // No files modified: pre-completion checklist passes
    expect(mw.checkCompletion("It's done!")).toBeNull();
  });

  it("returns block message when claim made after file change without tests/typecheck", () => {
    mw.trackToolResult({
      toolName: "Write",
      filePath: "/foo.ts",
      content: "x",
      success: true,
    });
    const block = mw.checkCompletion("Task is complete.");
    expect(block).not.toBeNull();
    expect(block!).toContain("BLOCKED");
    expect(mw.getState().completionBlockCount).toBe(1);
  });
});

describe("VerificationEnforcementMiddleware - reset", () => {
  it("reset() clears state and checklist", () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const mw = new VerificationEnforcementMiddleware(checklist);
    mw.trackToolResult({
      toolName: "Write",
      filePath: "/foo.ts",
      content: "x",
      success: true,
    });
    mw.checkCompletion("It's done.");
    expect(mw.getState().completionBlockCount).toBe(1);
    mw.reset();
    expect(mw.getState().completionBlockCount).toBe(0);
    expect(mw.getState().modifiedFiles.length).toBe(0);
  });
});

describe("createVerificationEnforcementMiddleware adapter", () => {
  it("returns a middleware with name='VerificationEnforcement' and order=21", () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const mw = new VerificationEnforcementMiddleware(checklist);
    const adapter = createVerificationEnforcementMiddleware(mw);
    expect(adapter.name).toBe("VerificationEnforcement");
    expect(adapter.order).toBe(21);
  });

  it("after-hook tracks Write tool result", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const mw = new VerificationEnforcementMiddleware(checklist);
    const adapter = createVerificationEnforcementMiddleware(mw);

    const result = await adapter.after!(
      makeContext(),
      makeResult({
        toolName: "Write",
        filePath: "/x.ts",
        content: "let y = 1",
      }),
    );
    expect(result.success).toBe(true);
    expect(mw.getState().modifiedFiles).toContain("/x.ts");
  });

  it("after-hook blocks completion claim with followUp", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const mw = new VerificationEnforcementMiddleware(checklist);
    const adapter = createVerificationEnforcementMiddleware(mw);

    // First, modify a file so the checklist has work to verify
    await adapter.after!(
      makeContext(),
      makeResult({
        toolName: "Write",
        filePath: "/x.ts",
        content: "let z = 1",
      }),
    );

    // Now claim completion — should be blocked
    const result = await adapter.after!(
      makeContext(),
      makeResult({
        toolName: undefined,
        content: "Task is complete.",
      }),
    );
    expect(result.success).toBe(false);
    expect(result.followUp).toContain("BLOCKED");
  });
});
