/**
 * Tests for src/middleware/pre-completion-checklist.ts.
 *
 * Coverage strategy:
 *   - detectCompletionClaim: matches "done"/"complete"/"fixed" variants
 *   - isTypecheckCommand + isTestCommand pattern detection
 *   - didCommandSucceed honors exit code; falls back to output patterns
 *   - PreCompletionChecklistMiddleware: recordFileModification tracks code files
 *   - tracks files with stubs (TODO/FIXME)
 *   - removing stubs from a re-write clears the file from filesWithStubs
 *   - recordTypecheckResult + recordTestResult update session state
 *   - runChecklist: passes when no code files modified
 *   - runChecklist: fails when files modified but no typecheck
 *   - runChecklist: fails when typecheck FAIL
 *   - formatForModel produces a structured message
 *   - reset() clears state
 *   - Pipeline adapter:
 *     - after-hook tracks Write/Edit + Bash typecheck/test
 *     - after-hook blocks completion claim with followUp
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  PreCompletionChecklistMiddleware,
  detectCompletionClaim,
  isTypecheckCommand,
  isTestCommand,
  didCommandSucceed,
  createPreCompletionMiddleware,
} from "../../src/middleware/pre-completion-checklist.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

function makeContext(): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "x",
    recentHistory: [],
    workingDir: "/tmp",
  };
}

function makeResult(partial: Partial<AgentResult>): AgentResult {
  return { content: "", success: true, ...partial };
}

describe("detectCompletionClaim", () => {
  it("matches 'task is done'", () => {
    expect(detectCompletionClaim("The task is done.")).toBe(true);
  });

  it("matches 'I'm finished'", () => {
    expect(detectCompletionClaim("I'm finished with everything.")).toBe(true);
  });

  it("matches 'successfully implemented'", () => {
    expect(detectCompletionClaim("I successfully implemented the feature.")).toBe(true);
  });

  it("matches 'fixed the issue'", () => {
    expect(detectCompletionClaim("Fixed the issue.")).toBe(true);
  });

  it("does not match progress updates", () => {
    expect(detectCompletionClaim("Currently working on step 2.")).toBe(false);
  });

  it("does not match negative phrasing", () => {
    expect(detectCompletionClaim("This is in progress.")).toBe(false);
  });
});

describe("isTypecheckCommand", () => {
  it("recognizes tsc --noEmit", () => {
    expect(isTypecheckCommand("npx tsc --noEmit")).toBe(true);
  });

  it("recognizes npm run typecheck", () => {
    expect(isTypecheckCommand("npm run typecheck")).toBe(true);
  });

  it("recognizes pyright + mypy", () => {
    expect(isTypecheckCommand("pyright src/")).toBe(true);
    expect(isTypecheckCommand("mypy src/")).toBe(true);
  });

  it("returns false for non-typecheck", () => {
    expect(isTypecheckCommand("npm test")).toBe(false);
  });
});

describe("isTestCommand", () => {
  it("recognizes vitest / jest / npm test / pytest / cargo test / go test", () => {
    expect(isTestCommand("vitest run")).toBe(true);
    expect(isTestCommand("jest")).toBe(true);
    expect(isTestCommand("npm test")).toBe(true);
    expect(isTestCommand("pytest")).toBe(true);
    expect(isTestCommand("cargo test")).toBe(true);
    expect(isTestCommand("go test ./...")).toBe(true);
  });

  it("returns false for non-test", () => {
    expect(isTestCommand("npm run build")).toBe(false);
  });
});

describe("didCommandSucceed", () => {
  it("honors exitCode=0 as success", () => {
    expect(didCommandSucceed("anything", 0)).toBe(true);
  });

  it("honors non-zero exitCode as failure", () => {
    expect(didCommandSucceed("anything", 1)).toBe(false);
  });

  it("returns false on TS errors in output", () => {
    expect(didCommandSucceed("src/foo.ts(10,5): ERROR TS2304: cannot find name")).toBe(false);
  });

  it("returns true on 'PASSED'", () => {
    expect(didCommandSucceed("All tests PASSED")).toBe(true);
  });

  it("defaults to true on ambiguous output", () => {
    expect(didCommandSucceed("Some output without clear signals")).toBe(true);
  });
});

describe("PreCompletionChecklistMiddleware - record + state", () => {
  let mw: PreCompletionChecklistMiddleware;

  beforeEach(() => {
    mw = new PreCompletionChecklistMiddleware();
  });

  it("recordFileModification tracks code files", () => {
    mw.recordFileModification("/foo.ts", "let x = 1");
    const state = mw.getSessionState();
    expect(state.modifiedFiles).toContain("/foo.ts");
    expect(state.hasModifiedFiles).toBe(true);
  });

  it("recordFileModification ignores non-code files", () => {
    mw.recordFileModification("/README.md", "# title");
    expect(mw.getSessionState().modifiedFiles.length).toBe(0);
  });

  it("tracks files with stub markers", () => {
    mw.recordFileModification("/foo.ts", "// TODO: implement this");
    expect(mw.getSessionState().filesWithStubs).toContain("/foo.ts");
  });

  it("removes from filesWithStubs when stubs are cleaned up", () => {
    mw.recordFileModification("/foo.ts", "// TODO: x");
    mw.recordFileModification("/foo.ts", "function x() {return 1}");
    expect(mw.getSessionState().filesWithStubs).not.toContain("/foo.ts");
  });

  it("recordTypecheckResult sets typecheckRan + typecheckPassed", () => {
    mw.recordTypecheckResult(true);
    const s = mw.getSessionState();
    expect(s.typecheckRan).toBe(true);
    expect(s.typecheckPassed).toBe(true);
  });

  it("recordTestResult sets testsRan + testsPassed", () => {
    mw.recordTestResult(false);
    const s = mw.getSessionState();
    expect(s.testsRan).toBe(true);
    expect(s.testsPassed).toBe(false);
  });
});

describe("PreCompletionChecklistMiddleware - runChecklist", () => {
  let mw: PreCompletionChecklistMiddleware;

  beforeEach(() => {
    mw = new PreCompletionChecklistMiddleware();
  });

  it("passes when no code files have been modified (vacuously)", () => {
    const r = mw.runChecklist();
    // git-diff is a warning that fails when no files modified; but checklist
    // pass requires only ERROR-severity items to pass. typecheck + tests +
    // no-stubs all pass when no modifications.
    expect(r.passed).toBe(true);
  });

  it("fails when files modified but typecheck not run", () => {
    mw.recordFileModification("/foo.ts", "let x");
    const r = mw.runChecklist();
    expect(r.passed).toBe(false);
    const typecheckItem = r.items.find((i) => i.name === "typecheck");
    expect(typecheckItem?.passed).toBe(false);
  });

  it("fails when typecheck FAILED", () => {
    mw.recordFileModification("/foo.ts", "let x");
    mw.recordTypecheckResult(false);
    mw.recordTestResult(true);
    const r = mw.runChecklist();
    expect(r.passed).toBe(false);
    expect(r.items.find((i) => i.name === "typecheck")?.passed).toBe(false);
  });

  it("fails when stubs remain in modified files", () => {
    mw.recordFileModification("/foo.ts", "// TODO: x");
    mw.recordTypecheckResult(true);
    mw.recordTestResult(true);
    const r = mw.runChecklist();
    expect(r.passed).toBe(false);
    expect(r.items.find((i) => i.name === "no-stubs")?.passed).toBe(false);
  });

  it("passes when modified + typecheck + tests + no stubs", () => {
    mw.recordFileModification("/foo.ts", "let x = 1");
    mw.recordTypecheckResult(true);
    mw.recordTestResult(true);
    const r = mw.runChecklist();
    expect(r.passed).toBe(true);
  });

  it("formatForModel includes PASS/FAIL markers", () => {
    mw.recordFileModification("/foo.ts", "let x");
    const r = mw.runChecklist();
    const out = mw.formatForModel(r);
    expect(out).toContain("FAIL");
  });
});

describe("PreCompletionChecklistMiddleware - reset", () => {
  it("clears all state", () => {
    const mw = new PreCompletionChecklistMiddleware();
    mw.recordFileModification("/foo.ts", "x");
    mw.recordTypecheckResult(false);
    mw.runChecklist();
    expect(mw.getBlockCount()).toBe(1);
    mw.reset();
    expect(mw.getSessionState().modifiedFiles.length).toBe(0);
    expect(mw.getBlockCount()).toBe(0);
  });
});

describe("createPreCompletionMiddleware adapter", () => {
  it("name='PreCompletionChecklist' and order=17", () => {
    const mw = new PreCompletionChecklistMiddleware();
    const adapter = createPreCompletionMiddleware(mw);
    expect(adapter.name).toBe("PreCompletionChecklist");
    expect(adapter.order).toBe(17);
  });

  it("after-hook tracks Write modifications", () => {
    const mw = new PreCompletionChecklistMiddleware();
    const adapter = createPreCompletionMiddleware(mw);
    adapter.after!(
      makeContext(),
      makeResult({ toolName: "Write", filePath: "/foo.ts", content: "let x" }),
    );
    expect(mw.getSessionState().modifiedFiles).toContain("/foo.ts");
  });

  it("after-hook tracks Bash typecheck result", () => {
    const mw = new PreCompletionChecklistMiddleware();
    const adapter = createPreCompletionMiddleware(mw);
    adapter.after!(
      makeContext(),
      makeResult({ toolName: "Bash", content: "npx tsc --noEmit", success: true }),
    );
    expect(mw.getSessionState().typecheckRan).toBe(true);
    expect(mw.getSessionState().typecheckPassed).toBe(true);
  });

  it("after-hook blocks completion claim with followUp injection", () => {
    const mw = new PreCompletionChecklistMiddleware();
    const adapter = createPreCompletionMiddleware(mw);
    // Modify a file but don't run checks
    adapter.after!(
      makeContext(),
      makeResult({ toolName: "Write", filePath: "/foo.ts", content: "let x" }),
    );
    // Claim completion
    const result = adapter.after!(
      makeContext(),
      makeResult({ content: "The task is done." }),
    );
    expect(result.success).toBe(false);
    expect(result.followUp).toContain("BLOCKED");
  });
});
