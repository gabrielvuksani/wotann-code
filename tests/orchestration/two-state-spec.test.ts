/**
 * Tests for the two-state spec primitive.
 *
 * Round-trip property is the central invariant: parsing a rendered
 * spec must produce the same shape (modulo whitespace).
 */

import { describe, it, expect } from "vitest";

import {
  EMPTY_SPEC,
  applyEdit,
  computeDeltas,
  parseSpec,
  recomputeDeltas,
  renderSpec,
  type TwoStateSpec,
} from "../../src/orchestration/two-state-spec.js";

describe("parseSpec / renderSpec", () => {
  it("parses a 3-section markdown into a TwoStateSpec", () => {
    const md = [
      "# Two-State Spec",
      "",
      "## Current State",
      "lines",
      "of state",
      "",
      "## Desired State",
      "new state",
      "",
      "## Deltas",
      "- add: brand-new line",
      "- remove: lines",
      "",
    ].join("\n");
    const spec = parseSpec(md);
    expect(spec.currentState).toContain("lines");
    expect(spec.desiredState).toBe("new state");
    expect(spec.deltas.length).toBe(2);
    expect(spec.deltas[0]).toEqual({ kind: "add", description: "brand-new line" });
  });

  it("returns EMPTY_SPEC's shape for empty markdown", () => {
    const spec = parseSpec("");
    expect(spec).toEqual(EMPTY_SPEC);
  });

  it("round-trips: parseSpec(renderSpec(spec)) == spec", () => {
    const spec: TwoStateSpec = {
      currentState: "alpha\nbeta",
      desiredState: "alpha\ngamma",
      deltas: [
        { kind: "remove", description: "beta" },
        { kind: "add", description: "gamma" },
      ],
    };
    const md = renderSpec(spec);
    const reparsed = parseSpec(md);
    expect(reparsed).toEqual(spec);
  });

  it("ignores unknown delta kinds", () => {
    const md = [
      "## Current State",
      "",
      "## Desired State",
      "",
      "## Deltas",
      "- bogus: not real",
      "- add: real one",
    ].join("\n");
    const spec = parseSpec(md);
    expect(spec.deltas.length).toBe(1);
    expect(spec.deltas[0]?.kind).toBe("add");
  });
});

describe("computeDeltas", () => {
  it("flags removed lines and added lines distinctly", () => {
    const deltas = computeDeltas("a\nb\nc", "a\nc\nd");
    const removeKinds = deltas.filter((d) => d.kind === "remove").map((d) => d.description);
    const addKinds = deltas.filter((d) => d.kind === "add").map((d) => d.description);
    expect(removeKinds).toEqual(["b"]);
    expect(addKinds).toEqual(["d"]);
  });

  it("returns empty when current == desired", () => {
    expect(computeDeltas("same\nlines", "same\nlines")).toEqual([]);
  });

  it("handles empty inputs", () => {
    expect(computeDeltas("", "new")).toEqual([{ kind: "add", description: "new" }]);
    expect(computeDeltas("old", "")).toEqual([{ kind: "remove", description: "old" }]);
  });
});

describe("applyEdit", () => {
  it("returns a new spec with deltas recomputed (immutable)", () => {
    const before = applyEdit(EMPTY_SPEC, { field: "currentState", value: "x" });
    const after = applyEdit(before, { field: "desiredState", value: "y" });
    expect(before).not.toBe(after);
    expect(before.currentState).toBe("x");
    expect(after.desiredState).toBe("y");
    // Deltas should reflect both states even though we set them
    // separately.
    expect(after.deltas.length).toBe(2);
  });

  it("does not mutate the input spec", () => {
    const original: TwoStateSpec = { currentState: "a", desiredState: "b", deltas: [] };
    const next = applyEdit(original, { field: "currentState", value: "z" });
    expect(original.currentState).toBe("a");
    expect(next.currentState).toBe("z");
  });
});

describe("recomputeDeltas", () => {
  it("rebuilds deltas from currentState + desiredState", () => {
    const stale: TwoStateSpec = {
      currentState: "alpha",
      desiredState: "beta",
      deltas: [],
    };
    const fresh = recomputeDeltas(stale);
    expect(fresh.deltas.length).toBe(2);
    expect(stale).not.toBe(fresh);
  });
});
