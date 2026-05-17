/**
 * Tests for Mem0Store (`src/memory/mem0-store.ts`).
 *
 * Coverage:
 *  1. Schema bootstrap + FTS5 trigger sync on insert.
 *  2. Insert + get round-trip preserves all fields (including frozen
 *     embedding / entities arrays).
 *  3. Re-inserting the same id throws — the ADD-only invariant means
 *     no overwrite; callers must use a fresh id.
 *  4. FTS5 search returns facts containing the query tokens.
 *  5. Honest validation — invalid id / text throws.
 */

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { Mem0Store, createMem0Store, type Mem0V3Fact } from "../../src/memory/mem0-store.js";

let tempDir: string;
let store: Mem0Store;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "mem0-store-test-"));
  store = new Mem0Store({ dbPath: join(tempDir, "mem0.db"), now: () => 1_700_000_000_000 });
});

afterEach(() => {
  store.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function fact(id: string, text: string, overrides: Partial<Mem0V3Fact> = {}): Mem0V3Fact {
  return {
    id,
    text,
    sourceTurn: 1,
    timestamp: 1_700_000_000_000,
    entities: ["Reykjavik"],
    ...overrides,
  };
}

describe("Mem0Store", () => {
  it("inserts a fact and retrieves it by id with frozen entities", () => {
    const written = store.insert(fact("f1", "User booked a flight to Reykjavik."));
    expect(Object.isFrozen(written)).toBe(true);
    expect(Object.isFrozen(written.entities)).toBe(true);

    const got = store.get("f1");
    expect(got).not.toBeNull();
    expect(got?.id).toBe("f1");
    expect(got?.text).toBe("User booked a flight to Reykjavik.");
    expect(got?.entities).toContain("Reykjavik");
    expect(Object.isFrozen(got)).toBe(true);
  });

  it("preserves optional embedding + bm25 in round-trip", () => {
    store.insert(
      fact("f-emb", "embedding test", {
        embedding: [0.1, 0.2, 0.3],
        bm25: 1.5,
      }),
    );
    const got = store.get("f-emb");
    expect(got?.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(got?.bm25).toBe(1.5);
    expect(Object.isFrozen(got?.embedding)).toBe(true);
  });

  it("ADD-only — re-inserting the same id throws (no overwrite)", () => {
    store.insert(fact("dup", "first"));
    expect(() => store.insert(fact("dup", "second"))).toThrow();
    // Original row still has the first text.
    expect(store.get("dup")?.text).toBe("first");
  });

  it("FTS5 search returns facts containing the query tokens", () => {
    store.insert(fact("a", "OAuth 2.0 was approved for the auth flow."));
    store.insert(fact("b", "Reykjavik flight booked successfully."));
    store.insert(fact("c", "Lunch ordered from the cafeteria."));
    const matches = store.searchFts("flight");
    const ids = matches.map((m) => m.id);
    expect(ids).toContain("b");
    expect(ids).not.toContain("c");
  });

  it("rejects invalid id, empty text, non-finite timestamp", () => {
    expect(() => store.insert(fact("", "x"))).toThrow();
    expect(() => store.insert(fact("ok", ""))).toThrow();
    expect(() =>
      store.insert(fact("ok2", "valid", { timestamp: Number.NaN })),
    ).toThrow();
  });

  it("count() reflects rows; list() returns frozen array", () => {
    expect(store.count()).toBe(0);
    store.insertMany([fact("x", "one"), fact("y", "two")]);
    expect(store.count()).toBe(2);
    const all = store.list();
    expect(all.length).toBe(2);
    expect(Object.isFrozen(all)).toBe(true);
  });

  it("createMem0Store factory returns a working store", () => {
    const s = createMem0Store({ dbPath: ":memory:" });
    s.insert(fact("z", "hello"));
    expect(s.get("z")?.text).toBe("hello");
    s.close();
  });
});
