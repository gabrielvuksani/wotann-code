import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HistoryDeduper,
  DEFAULT_WINDOW_SIZE,
  HISTORY_FILE_NAME,
} from "../../src/skills/history-deduper.js";

describe("history-deduper constants", () => {
  it("DEFAULT_WINDOW_SIZE matches the SOP intent (3 consecutive)", () => {
    expect(DEFAULT_WINDOW_SIZE).toBe(3);
  });

  it("HISTORY_FILE_NAME is the canonical loop-history.json", () => {
    expect(HISTORY_FILE_NAME).toBe("loop-history.json");
  });
});

describe("HistoryDeduper", () => {
  let tmp: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-deduper-test-"));
    originalHome = process.env["WOTANN_HOME"];
    process.env["WOTANN_HOME"] = tmp;
  });

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = originalHome;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  it("returns false when no history file exists", () => {
    const d = new HistoryDeduper();
    expect(d.hasRecentDuplicate("anything")).toBe(false);
  });

  it("does not flag a single recording as a duplicate", () => {
    const d = new HistoryDeduper();
    d.record("scan-repo");
    expect(d.hasRecentDuplicate("scan-repo", 3)).toBe(false);
  });

  it("flags 3 consecutive identical records as a duplicate (windowSize=3)", () => {
    const d = new HistoryDeduper();
    d.record("scan-repo");
    d.record("scan-repo");
    d.record("scan-repo");
    expect(d.hasRecentDuplicate("scan-repo", 3)).toBe(true);
  });

  it("does not flag when an unrelated task interrupts the streak", () => {
    const d = new HistoryDeduper();
    d.record("scan-repo");
    d.record("other-task");
    d.record("scan-repo");
    expect(d.hasRecentDuplicate("scan-repo", 3)).toBe(false);
  });

  it("persists entries to WOTANN_HOME/loop-history.json", () => {
    const d = new HistoryDeduper();
    d.record("foo");
    const file = join(tmp, HISTORY_FILE_NAME);
    expect(existsSync(file)).toBe(true);
  });

  it("loads existing entries from disk on instantiation", () => {
    const d = new HistoryDeduper();
    d.record("foo");
    d.record("foo");
    // A second instance should see the persisted state.
    const d2 = new HistoryDeduper();
    d2.record("foo");
    expect(d2.hasRecentDuplicate("foo", 3)).toBe(true);
  });

  it("recovers from corrupt JSON by treating history as empty", () => {
    const file = join(tmp, HISTORY_FILE_NAME);
    writeFileSync(file, "this is not json", { encoding: "utf-8" });
    const d = new HistoryDeduper();
    expect(d.hasRecentDuplicate("foo")).toBe(false);
    // recording should still work (rewrites file from scratch)
    d.record("foo");
    expect(existsSync(file)).toBe(true);
  });

  it("respects custom windowSize argument", () => {
    const d = new HistoryDeduper();
    d.record("a");
    d.record("a");
    expect(d.hasRecentDuplicate("a", 2)).toBe(true);
    expect(d.hasRecentDuplicate("a", 5)).toBe(false);
  });
});
