/**
 * Tests for src/orchestration/leases.ts — TTL-based exclusive ownership.
 *
 * Clock-injection is used everywhere a TTL is in play so the tests are
 * deterministic and cannot flake on CI timing. Each test owns its own
 * registry via `createLeaseRegistry()` — no module-level state.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LeaseRegistry,
  createLeaseRegistry,
} from "../../src/orchestration/leases.js";

describe("LeaseRegistry — acquire / release", () => {
  let registry: LeaseRegistry;

  beforeEach(() => {
    registry = createLeaseRegistry();
  });

  afterEach(() => {
    registry.close();
  });

  it("acquire on a fresh resource returns a handle with a token + future expiry", () => {
    const lease = registry.acquire("write:plan.md", "agent-1", 5_000);
    expect(lease).not.toBeNull();
    expect(lease?.resource).toBe("write:plan.md");
    expect(lease?.owner).toBe("agent-1");
    expect(typeof lease?.token).toBe("string");
    expect(lease!.token.length).toBeGreaterThan(0);
    expect(lease!.expiresAt).toBeGreaterThan(lease!.acquiredAt);
  });

  it("returns frozen handles", () => {
    const lease = registry.acquire("r", "o", 1_000)!;
    expect(Object.isFrozen(lease)).toBe(true);
    expect(() => {
      (lease as unknown as { owner: string }).owner = "tamper";
    }).toThrow();
  });

  it("acquire on a held resource by a different owner returns null", () => {
    registry.acquire("r", "owner-A", 5_000);
    const second = registry.acquire("r", "owner-B", 5_000);
    expect(second).toBeNull();
  });

  it("acquire by the same owner is reentrant and issues a NEW token", () => {
    const first = registry.acquire("r", "owner-A", 5_000)!;
    const second = registry.acquire("r", "owner-A", 5_000)!;
    expect(second).not.toBeNull();
    expect(second.token).not.toBe(first.token);
    // Old token should now be stale (release fails)
    expect(registry.release("r", first.token)).toBe(false);
    expect(registry.release("r", second.token)).toBe(true);
  });

  it("release with the correct token frees the resource", () => {
    const lease = registry.acquire("r", "o", 5_000)!;
    expect(registry.release("r", lease.token)).toBe(true);
    // re-acquire by a different owner now succeeds
    expect(registry.acquire("r", "other", 5_000)).not.toBeNull();
  });

  it("release with the wrong token returns false and leaves the lease alone", () => {
    registry.acquire("r", "o", 5_000)!;
    expect(registry.release("r", "wrong-token")).toBe(false);
    expect(registry.inspect("r")?.owner).toBe("o");
  });

  it("release on an unheld resource returns false", () => {
    expect(registry.release("never-held", "any-token")).toBe(false);
  });
});

describe("LeaseRegistry — TTL & reaping", () => {
  it("expired lease is auto-released; a new owner can re-acquire", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now });
    const first = registry.acquire("r", "owner-A", 500)!;
    expect(first.expiresAt).toBe(1_500);
    now = 2_000; // past expiry
    const second = registry.acquire("r", "owner-B", 500);
    expect(second).not.toBeNull();
    expect(second?.owner).toBe("owner-B");
    // First owner's stale token cannot release
    expect(registry.release("r", first.token)).toBe(false);
    registry.close();
  });

  it("inspect returns null after expiry without anyone calling release", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now });
    registry.acquire("r", "o", 500);
    expect(registry.inspect("r")).not.toBeNull();
    now = 2_000;
    expect(registry.inspect("r")).toBeNull();
    registry.close();
  });

  it("size() and list() reap expired entries on access", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now });
    registry.acquire("a", "o", 100);
    registry.acquire("b", "o", 5_000);
    now = 1_200;
    expect(registry.size()).toBe(1);
    const list = registry.list();
    expect(list.map((l) => l.resource)).toEqual(["b"]);
    registry.close();
  });

  it("defaultTtlMs is used when ttlMs is omitted", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now, defaultTtlMs: 250 });
    const lease = registry.acquire("r", "o")!;
    expect(lease.expiresAt).toBe(1_250);
    registry.close();
  });
});

describe("LeaseRegistry — extend", () => {
  it("extend with the correct token pushes the expiry forward", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now });
    const lease = registry.acquire("r", "o", 500)!;
    now = 1_200;
    const extended = registry.extend("r", lease.token, 1_000)!;
    expect(extended).not.toBeNull();
    expect(extended.expiresAt).toBe(2_200);
    // Same token still usable on release
    expect(registry.release("r", lease.token)).toBe(true);
    registry.close();
  });

  it("extend with the wrong token returns null", () => {
    const registry = createLeaseRegistry();
    registry.acquire("r", "o", 500);
    expect(registry.extend("r", "wrong-token", 1_000)).toBeNull();
    registry.close();
  });

  it("extend on an expired lease returns null (cannot resurrect)", () => {
    let now = 1_000;
    const registry = createLeaseRegistry({ now: () => now });
    const lease = registry.acquire("r", "o", 500)!;
    now = 2_000;
    expect(registry.extend("r", lease.token, 1_000)).toBeNull();
    registry.close();
  });
});

describe("LeaseRegistry — validation & capacity", () => {
  let registry: LeaseRegistry;

  beforeEach(() => {
    registry = createLeaseRegistry();
  });

  afterEach(() => {
    registry.close();
  });

  it("rejects empty resource / owner / token strings", () => {
    expect(() => registry.acquire("", "o", 500)).toThrow(/resource/);
    expect(() => registry.acquire("r", "", 500)).toThrow(/owner/);
    expect(() => registry.release("", "tok")).toThrow(/resource/);
    expect(() => registry.release("r", "")).toThrow(/token/);
  });

  it("rejects non-positive / non-integer TTLs", () => {
    expect(() => registry.acquire("r", "o", 0)).toThrow(/ttlMs/);
    expect(() => registry.acquire("r", "o", -1)).toThrow(/ttlMs/);
    expect(() => registry.acquire("r", "o", 1.5)).toThrow(/ttlMs/);
  });

  it("maxResources caps the number of distinct leases", () => {
    const r = createLeaseRegistry({ maxResources: 2 });
    r.acquire("a", "o", 5_000);
    r.acquire("b", "o", 5_000);
    expect(() => r.acquire("c", "o", 5_000)).toThrow(/full/);
    r.close();
  });

  it("close() drops state and refuses further work", () => {
    registry.acquire("r", "o", 1_000);
    registry.close();
    registry.close(); // idempotent
    expect(() => registry.acquire("r", "o", 1_000)).toThrow(/closed/);
    expect(() => registry.inspect("r")).toThrow(/closed/);
    expect(() => registry.size()).toThrow(/closed/);
  });
});

describe("LeaseRegistry — list shape", () => {
  it("list returns leases sorted by resource ASC, all frozen", () => {
    const registry = createLeaseRegistry();
    registry.acquire("zeta", "o", 5_000);
    registry.acquire("alpha", "o", 5_000);
    registry.acquire("mu", "o", 5_000);
    const all = registry.list();
    expect(all.map((l) => l.resource)).toEqual(["alpha", "mu", "zeta"]);
    expect(Object.isFrozen(all)).toBe(true);
    expect(Object.isFrozen(all[0])).toBe(true);
    registry.close();
  });
});
