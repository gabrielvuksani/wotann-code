/**
 * Tests for `ComposerHistory` — the Hmbown/DeepSeek-TUI port.
 *
 * Covers:
 *   - add + getAll round-trip
 *   - Slash-commands are skipped
 *   - Whitespace-only entries are skipped
 *   - Consecutive duplicates are deduped
 *   - FIFO eviction at MAX_HISTORY_ENTRIES cap
 *   - previous() walks newest-to-oldest, clamps at oldest
 *   - next() walks oldest-to-newest, returns undefined past newest
 *   - reset() puts cursor at "just past newest"
 *   - Persistence: history survives a new ComposerHistory instance
 *   - Missing file loads empty
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

import {
  ComposerHistory,
  MAX_HISTORY_ENTRIES,
  loadEntries,
} from "../../src/tui/composer-history.js";

function mkHistoryPath(): { dir: string; file: string } {
  const dir = join(tmpdir(), `wotann-composer-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return { dir, file: join(dir, "composer-history.txt") };
}

describe("ComposerHistory — basic add / getAll", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    const p = mkHistoryPath();
    dir = p.dir;
    file = p.file;
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("adds entries and round-trips via getAll", () => {
    const h = new ComposerHistory(file);
    h.add("first");
    h.add("second");
    h.add("third");

    expect(h.getAll()).toEqual(["first", "second", "third"]);
  });

  it("skips slash-commands", () => {
    const h = new ComposerHistory(file);
    h.add("/help");
    h.add("real prompt");
    h.add("/cost");
    h.add("another real prompt");

    expect(h.getAll()).toEqual(["real prompt", "another real prompt"]);
  });

  it("skips empty and whitespace-only entries", () => {
    const h = new ComposerHistory(file);
    h.add("");
    h.add("   ");
    h.add("\n\t");
    h.add("real");

    expect(h.getAll()).toEqual(["real"]);
  });

  it("dedupes consecutive duplicates", () => {
    const h = new ComposerHistory(file);
    h.add("same");
    h.add("same");
    h.add("same");
    h.add("different");
    h.add("same");

    expect(h.getAll()).toEqual(["same", "different", "same"]);
  });
});

describe("ComposerHistory — FIFO eviction", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    const p = mkHistoryPath();
    dir = p.dir;
    file = p.file;
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("prunes oldest entries when exceeding MAX_HISTORY_ENTRIES", () => {
    const h = new ComposerHistory(file);
    const total = MAX_HISTORY_ENTRIES + 50;
    for (let i = 0; i < total; i++) {
      h.add(`entry ${i}`);
    }
    const all = h.getAll();
    expect(all.length).toBe(MAX_HISTORY_ENTRIES);
    // Newest survive; oldest 50 were evicted.
    expect(all[0]).toBe("entry 50");
    expect(all[all.length - 1]).toBe(`entry ${total - 1}`);
  });
});

describe("ComposerHistory — cursor (previous/next)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    const p = mkHistoryPath();
    dir = p.dir;
    file = p.file;
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("previous() walks newest-to-oldest then clamps at oldest", () => {
    const h = new ComposerHistory(file);
    h.add("a");
    h.add("b");
    h.add("c");

    expect(h.previous()).toBe("c");
    expect(h.previous()).toBe("b");
    expect(h.previous()).toBe("a");
    // Clamps at oldest, doesn't return undefined.
    expect(h.previous()).toBe("a");
    expect(h.previous()).toBe("a");
  });

  it("next() walks toward newest then returns undefined past it", () => {
    const h = new ComposerHistory(file);
    h.add("a");
    h.add("b");
    h.add("c");

    expect(h.previous()).toBe("c");
    expect(h.previous()).toBe("b");
    expect(h.previous()).toBe("a");
    // Walking forward from oldest:
    expect(h.next()).toBe("b");
    expect(h.next()).toBe("c");
    // One step past newest → undefined (composer should clear buffer).
    expect(h.next()).toBeUndefined();
  });

  it("returns undefined when empty", () => {
    const h = new ComposerHistory(file);
    expect(h.previous()).toBeUndefined();
    expect(h.next()).toBeUndefined();
  });

  it("add() resets the cursor so previous() returns the just-added entry", () => {
    const h = new ComposerHistory(file);
    h.add("first");
    h.add("second");
    expect(h.previous()).toBe("second");
    expect(h.previous()).toBe("first");

    // Now add a new entry — cursor should reset.
    h.add("third");
    expect(h.previous()).toBe("third");
  });

  it("reset() restores cursor to 'just past newest'", () => {
    const h = new ComposerHistory(file);
    h.add("a");
    h.add("b");
    expect(h.previous()).toBe("b");
    expect(h.previous()).toBe("a");

    h.reset();
    // After reset, next previous() returns the newest again.
    expect(h.previous()).toBe("b");
  });
});

describe("ComposerHistory — persistence", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    const p = mkHistoryPath();
    dir = p.dir;
    file = p.file;
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("survives across new ComposerHistory instances", () => {
    const h1 = new ComposerHistory(file);
    h1.add("alpha");
    h1.add("beta");
    h1.add("gamma");

    const h2 = new ComposerHistory(file);
    expect(h2.getAll()).toEqual(["alpha", "beta", "gamma"]);
    // And the cursor of h2 sits past the newest, so previous returns gamma.
    expect(h2.previous()).toBe("gamma");
  });

  it("returns empty when the history file is missing", () => {
    const missing = join(dir, "nonexistent-file.txt");
    expect(loadEntries(missing)).toEqual([]);
    const h = new ComposerHistory(missing);
    expect(h.getAll()).toEqual([]);
  });

  it("loads pre-existing file contents", () => {
    writeFileSync(file, "one\ntwo\nthree\n", "utf8");
    const h = new ComposerHistory(file);
    expect(h.getAll()).toEqual(["one", "two", "three"]);
  });
});
