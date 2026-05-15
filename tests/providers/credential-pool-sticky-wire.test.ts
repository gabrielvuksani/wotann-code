/**
 * Sticky-rotation wire integration tests for {@link CredentialPool}.
 *
 * These tests prove the Option-B integration:
 *   - When the gate is OFF, behaviour matches pre-wire exactly.
 *   - When the gate is ON, sticky-rotation keeps the same credential for
 *     N consecutive calls, then advances.
 *   - Force-rotate fires on auth / 429 so we never burn the sticky budget
 *     on a known-bad credential.
 *
 * Test isolation: every test builds a fresh `CredentialPool` so the
 * sticky-rotation wire is fresh. We mutate `process.env.WOTANN_STICKY_ROTATION`
 * inside tests and reset it in `afterEach` — the env-gate helper reads
 * `process.env` at call-time (NOT at module load), so this is safe.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { CredentialPool } from "../../src/providers/credential-pool.js";
import { AccountPool } from "../../src/providers/account-pool.js";
import {
  isStickyRotationEnabled,
  StickyRotationWire,
} from "../../src/providers/sticky-rotation-wire.js";

function buildAnthropicPool(opts?: { keys?: number; forceEnabled?: boolean; stickyLimit?: number }) {
  const accountPool = new AccountPool();
  const keys = opts?.keys ?? 3;
  for (let i = 1; i <= keys; i++) {
    accountPool.addAccount({
      id: `key-${i}`,
      provider: "anthropic",
      token: `sk-ant-test-${i}`,
      type: "api-key",
      priority: i,
    });
  }
  return new CredentialPool(
    accountPool,
    { rotationStrategy: "fill_first" },
    {
      forceEnabled: opts?.forceEnabled,
      ...(opts?.stickyLimit !== undefined ? { stickyLimit: opts.stickyLimit } : {}),
    },
  );
}

describe("CredentialPool — sticky-rotation wire integration", () => {
  // Snapshot env before each case; restore afterwards so tests don't
  // leak `WOTANN_STICKY_ROTATION` into one another.
  let envSnapshot: string | undefined;
  beforeEach(() => {
    envSnapshot = process.env["WOTANN_STICKY_ROTATION"];
    delete process.env["WOTANN_STICKY_ROTATION"];
  });
  afterEach(() => {
    if (envSnapshot === undefined) {
      delete process.env["WOTANN_STICKY_ROTATION"];
    } else {
      process.env["WOTANN_STICKY_ROTATION"] = envSnapshot;
    }
  });

  it("sticky reuse: same credential returned for stickyLimit consecutive calls", () => {
    // forceEnabled bypasses the env gate so this test is hermetic.
    const pool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 5 });

    // Anthropic pool has 3 keys priority 1..3. Sticky should pin to the
    // first (key-1) for 5 calls — that's the cache-locality win.
    const sequence: string[] = [];
    for (let i = 0; i < 5; i++) {
      const cred = pool.getCredential("anthropic");
      expect(cred).not.toBeNull();
      sequence.push(cred!.id);
    }
    expect(sequence).toEqual(["key-1", "key-1", "key-1", "key-1", "key-1"]);
  });

  it("rotation advances on the (stickyLimit+1)-th call", () => {
    const pool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 3 });

    // Calls 1..3 — same key. Call 4 advances to key-2.
    expect(pool.getCredential("anthropic")!.id).toBe("key-1");
    expect(pool.getCredential("anthropic")!.id).toBe("key-1");
    expect(pool.getCredential("anthropic")!.id).toBe("key-1");
    expect(pool.getCredential("anthropic")!.id).toBe("key-2");
  });

  it("feature gate OFF: behaviour matches pre-wire (no sticky reuse signal)", () => {
    // Env gate not set, no forceEnabled — wire must be inert.
    const pool = buildAnthropicPool({ keys: 3 });
    expect(pool.getStickyWire().isActive()).toBe(false);

    // fill_first strategy hands back key-1 every time (it's the first
    // healthy credential in priority order). This is the pre-wire path.
    // Crucially: we verify by inspecting that the sticky wire's stats
    // for "anthropic" remain null — no rotator was ever built.
    for (let i = 0; i < 7; i++) {
      pool.getCredential("anthropic");
    }
    expect(pool.getStickyWire().stats("anthropic")).toBeNull();
  });

  it("force-rotate fires when recordAuthFailure is called", () => {
    const pool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 5 });

    // First call — pins sticky to key-1.
    const first = pool.getCredential("anthropic");
    expect(first!.id).toBe("key-1");

    // Auth failure — sticky should advance off key-1. The pool also
    // rate-limits key-1 (5-minute backoff) so the strategy switch would
    // skip it anyway, but the assertion that matters is: sticky's
    // current rotator slot advanced past key-1, NOT that the next call
    // happens to return key-2 (which the strategy switch would do too).
    pool.recordAuthFailure("key-1", "anthropic");
    const stickyStats = pool.getStickyWire().stats("anthropic");
    expect(stickyStats).not.toBeNull();
    // After forceRotate the rotation counter must have incremented by
    // at least 1 — proves forceRotate fired.
    expect(stickyStats!.rotationCount).toBeGreaterThanOrEqual(1);
  });

  it("force-rotate fires when markExhaustedAndRotate is called with 429", () => {
    const pool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 5 });

    // Pin sticky to key-1.
    pool.getCredential("anthropic");
    const beforeCount = pool.getStickyWire().stats("anthropic")!.rotationCount;

    // Mark exhausted with 429 (rate-limit). Sticky must forceRotate.
    pool.markExhaustedAndRotate({
      keyId: "key-1",
      provider: "anthropic",
      statusCode: 429,
    });
    const afterCount = pool.getStickyWire().stats("anthropic")!.rotationCount;
    expect(afterCount).toBeGreaterThan(beforeCount);
  });

  it("force-rotate also fires on 402 (billing) and 503 (unknown)", () => {
    // 402: billing failure — sticky must advance.
    const billingPool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 5 });
    billingPool.getCredential("anthropic"); // pin to key-1
    const billingBefore = billingPool.getStickyWire().stats("anthropic")!.rotationCount;
    billingPool.markExhaustedAndRotate({
      keyId: "key-1",
      provider: "anthropic",
      statusCode: 402,
    });
    expect(
      billingPool.getStickyWire().stats("anthropic")!.rotationCount,
    ).toBeGreaterThan(billingBefore);

    // 503: unknown server error — sticky must also advance (default
    // 5-minute cooldown path).
    const unknownPool = buildAnthropicPool({ keys: 3, forceEnabled: true, stickyLimit: 5 });
    unknownPool.getCredential("anthropic");
    const unknownBefore = unknownPool.getStickyWire().stats("anthropic")!.rotationCount;
    unknownPool.markExhaustedAndRotate({
      keyId: "key-1",
      provider: "anthropic",
      statusCode: 503,
    });
    expect(
      unknownPool.getStickyWire().stats("anthropic")!.rotationCount,
    ).toBeGreaterThan(unknownBefore);
  });

  it("empty pool: getCredential returns null even when sticky is active", () => {
    // Build a pool with NO accounts for anthropic. Sticky must not
    // synthesise a credential out of nothing — `null` is the correct
    // honest failure (Quality Bar #6).
    const accountPool = new AccountPool();
    const pool = new CredentialPool(
      accountPool,
      { rotationStrategy: "fill_first" },
      { forceEnabled: true, stickyLimit: 5 },
    );
    expect(pool.getCredential("anthropic")).toBeNull();
    // No rotator should have been built — there were no candidates.
    expect(pool.getStickyWire().stats("anthropic")).toBeNull();
  });

  it("WOTANN_STICKY_ROTATION env var enables the wire without forceEnabled", () => {
    // Set env directly; the helper reads at call-time so this works.
    process.env["WOTANN_STICKY_ROTATION"] = "1";
    expect(isStickyRotationEnabled()).toBe(true);

    // Build a pool WITHOUT forceEnabled — env alone must engage sticky.
    const accountPool = new AccountPool();
    accountPool.addAccount({
      id: "key-1",
      provider: "anthropic",
      token: "sk-ant-test-1",
      type: "api-key",
      priority: 1,
    });
    accountPool.addAccount({
      id: "key-2",
      provider: "anthropic",
      token: "sk-ant-test-2",
      type: "api-key",
      priority: 2,
    });
    const pool = new CredentialPool(accountPool, { rotationStrategy: "fill_first" });
    expect(pool.getStickyWire().isActive()).toBe(true);

    // The wire must engage and build a rotator on first consult.
    pool.getCredential("anthropic");
    expect(pool.getStickyWire().stats("anthropic")).not.toBeNull();
  });

  it("env values: '1', 'true', 'TRUE' all enable; anything else disables", () => {
    process.env["WOTANN_STICKY_ROTATION"] = "1";
    expect(isStickyRotationEnabled()).toBe(true);

    process.env["WOTANN_STICKY_ROTATION"] = "true";
    expect(isStickyRotationEnabled()).toBe(true);

    process.env["WOTANN_STICKY_ROTATION"] = "TRUE";
    expect(isStickyRotationEnabled()).toBe(true);

    process.env["WOTANN_STICKY_ROTATION"] = "0";
    expect(isStickyRotationEnabled()).toBe(false);

    process.env["WOTANN_STICKY_ROTATION"] = "false";
    expect(isStickyRotationEnabled()).toBe(false);

    process.env["WOTANN_STICKY_ROTATION"] = "";
    expect(isStickyRotationEnabled()).toBe(false);

    delete process.env["WOTANN_STICKY_ROTATION"];
    expect(isStickyRotationEnabled()).toBe(false);
  });

  it("backward compat: with gate OFF, recordAuthFailure still rotates via existing strategy path", () => {
    // Pre-wire behaviour: auth-failure rotates to the next non-blacklisted
    // key. Sticky must NOT interfere when the gate is off.
    const pool = buildAnthropicPool({ keys: 3 }); // no forceEnabled
    expect(pool.getStickyWire().isActive()).toBe(false);

    const first = pool.getCredential("anthropic")!;
    expect(first.id).toBe("key-1");

    const next = pool.recordAuthFailure(first.id, "anthropic");
    // key-1 is rate-limited (5-min) so next call goes to key-2 — exactly
    // the pre-wire behaviour.
    expect(next).not.toBeNull();
    expect(next!.id).toBe("key-2");

    // Sticky never built a rotator — confirms the pool path was
    // entirely the strategy switch.
    expect(pool.getStickyWire().stats("anthropic")).toBeNull();
  });

  it("sticky skips a blacklisted credential mid-rotation (no-id vote falls through)", () => {
    // Build a pool with sticky ON. After the wire pins to key-1, manually
    // record enough auth failures to blacklist it. The wire's next consult
    // should NOT return key-1 (because the strategy filter excludes it);
    // the pool falls through to the strategy switch and returns key-2.
    const pool = new CredentialPool(
      undefined,
      { rotationStrategy: "fill_first", maxAuthFailures: 2 },
      { forceEnabled: true, stickyLimit: 10 },
    );
    const accountPool = pool.getPool();
    accountPool.addAccount({
      id: "key-1",
      provider: "anthropic",
      token: "sk-ant-1",
      type: "api-key",
      priority: 1,
    });
    accountPool.addAccount({
      id: "key-2",
      provider: "anthropic",
      token: "sk-ant-2",
      type: "api-key",
      priority: 2,
    });

    // Pin sticky to key-1.
    expect(pool.getCredential("anthropic")!.id).toBe("key-1");

    // Blacklist key-1 — 2 auth failures (maxAuthFailures: 2). Each call
    // also rate-limits and forceRotates the sticky wire, but the more
    // important effect is the blacklist flag in keyUsage.
    pool.recordAuthFailure("key-1", "anthropic");
    pool.recordAuthFailure("key-1", "anthropic");
    expect(pool.getStats("anthropic").blacklistedKeys).toBe(1);

    // Next call must return key-2 — the wire would have voted to reuse
    // (or had already advanced via forceRotate) but the candidate
    // filter excludes key-1 so the wire either gets `no-id` or
    // advances; either way the pool returns key-2.
    const after = pool.getCredential("anthropic");
    expect(after).not.toBeNull();
    expect(after!.id).toBe("key-2");
  });

  it("StickyRotationWire alone (unit): gate off short-circuits to 'advance'", () => {
    // Direct unit test for the wire to lock in the contract used by
    // the CredentialPool integration. forceEnabled OFF + env unset ->
    // every consult returns `advance`.
    const wire = new StickyRotationWire();
    expect(wire.isActive()).toBe(false);
    expect(wire.consult("anthropic", ["a", "b"])).toEqual({ kind: "advance" });
    expect(wire.stats("anthropic")).toBeNull();
  });

  it("StickyRotationWire alone (unit): reset clears rotator state", () => {
    const wire = new StickyRotationWire({ forceEnabled: true, stickyLimit: 3 });
    wire.consult("anthropic", ["a", "b", "c"]);
    expect(wire.stats("anthropic")).not.toBeNull();
    wire.reset("anthropic");
    expect(wire.stats("anthropic")).toBeNull();

    // Reset all
    wire.consult("anthropic", ["a", "b"]);
    wire.consult("openai", ["x", "y"]);
    wire.reset();
    expect(wire.stats("anthropic")).toBeNull();
    expect(wire.stats("openai")).toBeNull();
  });
});
