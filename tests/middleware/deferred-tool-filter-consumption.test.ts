/**
 * DeferredToolFilter end-to-end consumption test.
 *
 * Closes the load-bearing loop:
 *   1. The middleware (pipeline layer 14.5) populates
 *      `MiddlewareContext.boundToolNames` with the registry's active set.
 *   2. The runtime calls `applyBoundToolFilter(effectiveTools, ctx.boundToolNames)`
 *      so the provider receives only the active subset.
 *
 * This test exercises both halves together — drives the middleware via
 * its public adapter, then feeds the resulting context into the runtime
 * filter helper. If either side regresses (zombie write or zombie read),
 * the assertion blows up.
 *
 * Companion test:
 *   - tests/middleware/deferred-tool-filter-seed.test.ts proves the
 *     middleware writes the right names.
 *   - tests/runtime/bound-tool-filter.test.ts proves the filter
 *     algorithm honours the contract.
 *   - This file proves the two are correctly chained.
 */

import { describe, it, expect } from "vitest";
import {
  DeferredToolFilterMiddleware,
  buildDefaultDeferredToolEntries,
  createDeferredToolFilterMiddleware,
} from "../../src/middleware/deferred-tool-filter.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";
import { applyBoundToolFilter } from "../../src/core/runtime/bound-tool-filter.js";

interface FakeTool {
  readonly name: string;
  readonly description: string;
}

function tool(name: string): FakeTool {
  return { name, description: `${name} tool` };
}

function makeCtx(userMessage: string): MiddlewareContext {
  return {
    sessionId: "session-end-to-end",
    userMessage,
    recentHistory: [],
    workingDir: "/tmp",
  };
}

describe("DeferredToolFilter end-to-end consumption", () => {
  it("middleware → runtime: only CORE tools survive on a benign message", async () => {
    const middlewareInstance = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const middleware = createDeferredToolFilterMiddleware(middlewareInstance);

    // Run the middleware "before" hook on a message that does NOT mention
    // any deferred-family keyword. Only the CORE always-active set should
    // be bound this turn.
    const ctxIn = makeCtx("Please show me the README in this repo");
    const ctxOut = await middleware.before!(ctxIn);

    expect(ctxOut.boundToolNames).toBeDefined();
    expect(Array.isArray(ctxOut.boundToolNames)).toBe(true);
    expect(ctxOut.boundToolNames).toEqual(
      expect.arrayContaining(["Bash", "Read", "Edit", "Write", "Grep", "Glob"]),
    );
    // Deferred families MUST NOT be in the bound list yet.
    expect(ctxOut.boundToolNames).not.toContain("evolution.propose");
    expect(ctxOut.boundToolNames).not.toContain("benchmark.run");

    // Now feed it through the runtime filter helper as the runtime would.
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
    ];
    applyBoundToolFilter(tools, ctxOut.boundToolNames);
    expect(tools.map((t) => t.name)).toEqual([
      "Bash",
      "Read",
      "Edit",
      "Write",
      "Grep",
      "Glob",
    ]);
  });

  it("middleware → runtime: keyword 'evolve' opts in evolution family on next turn", async () => {
    const middlewareInstance = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const middleware = createDeferredToolFilterMiddleware(middlewareInstance);

    const ctxIn = makeCtx("Let's evolve the agent's memory layout");
    const ctxOut = await middleware.before!(ctxIn);

    expect(ctxOut.boundToolNames).toEqual(
      expect.arrayContaining([
        "Bash",
        "Read",
        "Edit",
        "Write",
        "Grep",
        "Glob",
        "evolution.propose",
        "evolution.pending",
        "evolution.approve",
        "evolution.reject",
      ]),
    );

    const tools: FakeTool[] = [
      tool("Bash"),
      tool("Read"),
      tool("evolution.propose"),
      tool("evolution.pending"),
      tool("benchmark.run"),
      tool("mcp__wotann__memory_search"),
    ];
    applyBoundToolFilter(tools, ctxOut.boundToolNames);
    // Evolution family in (keyword-triggered), benchmark and mcp out.
    expect(tools.map((t) => t.name)).toEqual([
      "Bash",
      "Read",
      "evolution.propose",
      "evolution.pending",
    ]);
  });

  it("middleware → runtime: undefined boundToolNames (e.g. middleware disabled) ⇒ pass-through", () => {
    // Simulate the path where the middleware never ran. Runtime should
    // still send the full tool list — no filter applied.
    const tools: FakeTool[] = [tool("Bash"), tool("Read"), tool("evolution.propose")];
    applyBoundToolFilter(tools, undefined);
    expect(tools.map((t) => t.name)).toEqual(["Bash", "Read", "evolution.propose"]);
  });

  it("middleware → runtime: exactly ['Read'] keeps only Read (acceptance criterion)", () => {
    const tools: FakeTool[] = [
      tool("Bash"),
      tool("Read"),
      tool("Edit"),
      tool("Write"),
      tool("Grep"),
      tool("Glob"),
      tool("evolution.propose"),
    ];
    applyBoundToolFilter(tools, ["Read"]);
    expect(tools.map((t) => t.name)).toEqual(["Read"]);
  });
});
