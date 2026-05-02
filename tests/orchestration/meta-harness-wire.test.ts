/**
 * Round-63 wire test — Meta-Harness orphan rescue.
 *
 * Covers the contract that turns meta-harness from a 716-LOC orphan into
 * a programmatically-reachable public API (WOTANN quality bar #14 — real
 * wiring, not just a deep-path import nobody calls):
 *
 *  - factory and pure-function entrypoints are reachable through `wotann/lib`
 *    (i.e. `src/lib.ts` re-exports), NOT only through the deep
 *    `src/orchestration/meta-harness.js` path
 *  - the renamed `decideMetaHarnessStrategy` alias points at the same pure
 *    function (no accidental shadowing)
 *  - public types are usable as type-arguments without TS errors
 *  - happy path: reasonable inputs produce a strategy + score
 *  - error path: contradictory preferences surface as ok:false
 *  - factory returns fresh instances (per-caller isolation, QB #7)
 *
 * Existing src/orchestration/meta-harness.test.ts already exhaustively
 * tests the policy itself; this file's job is purely to lock in the
 * lib.ts public-API surface so a future refactor that drops an export
 * here breaks the build instead of silently un-orphaning the module
 * again.
 */

import { describe, it, expect } from "vitest";
import {
  createMetaHarness,
  decideMetaHarnessStrategy,
  type MetaHarness,
  type MetaHarnessInputs,
  type MetaHarnessDecision,
  type MetaHarnessSuccess,
  type MetaHarnessFailure,
  type MetaHarnessStrategy,
  type MetaHarnessTaskComplexity,
  type MetaHarnessProviderAvailability,
  type MetaHarnessBudgetSnapshot,
  type MetaHarnessComplexitySignals,
  type MetaHarnessOverrides,
  type MetaHarnessPreferences,
} from "../../src/lib.js";

// Cross-import the deep path too, so we can assert the lib.ts re-export
// is referencing the same function object (catches an accidental
// duplicate-symbol regression where lib.ts ends up exporting a stale
// shim).
import { decide as decideDeep } from "../../src/orchestration/meta-harness.js";

// ── Fixtures ──────────────────────────────────────────────

function bothAvailable(): MetaHarnessProviderAvailability {
  return {
    cloudOffloadAvailable: true,
    liveAdapters: ["fly-sprites"],
    localAvailable: true,
  };
}

function unlimitedBudget(): MetaHarnessBudgetSnapshot {
  return { spentUsd: 0, capUsd: Infinity };
}

function smallTaskInputs(): MetaHarnessInputs {
  const complexity: MetaHarnessComplexitySignals = {
    estimatedTokens: 4_000,
    expectedFilesTouched: 2,
    phaseCount: 1,
  };
  return {
    complexity,
    availability: bothAvailable(),
    budget: unlimitedBudget(),
  };
}

function asSuccess(d: MetaHarnessDecision): MetaHarnessSuccess {
  if (!d.ok) {
    throw new Error(`expected ok:true, got failure: ${d.reason}`);
  }
  return d;
}

function asFailure(d: MetaHarnessDecision): MetaHarnessFailure {
  if (d.ok) {
    throw new Error(`expected ok:false, got success: ${d.strategy}`);
  }
  return d;
}

// ── Wire surface tests ───────────────────────────────────

describe("meta-harness wire — public API surface", () => {
  it("re-export points at the same pure function as the deep path", () => {
    // QB #14 (no false-claim wiring): if lib.ts ever ends up exporting a
    // stale shim or wrapper, this assertion breaks. Using `===` on the
    // function reference is the cheapest way to catch that.
    expect(decideMetaHarnessStrategy).toBe(decideDeep);
  });

  it("createMetaHarness factory is callable through lib.ts", () => {
    const harness: MetaHarness = createMetaHarness();
    // The factory returns an object with `decide`. Verify the shape so a
    // future refactor that flattens the API surface trips here.
    expect(typeof harness.decide).toBe("function");
  });

  it("public types are usable as type-arguments", () => {
    // This test is mainly compile-time: if any of the type re-exports
    // disappears, tsc fails. We add a runtime assertion just so vitest
    // counts it as a test.
    const inputs: MetaHarnessInputs = smallTaskInputs();
    const overrides: MetaHarnessOverrides = {};
    const prefs: MetaHarnessPreferences = { allowHybrid: true };
    expect(inputs.complexity.estimatedTokens).toBe(4_000);
    expect(overrides).toBeDefined();
    expect(prefs.allowHybrid).toBe(true);
  });
});

// ── Smoke tests — happy path ─────────────────────────────

describe("meta-harness wire — happy path", () => {
  it("small task → local strategy with bounded score", () => {
    const d = asSuccess(decideMetaHarnessStrategy(smallTaskInputs()));
    const strategy: MetaHarnessStrategy = d.strategy;
    const bucket: MetaHarnessTaskComplexity = d.complexity;
    expect(strategy).toBe("local");
    expect(bucket === "trivial" || bucket === "small").toBe(true);
    expect(d.score).toBeGreaterThanOrEqual(0);
    expect(d.score).toBeLessThanOrEqual(1);
    expect(d.estimatedCostUsd).toBe(0); // local is free in default cost model
    expect(d.reason.length).toBeGreaterThan(0);
  });

  it("createMetaHarness().decide produces the same shape as the free function", () => {
    // QB #7: factory must hand back a fresh closure per call. Verify both
    // closures decide identically for the same inputs (strategy + bucket
    // are deterministic for a fixed input).
    const harnessA = createMetaHarness();
    const harnessB = createMetaHarness();
    const inputs = smallTaskInputs();
    const a = asSuccess(harnessA.decide(inputs));
    const b = asSuccess(harnessB.decide(inputs));
    expect(a.strategy).toBe(b.strategy);
    expect(a.complexity).toBe(b.complexity);
    // Different objects, so identity must NOT collide.
    expect(harnessA).not.toBe(harnessB);
  });

  it("xlarge task with cloud available → cloud-offload preferred", () => {
    const d = asSuccess(
      decideMetaHarnessStrategy({
        complexity: { explicitBucket: "xlarge" },
        availability: bothAvailable(),
        budget: unlimitedBudget(),
      }),
    );
    expect(d.strategy).toBe("cloud-offload");
    expect(d.suggestedAdapter).toBe("fly-sprites");
  });
});

// ── Smoke tests — error path ─────────────────────────────

describe("meta-harness wire — error path", () => {
  it("contradictory preferences (preferLocal + forceCloud) → ok:false", () => {
    const d = asFailure(
      decideMetaHarnessStrategy({
        ...smallTaskInputs(),
        preferences: { preferLocal: true, forceCloud: true },
      }),
    );
    expect(d.reason).toContain("preferLocal");
    expect(d.reason).toContain("forceCloud");
  });

  it("missing budget snapshot → ok:false (input validation)", () => {
    const d = asFailure(
      decideMetaHarnessStrategy({
        complexity: { estimatedTokens: 1_000 },
        availability: bothAvailable(),
        // Cast through unknown so the test exercises the runtime guard
        // even though the public type forbids the missing field. This is
        // the QB #6 contract: bad shape returns a typed failure, never
        // throws.
      } as unknown as MetaHarnessInputs),
    );
    expect(d.reason).toMatch(/budget/i);
  });

  it("forceCloud=true but no cloud adapter → ok:false", () => {
    const d = asFailure(
      decideMetaHarnessStrategy({
        complexity: { estimatedTokens: 5_000 },
        availability: {
          cloudOffloadAvailable: false,
          liveAdapters: [],
          localAvailable: true,
        },
        budget: unlimitedBudget(),
        preferences: { forceCloud: true },
      }),
    );
    expect(d.reason).toContain("forceCloud");
  });
});
