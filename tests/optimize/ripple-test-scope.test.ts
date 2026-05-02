/**
 * Unit tests for selectRippleTests (compound-engineering ce-simplify-code port).
 *
 * Coverage:
 *   - Empty edits: no tests.
 *   - Direct hit: only the test covering the edited file.
 *   - 1-hop dependent: test covering A's parent runs.
 *   - Beyond hop limit (default 1) is excluded.
 *   - Saturation flag: zone hits hop cap and grew on last expansion.
 *   - Hop limit override (0 = direct only).
 *   - Sorted/dedup output.
 */

import { describe, expect, it } from "vitest";
import {
  selectRippleTests,
  RIPPLE_HOP_LIMIT,
  type ImportGraph,
  type TestCatalog,
} from "../../src/optimize/ripple-test-scope.js";

const graph = (entries: Array<readonly [string, readonly string[]]>): ImportGraph => ({
  edges: new Map(entries),
});

const catalog = (entries: Array<readonly [string, readonly string[]]>): TestCatalog => ({
  coverage: new Map(entries),
});

describe("selectRippleTests", () => {
  it("returns nothing for empty edits", () => {
    const r = selectRippleTests({
      editedFiles: [],
      graph: graph([]),
      tests: catalog([["t.test.ts", ["src/a.ts"]]]),
    });
    expect(r.tests).toEqual([]);
    expect(r.rippleZone).toEqual([]);
    expect(r.saturated).toBe(false);
  });

  it("picks a test that directly covers the edited file", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([]),
      tests: catalog([
        ["tests/a.test.ts", ["src/a.ts"]],
        ["tests/b.test.ts", ["src/b.ts"]],
      ]),
    });
    expect(r.tests).toEqual(["tests/a.test.ts"]);
  });

  it("picks tests of 1-hop dependents", () => {
    // a.ts is imported by b.ts; tests/b.test.ts covers b.ts.
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([["src/b.ts", ["src/a.ts"]]]),
      tests: catalog([["tests/b.test.ts", ["src/b.ts"]]]),
    });
    expect(r.tests).toEqual(["tests/b.test.ts"]);
    expect(r.rippleZone).toContain("src/b.ts");
  });

  it("does NOT include 2-hop dependents at default hop=1", () => {
    // a.ts -> b.ts -> c.ts. Editing a.ts should NOT pull in c's tests at hop=1.
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([
        ["src/b.ts", ["src/a.ts"]],
        ["src/c.ts", ["src/b.ts"]],
      ]),
      tests: catalog([
        ["tests/c.test.ts", ["src/c.ts"]],
        ["tests/b.test.ts", ["src/b.ts"]],
      ]),
    });
    expect(r.tests).toEqual(["tests/b.test.ts"]);
    expect(r.rippleZone).not.toContain("src/c.ts");
  });

  it("includes 2-hop dependents when maxHops=2", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([
        ["src/b.ts", ["src/a.ts"]],
        ["src/c.ts", ["src/b.ts"]],
      ]),
      tests: catalog([["tests/c.test.ts", ["src/c.ts"]]]),
      maxHops: 2,
    });
    expect(r.tests).toEqual(["tests/c.test.ts"]);
  });

  it("maxHops=0 means edited files only — no dependents", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([["src/b.ts", ["src/a.ts"]]]),
      tests: catalog([
        ["tests/b.test.ts", ["src/b.ts"]],
        ["tests/a.test.ts", ["src/a.ts"]],
      ]),
      maxHops: 0,
    });
    expect(r.tests).toEqual(["tests/a.test.ts"]);
  });

  it("sets saturated when zone grew on the last hop", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([["src/b.ts", ["src/a.ts"]]]),
      tests: catalog([]),
    });
    expect(r.saturated).toBe(true);
  });

  it("does not set saturated when no further dependents exist", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([]),
      tests: catalog([]),
    });
    expect(r.saturated).toBe(false);
  });

  it("dedupes when multiple edits share dependents", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts", "src/b.ts"],
      graph: graph([
        ["src/c.ts", ["src/a.ts", "src/b.ts"]],
      ]),
      tests: catalog([["tests/c.test.ts", ["src/c.ts"]]]),
    });
    expect(r.tests).toEqual(["tests/c.test.ts"]);
  });

  it("returns sorted tests for stable output", () => {
    const r = selectRippleTests({
      editedFiles: ["src/a.ts"],
      graph: graph([]),
      tests: catalog([
        ["tests/z.test.ts", ["src/a.ts"]],
        ["tests/a.test.ts", ["src/a.ts"]],
        ["tests/m.test.ts", ["src/a.ts"]],
      ]),
    });
    expect(r.tests).toEqual(["tests/a.test.ts", "tests/m.test.ts", "tests/z.test.ts"]);
  });

  it("exposes hop limit constant", () => {
    expect(RIPPLE_HOP_LIMIT).toBe(1);
  });
});
