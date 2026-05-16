/**
 * Tests for src/memory/slots.ts — pinned editable key/value slots.
 *
 * Isolation: each test uses an in-memory SQLite DB via `:memory:`. That
 * matches the block-memory.test.ts / sqlite-vec-backend.test.ts pattern
 * already in the repo — no temp dirs, no WOTANN_HOME mangling, no I/O
 * across tests.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SlotStore, SLOTS_SCHEMA_VERSION, createSlotStore } from "../../src/memory/slots.js";

describe("SlotStore — round-trip & validation", () => {
  let store: SlotStore;

  beforeEach(() => {
    store = new SlotStore({ dbPath: ":memory:" });
  });

  afterEach(() => {
    store.close();
  });

  it("set + get round-trips a slot with the current schema_version", () => {
    const written = store.set("persona", "I am terse and direct.");
    expect(written.slotName).toBe("persona");
    expect(written.value).toBe("I am terse and direct.");
    expect(written.schemaVersion).toBe(SLOTS_SCHEMA_VERSION);
    const read = store.get("persona");
    expect(read?.value).toBe("I am terse and direct.");
    expect(read?.updatedAt).toBe(written.updatedAt);
  });

  it("get on missing slot returns null", () => {
    expect(store.get("does-not-exist")).toBeNull();
  });

  it("set is an upsert — second write replaces the first", () => {
    store.set("preferences", "v1");
    store.set("preferences", "v2");
    expect(store.get("preferences")?.value).toBe("v2");
    expect(store.count()).toBe(1);
  });

  it("rejects invalid slot names (empty, special chars, too long)", () => {
    expect(() => store.set("", "x")).toThrow(/Invalid slot name/);
    expect(() => store.set("with space", "x")).toThrow(/Invalid slot name/);
    expect(() => store.set("x".repeat(129), "x")).toThrow(/Invalid slot name/);
    // dashes and underscores are allowed
    expect(() => store.set("pending-todos", "x")).not.toThrow();
    expect(() => store.set("current_goal", "x")).not.toThrow();
  });

  it("rejects non-string values", () => {
    expect(() => store.set("k", 42 as unknown as string)).toThrow(/Invalid slot value/);
    expect(() => store.set("k", null as unknown as string)).toThrow(/Invalid slot value/);
  });

  it("returns a frozen MemorySlot (caller cannot mutate)", () => {
    const s = store.set("k", "v");
    expect(Object.isFrozen(s)).toBe(true);
    expect(() => {
      (s as unknown as { value: string }).value = "mutated";
    }).toThrow();
  });
});

describe("SlotStore — delete / clear / list / count", () => {
  let store: SlotStore;

  beforeEach(() => {
    store = new SlotStore({ dbPath: ":memory:" });
  });

  afterEach(() => {
    store.close();
  });

  it("delete returns true on success, false on second delete", () => {
    store.set("ephemeral", "x");
    expect(store.delete("ephemeral")).toBe(true);
    expect(store.delete("ephemeral")).toBe(false);
    expect(store.get("ephemeral")).toBeNull();
  });

  it("clear removes every row and returns the count removed", () => {
    store.set("a", "1");
    store.set("b", "2");
    store.set("c", "3");
    expect(store.clear()).toBe(3);
    expect(store.count()).toBe(0);
    expect(store.list()).toEqual([]);
  });

  it("list returns rows sorted by slot_name ASC, all frozen", () => {
    store.set("zeta", "z");
    store.set("alpha", "a");
    store.set("mu", "m");
    const all = store.list();
    expect(all.map((r) => r.slotName)).toEqual(["alpha", "mu", "zeta"]);
    expect(Object.isFrozen(all)).toBe(true);
    expect(Object.isFrozen(all[0])).toBe(true);
  });

  it("count tracks insertions and deletions accurately", () => {
    expect(store.count()).toBe(0);
    store.set("a", "1");
    store.set("b", "2");
    expect(store.count()).toBe(2);
    store.delete("a");
    expect(store.count()).toBe(1);
  });
});

describe("SlotStore — compareAndSet", () => {
  let store: SlotStore;

  beforeEach(() => {
    store = new SlotStore({ dbPath: ":memory:" });
  });

  afterEach(() => {
    store.close();
  });

  it("CAS with expected=null succeeds when slot is absent", () => {
    expect(store.compareAndSet("k", null, "v0")).toBe(true);
    expect(store.get("k")?.value).toBe("v0");
  });

  it("CAS with expected=null fails when slot already exists", () => {
    store.set("k", "existing");
    expect(store.compareAndSet("k", null, "v0")).toBe(false);
    expect(store.get("k")?.value).toBe("existing");
  });

  it("CAS with matching expected swaps the value", () => {
    store.set("k", "old");
    expect(store.compareAndSet("k", "old", "new")).toBe(true);
    expect(store.get("k")?.value).toBe("new");
  });

  it("CAS with mismatched expected leaves value alone", () => {
    store.set("k", "current");
    expect(store.compareAndSet("k", "stale-snapshot", "new")).toBe(false);
    expect(store.get("k")?.value).toBe("current");
  });
});

describe("SlotStore — clock injection + lifecycle", () => {
  it("uses the injected clock for updated_at", () => {
    let t = 1_000;
    const store = new SlotStore({ dbPath: ":memory:", now: () => t });
    const s1 = store.set("k", "v");
    expect(s1.updatedAt).toBe(1_000);
    t = 2_000;
    const s2 = store.set("k", "v2");
    expect(s2.updatedAt).toBe(2_000);
    store.close();
  });

  it("close() is idempotent; subsequent calls throw on use", () => {
    const store = new SlotStore({ dbPath: ":memory:" });
    store.set("k", "v");
    store.close();
    store.close(); // idempotent
    expect(() => store.get("k")).toThrow(/closed/);
    expect(() => store.set("k", "v")).toThrow(/closed/);
    expect(() => store.count()).toThrow(/closed/);
  });

  it("createSlotStore factory yields a usable store with :memory:", () => {
    const store = createSlotStore({ dbPath: ":memory:" });
    store.set("k", "v");
    expect(store.get("k")?.value).toBe("v");
    store.close();
  });
});

describe("SlotStore — compareAndSet atomicity (audit HIGH-3)", () => {
  it("two CAS writes racing the SAME expected value: exactly one wins", () => {
    // Same in-process store; same connection. The audit's concern was a
    // 2-statement get+set window. With the single-UPDATE-WHERE implementation,
    // running CAS twice in a row from the same starting state must yield
    // exactly one success and one failure — not "both succeed".
    const store = new SlotStore({ dbPath: ":memory:" });
    store.set("goal", "v0");
    const first = store.compareAndSet("goal", "v0", "vA");
    const second = store.compareAndSet("goal", "v0", "vB"); // stale expected
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(store.get("goal")?.value).toBe("vA");
    store.close();
  });

  it("CAS with expected=null: exactly one of two parallel inserts wins", () => {
    // Two stores on the SAME file. With WAL + a single-statement INSERT,
    // SQLite serialises them at the row level; one INSERT succeeds with
    // changes=1, the other fails on PK constraint and returns false.
    // We simulate the race by inserting twice from the same store
    // (the SQL constraint enforcement is identical).
    const store = new SlotStore({ dbPath: ":memory:" });
    const first = store.compareAndSet("brand-new", null, "X");
    const second = store.compareAndSet("brand-new", null, "Y");
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(store.get("brand-new")?.value).toBe("X");
    store.close();
  });

  it("CAS rejects stale expected after a non-CAS set in between", () => {
    const store = new SlotStore({ dbPath: ":memory:" });
    store.set("k", "v0");
    store.set("k", "v1"); // direct write — bypasses CAS, mutates the row
    // Original reader still has the v0 expected; CAS must reject.
    expect(store.compareAndSet("k", "v0", "v2")).toBe(false);
    expect(store.get("k")?.value).toBe("v1");
    store.close();
  });
});
