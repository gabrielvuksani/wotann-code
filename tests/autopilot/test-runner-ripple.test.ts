/**
 * Unit tests for the ripple-test-scope wire in the autopilot test runner.
 *
 * The autopilot "test runner" lives inside the completion-oracle's
 * `tests-pass` criterion. We test the exported `buildTestsPassCommand`
 * helper directly — it returns { command, metricLine } given a criterion
 * and oracle config, which is the pure decision logic we wired.
 *
 * Coverage:
 *  - Default (no ripple scope) → full vitest run, no metric line.
 *  - Opt-in via oracle-level useRippleScope → narrows args.
 *  - Opt-in via criterion-level config.useRippleScope → narrows args.
 *  - Criterion-level override beats oracle-level default.
 *  - Empty changed-files list → falls back to full suite (safety).
 *  - Saturated zone (zone grew on last hop) → falls back to full suite.
 *  - No matching tests → falls back to full suite (over-test, not under).
 *  - Metric line format: "ran X of Y tests (ripple-narrowed)".
 *  - onMetric callback receives the metric line.
 *  - Shell metacharacter sanitization: malformed test paths are dropped.
 */

import { describe, expect, it, vi } from "vitest";
import {
  buildTestsPassCommand,
  type OracleConfig,
  type RippleScopeContext,
} from "../../src/autopilot/completion-oracle.js";
import type { CompletionCriterion } from "../../src/autopilot/types.js";
import type {
  ImportGraph,
  TestCatalog,
} from "../../src/optimize/ripple-test-scope.js";

// ── helpers ──────────────────────────────────────────────

function graph(entries: Array<readonly [string, readonly string[]]>): ImportGraph {
  return { edges: new Map(entries) };
}

function catalog(entries: Array<readonly [string, readonly string[]]>): TestCatalog {
  return { coverage: new Map(entries) };
}

const TESTS_PASS: CompletionCriterion = {
  type: "tests-pass",
  weight: 4,
  required: true,
  description: "All tests must pass",
};

function oracle(extra: Partial<OracleConfig> = {}): OracleConfig {
  return {
    workingDir: "/tmp",
    threshold: 0.7,
    ...extra,
  };
}

// ── tests ────────────────────────────────────────────────

describe("buildTestsPassCommand", () => {
  it("returns full-suite vitest when no rippleScope is configured (default)", () => {
    const r = buildTestsPassCommand(TESTS_PASS, oracle());
    expect(r.command).toBe("npx vitest run --reporter=dot");
    expect(r.metricLine).toBeUndefined();
  });

  it("returns full-suite vitest when rippleScope is provided but neither opt-in is true", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([["tests/a.test.ts", ["src/a.ts"]]]),
    };
    const r = buildTestsPassCommand(TESTS_PASS, oracle({ rippleScope: ripple }));
    expect(r.command).toBe("npx vitest run --reporter=dot");
    expect(r.metricLine).toBeUndefined();
  });

  it("narrows args when oracle-level useRippleScope=true and ripple scope is supplied", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([
        ["tests/a.test.ts", ["src/a.ts"]],
        ["tests/b.test.ts", ["src/b.ts"]],
      ]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot tests/a.test.ts");
    expect(r.metricLine).toBe("ran 1 of 2 tests (ripple-narrowed)");
  });

  it("narrows args when criterion-level config.useRippleScope=true", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([["tests/a.test.ts", ["src/a.ts"]]]),
    };
    const criterion: CompletionCriterion = {
      ...TESTS_PASS,
      config: { useRippleScope: true },
    };
    const r = buildTestsPassCommand(criterion, oracle({ rippleScope: ripple }));
    expect(r.command).toBe("npx vitest run --reporter=dot tests/a.test.ts");
    expect(r.metricLine).toBe("ran 1 of 1 tests (ripple-narrowed)");
  });

  it("criterion-level config.useRippleScope=false beats oracle-level true (explicit override)", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([["tests/a.test.ts", ["src/a.ts"]]]),
    };
    const criterion: CompletionCriterion = {
      ...TESTS_PASS,
      config: { useRippleScope: false },
    };
    const r = buildTestsPassCommand(
      criterion,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    // Criterion override wins → fall back to full suite
    expect(r.command).toBe("npx vitest run --reporter=dot");
    expect(r.metricLine).toBeUndefined();
  });

  it("falls back to full suite when changedFiles is empty (safety)", () => {
    const ripple: RippleScopeContext = {
      changedFiles: [],
      graph: graph([]),
      allTests: catalog([["tests/a.test.ts", ["src/a.ts"]]]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot");
    expect(r.metricLine).toBeUndefined();
  });

  it("falls back to full suite when no tests match the ripple zone", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/lonely.ts"],
      graph: graph([]),
      allTests: catalog([["tests/other.test.ts", ["src/other.ts"]]]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot");
  });

  it("falls back to full suite when the ripple zone is saturated", () => {
    // src/a.ts has a dependent b.ts; at default hop=1, b.ts is at the hop
    // limit AND grew on the last expansion → saturated=true.
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([["src/b.ts", ["src/a.ts"]]]),
      allTests: catalog([["tests/b.test.ts", ["src/b.ts"]]]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot");
    expect(r.metricLine).toBeUndefined();
  });

  it("falls back to full suite when allTests is empty (no catalog)", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot");
  });

  it("metric line format is 'ran X of Y tests (ripple-narrowed)'", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts", "src/b.ts"],
      graph: graph([]),
      allTests: catalog([
        ["tests/a.test.ts", ["src/a.ts"]],
        ["tests/b.test.ts", ["src/b.ts"]],
        ["tests/c.test.ts", ["src/c.ts"]],
      ]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    // Both a.test and b.test match; c.test does not.
    expect(r.metricLine).toBe("ran 2 of 3 tests (ripple-narrowed)");
    expect(r.command).toContain("tests/a.test.ts");
    expect(r.command).toContain("tests/b.test.ts");
    expect(r.command).not.toContain("tests/c.test.ts");
  });

  it("drops test paths with shell metacharacters (defense in depth)", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([
        ["tests/a.test.ts", ["src/a.ts"]],
        ["tests/bad;rm -rf.test.ts", ["src/a.ts"]],
      ]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toContain("tests/a.test.ts");
    expect(r.command).not.toContain(";");
    expect(r.command).not.toContain("rm -rf");
  });

  it("falls back to full suite when ALL test paths are filtered out by sanitization", () => {
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([["tests/$(evil).test.ts", ["src/a.ts"]]]),
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot");
  });

  it("forwards maxHops override to selectRippleTests", () => {
    // a -> b -> c chain. At maxHops=3 (larger than actual depth=2), zone
    // expands to {a, b, c} on hop 0->1 (add b) and hop 1->2 (add c). On the
    // final hop (hop=2, since maxHops-1=2), no new dependents are added →
    // saturated stays false. Tests/c.test.ts then matches src/c.ts.
    //
    // This proves maxHops forwarding works: at default hop=1 only b would
    // be reachable, and tests/c would be missed.
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([
        ["src/b.ts", ["src/a.ts"]],
        ["src/c.ts", ["src/b.ts"]],
      ]),
      allTests: catalog([["tests/c.test.ts", ["src/c.ts"]]]),
      maxHops: 3,
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.command).toBe("npx vitest run --reporter=dot tests/c.test.ts");
    expect(r.metricLine).toBe("ran 1 of 1 tests (ripple-narrowed)");
  });
});

// ── onMetric callback wire (separate suite, since it's about side effects) ──

describe("buildTestsPassCommand — onMetric callback", () => {
  it("does NOT invoke onMetric directly (the caller invokes it from the switch case)", () => {
    // buildTestsPassCommand is pure; the metric callback is fired by
    // evaluateCompletion's switch case using metricLine. We verify the
    // metricLine is RETURNED so the caller has something to fire with.
    const onMetric = vi.fn();
    const ripple: RippleScopeContext = {
      changedFiles: ["src/a.ts"],
      graph: graph([]),
      allTests: catalog([["tests/a.test.ts", ["src/a.ts"]]]),
      onMetric,
    };
    const r = buildTestsPassCommand(
      TESTS_PASS,
      oracle({ rippleScope: ripple, useRippleScope: true }),
    );
    expect(r.metricLine).toBe("ran 1 of 1 tests (ripple-narrowed)");
    // The pure helper itself does not fire onMetric — that's the
    // switch case's job. We assert non-invocation here.
    expect(onMetric).not.toHaveBeenCalled();
  });
});
