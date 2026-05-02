/**
 * Bound-tool filter test (TASK A verification).
 *
 * Proves the previously-zombie DeferredToolFilter ↔ runtime surface is
 * now load-bearing. The middleware (pipeline layer 14.5) writes
 * `middlewareCtx.boundToolNames`; the runtime calls
 * `applyBoundToolFilter` against the composed tool list right before
 * each provider call. This test exercises the algorithm directly so
 * the wire site stays a one-liner.
 *
 * Acceptance from the task:
 *   middlewareCtx.boundToolNames = ["Read"] ⇒ provider receives ONLY
 *   Read in the tools array.
 *
 * Plus the honest-default contract:
 *   undefined / empty boundToolNames ⇒ no filter (pass-through).
 */

import { describe, it, expect } from "vitest";
import { applyBoundToolFilter } from "../../src/core/runtime/bound-tool-filter.js";

interface FakeTool {
  readonly name: string;
  readonly description: string;
}

function tool(name: string): FakeTool {
  return { name, description: `${name} tool` };
}

describe("applyBoundToolFilter", () => {
  describe("honest defaults (no filter)", () => {
    it("passes through when boundToolNames is undefined", () => {
      const tools = [tool("Read"), tool("Write"), tool("Bash")];
      const result = applyBoundToolFilter(tools, undefined);
      expect(result).toBe(tools); // same reference
      expect(result.map((t) => t.name)).toEqual(["Read", "Write", "Bash"]);
    });

    it("passes through when boundToolNames is an empty array", () => {
      const tools = [tool("Read"), tool("Write"), tool("Bash")];
      applyBoundToolFilter(tools, []);
      expect(tools.map((t) => t.name)).toEqual(["Read", "Write", "Bash"]);
    });

    it("passes through when tools is empty (regardless of bound list)", () => {
      const tools: FakeTool[] = [];
      applyBoundToolFilter(tools, ["Read"]);
      expect(tools).toEqual([]);
    });
  });

  describe("active filtering", () => {
    it("acceptance: boundToolNames=['Read'] keeps only Read", () => {
      const tools: FakeTool[] = [
        tool("Read"),
        tool("Write"),
        tool("Edit"),
        tool("Bash"),
        tool("Grep"),
        tool("Glob"),
      ];
      applyBoundToolFilter(tools, ["Read"]);
      expect(tools.map((t) => t.name)).toEqual(["Read"]);
    });

    it("preserves the original order of survivors", () => {
      const tools: FakeTool[] = [
        tool("Read"),
        tool("Write"),
        tool("Edit"),
        tool("Bash"),
      ];
      applyBoundToolFilter(tools, ["Bash", "Read", "Edit"]);
      // Order follows the tools array, not the boundToolNames order.
      expect(tools.map((t) => t.name)).toEqual(["Read", "Edit", "Bash"]);
    });

    it("drops every entry not in the bound list", () => {
      const tools: FakeTool[] = [
        tool("evolution.propose"),
        tool("benchmark.run"),
        tool("Bash"),
        tool("training.extract"),
      ];
      applyBoundToolFilter(tools, ["Bash"]);
      expect(tools.map((t) => t.name)).toEqual(["Bash"]);
    });

    it("keeps duplicates if the name matches", () => {
      const tools: FakeTool[] = [tool("Read"), tool("Read"), tool("Bash")];
      applyBoundToolFilter(tools, ["Read"]);
      expect(tools.map((t) => t.name)).toEqual(["Read", "Read"]);
    });

    it("ignores bound names that don't appear in the tools array", () => {
      const tools: FakeTool[] = [tool("Bash"), tool("Read")];
      applyBoundToolFilter(tools, ["Read", "NotRegistered", "AlsoNotRegistered"]);
      expect(tools.map((t) => t.name)).toEqual(["Read"]);
    });

    it("returns the same array reference (in-place semantics)", () => {
      const tools: FakeTool[] = [tool("Read"), tool("Write")];
      const result = applyBoundToolFilter(tools, ["Read"]);
      expect(result).toBe(tools);
      expect(tools.length).toBe(1);
    });

    it("collapses to empty when no bound name matches", () => {
      const tools: FakeTool[] = [tool("Read"), tool("Write")];
      applyBoundToolFilter(tools, ["mcp__wotann__memory_search"]);
      expect(tools).toEqual([]);
    });
  });

  describe("realistic WOTANN registry scenario", () => {
    it("filters down to CORE-only when only CORE names are bound", () => {
      // Mirrors the default deferred registry: CORE always-active +
      // deferred families. With only CORE in boundToolNames, deferred
      // tools must be stripped.
      const tools: FakeTool[] = [
        tool("Bash"),
        tool("Read"),
        tool("Edit"),
        tool("Write"),
        tool("Grep"),
        tool("Glob"),
        tool("evolution.propose"),
        tool("benchmark.run"),
        tool("training.extract"),
        tool("mcp__wotann__memory_search"),
      ];
      applyBoundToolFilter(tools, ["Bash", "Read", "Edit", "Write", "Grep", "Glob"]);
      expect(tools.map((t) => t.name)).toEqual([
        "Bash",
        "Read",
        "Edit",
        "Write",
        "Grep",
        "Glob",
      ]);
    });

    it("opts in the evolution family when keyword-triggered names are bound", () => {
      const tools: FakeTool[] = [
        tool("Bash"),
        tool("Read"),
        tool("evolution.propose"),
        tool("evolution.pending"),
        tool("evolution.approve"),
        tool("benchmark.run"),
      ];
      applyBoundToolFilter(tools, [
        "Bash",
        "Read",
        "evolution.propose",
        "evolution.pending",
        "evolution.approve",
      ]);
      expect(tools.map((t) => t.name)).toEqual([
        "Bash",
        "Read",
        "evolution.propose",
        "evolution.pending",
        "evolution.approve",
      ]);
    });
  });
});
