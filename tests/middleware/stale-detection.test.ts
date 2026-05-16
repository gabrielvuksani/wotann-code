/**
 * Tests for src/middleware/stale-detection.ts.
 *
 * Coverage strategy:
 *   - recordRead + getTurnsSinceRead: fresh read returns 0 turns
 *   - advanceTurn increments turn counter
 *   - checkStaleness: returns null on fresh read
 *   - checkStaleness: returns warning above warnAfterTurns
 *   - checkStaleness: returns stale message above staleAfterTurns
 *   - checkStaleness: returns null when file was never read
 *   - recordWrite implicitly refreshes the file's read timestamp
 *   - LRU eviction triggers when maxTrackedFiles exceeded
 *   - getStaleFiles lists currently stale files
 *   - reset() clears state
 *   - Pipeline adapter:
 *     - before-hook advances turn
 *     - after-hook records Read + Write
 *     - after-hook attaches stale-warning followUp on stale Write
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  StaleDetectionMiddleware,
  createStaleDetectionMiddleware,
} from "../../src/middleware/stale-detection.js";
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

describe("StaleDetectionMiddleware - read tracking", () => {
  let mw: StaleDetectionMiddleware;

  beforeEach(() => {
    mw = new StaleDetectionMiddleware({
      warnAfterTurns: 3,
      staleAfterTurns: 6,
      maxTrackedFiles: 100,
    });
  });

  it("getTurnsSinceRead returns -1 for never-read file", () => {
    expect(mw.getTurnsSinceRead("/never.ts")).toBe(-1);
  });

  it("returns 0 turns immediately after recordRead", () => {
    mw.recordRead("/foo.ts");
    expect(mw.getTurnsSinceRead("/foo.ts")).toBe(0);
  });

  it("counter increases per advanceTurn", () => {
    mw.recordRead("/foo.ts");
    mw.advanceTurn();
    mw.advanceTurn();
    expect(mw.getTurnsSinceRead("/foo.ts")).toBe(2);
  });
});

describe("StaleDetectionMiddleware - checkStaleness", () => {
  let mw: StaleDetectionMiddleware;

  beforeEach(() => {
    mw = new StaleDetectionMiddleware({
      warnAfterTurns: 3,
      staleAfterTurns: 6,
      maxTrackedFiles: 100,
    });
  });

  it("returns null on fresh read", () => {
    mw.recordRead("/foo.ts");
    expect(mw.checkStaleness("/foo.ts")).toBeNull();
  });

  it("returns null on never-read file (handled elsewhere)", () => {
    expect(mw.checkStaleness("/never.ts")).toBeNull();
  });

  it("returns warning above warnAfterTurns", () => {
    mw.recordRead("/foo.ts");
    for (let i = 0; i < 4; i++) mw.advanceTurn();
    const warn = mw.checkStaleness("/foo.ts");
    expect(warn).not.toBeNull();
    expect(warn!).toContain("STALE READ");
  });

  it("returns strong warning above staleAfterTurns", () => {
    mw.recordRead("/foo.ts");
    for (let i = 0; i < 7; i++) mw.advanceTurn();
    const warn = mw.checkStaleness("/foo.ts");
    expect(warn).not.toBeNull();
    expect(warn!).toContain("STALE READ WARNING");
    expect(warn!).toContain("STRONGLY RECOMMENDED");
  });

  it("recordWrite refreshes the read timestamp (writing implies fresh state)", () => {
    mw.recordRead("/foo.ts");
    for (let i = 0; i < 7; i++) mw.advanceTurn();
    mw.recordWrite("/foo.ts");
    // Now the file is fresh again
    expect(mw.checkStaleness("/foo.ts")).toBeNull();
  });
});

describe("StaleDetectionMiddleware - LRU eviction", () => {
  it("evicts oldest when over maxTrackedFiles", () => {
    const mw = new StaleDetectionMiddleware({ maxTrackedFiles: 3 });
    mw.recordRead("/a.ts");
    mw.advanceTurn();
    mw.recordRead("/b.ts");
    mw.advanceTurn();
    mw.recordRead("/c.ts");
    mw.advanceTurn();
    // Tracking 3; next recordRead evicts /a.ts
    mw.recordRead("/d.ts");
    expect(mw.getTurnsSinceRead("/a.ts")).toBe(-1);
    expect(mw.getTurnsSinceRead("/d.ts")).toBe(0);
  });
});

describe("StaleDetectionMiddleware - state + stale list", () => {
  it("getStaleFiles returns files above warnAfterTurns", () => {
    const mw = new StaleDetectionMiddleware({
      warnAfterTurns: 2,
      staleAfterTurns: 5,
      maxTrackedFiles: 100,
    });
    mw.recordRead("/fresh.ts");
    mw.advanceTurn();
    mw.recordRead("/stale.ts");
    for (let i = 0; i < 3; i++) mw.advanceTurn();
    // /stale.ts: 3 turns old > 2; /fresh.ts: 3 turns old > 2 also
    const stale = mw.getStaleFiles();
    expect(stale).toContain("/fresh.ts");
    expect(stale).toContain("/stale.ts");
  });

  it("getState returns tracked file count + warnings counters", () => {
    const mw = new StaleDetectionMiddleware();
    mw.recordRead("/foo.ts");
    const s = mw.getState();
    expect(s.trackedFiles.length).toBe(1);
    expect(s.currentTurn).toBe(0);
  });

  it("reset() clears tracked files and warnings", () => {
    const mw = new StaleDetectionMiddleware();
    mw.recordRead("/foo.ts");
    mw.advanceTurn();
    mw.reset();
    expect(mw.getState().trackedFiles.length).toBe(0);
    expect(mw.getState().currentTurn).toBe(0);
  });
});

describe("createStaleDetectionMiddleware - pipeline adapter", () => {
  it("name='StaleDetection' and order=23", () => {
    const mw = new StaleDetectionMiddleware();
    const adapter = createStaleDetectionMiddleware(mw);
    expect(adapter.name).toBe("StaleDetection");
    expect(adapter.order).toBe(23);
  });

  it("before-hook advances turn", () => {
    const mw = new StaleDetectionMiddleware();
    const adapter = createStaleDetectionMiddleware(mw);
    adapter.before!(makeContext());
    adapter.before!(makeContext());
    expect(mw.getState().currentTurn).toBe(2);
  });

  it("after-hook records Read tool result", () => {
    const mw = new StaleDetectionMiddleware();
    const adapter = createStaleDetectionMiddleware(mw);
    adapter.after!(
      makeContext(),
      makeResult({ toolName: "Read", filePath: "/foo.ts" }),
    );
    expect(mw.getState().trackedFiles.length).toBe(1);
  });

  it("after-hook attaches stale-warning followUp on stale Write", () => {
    const mw = new StaleDetectionMiddleware({
      warnAfterTurns: 1,
      staleAfterTurns: 100,
      maxTrackedFiles: 100,
    });
    const adapter = createStaleDetectionMiddleware(mw);

    // Read /foo.ts
    adapter.after!(
      makeContext(),
      makeResult({ toolName: "Read", filePath: "/foo.ts" }),
    );
    // Advance enough turns to trigger warning
    adapter.before!(makeContext());
    adapter.before!(makeContext());
    // Edit /foo.ts -> stale warning expected
    const result = adapter.after!(
      makeContext(),
      makeResult({ toolName: "Edit", filePath: "/foo.ts" }),
    );
    expect(result.followUp).toContain("STALE READ");
  });

  it("after-hook is no-op for unrelated tools", () => {
    const mw = new StaleDetectionMiddleware();
    const adapter = createStaleDetectionMiddleware(mw);
    const result = adapter.after!(
      makeContext(),
      makeResult({ toolName: "Grep", content: "ok" }),
    );
    expect(result.followUp).toBeUndefined();
  });
});
