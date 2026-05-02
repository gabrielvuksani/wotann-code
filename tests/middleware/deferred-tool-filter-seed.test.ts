/**
 * DeferredToolFilter seed test — proves the populated default registry
 * actually filters and that keyword triggers fire correctly.
 *
 * Background: DeferredToolFilterMiddleware was previously a zombie —
 * `pipeline.ts` constructed it with `{}` (empty registry), so every
 * call to filterTools returned the input unchanged and applyKeywordTriggers
 * always matched zero entries. Round 1 wired
 * {@link buildDefaultDeferredToolEntries} with CORE always-active +
 * deferred families (`evolution.*`, `benchmark.*`, `training.*`,
 * `mcp.*`).
 */

import { describe, it, expect } from "vitest";
import {
  DeferredToolFilterMiddleware,
  DeferredToolRegistry,
  buildDefaultDeferredToolEntries,
  createDeferredToolFilterMiddleware,
  type ToolSchemaLike,
  type DeferredToolEntry,
} from "../../src/middleware/deferred-tool-filter.js";
import {
  createDefaultPipeline,
  getDefaultDeferredToolFilter,
} from "../../src/middleware/pipeline.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";

const CORE_TOOLS = ["Bash", "Read", "Edit", "Write", "Grep", "Glob"] as const;

function makeCtx(userMessage: string): MiddlewareContext {
  return {
    sessionId: "session-1",
    userMessage,
    recentHistory: [],
    workingDir: "/tmp",
  };
}

function tool(name: string): ToolSchemaLike {
  return { name, description: `${name} schema` };
}

describe("DeferredToolFilter seeded registry", () => {
  it("seed registers all CORE tools as alwaysActive", () => {
    const entries = buildDefaultDeferredToolEntries();
    const registry = DeferredToolRegistry.fromEntries(entries);
    for (const core of CORE_TOOLS) {
      expect(registry.isRegistered(core)).toBe(true);
      expect(registry.isEnabled(core)).toBe(true);
      expect(registry.isDeferred(core)).toBe(false);
    }
  });

  it("seed registers deferred families starting in the disabled state", () => {
    const registry = DeferredToolRegistry.fromEntries(buildDefaultDeferredToolEntries());

    expect(registry.isDeferred("evolution.propose")).toBe(true);
    expect(registry.isDeferred("benchmark.run")).toBe(true);
    expect(registry.isDeferred("training.extract")).toBe(true);
    expect(registry.isDeferred("mcp__wotann__memory_search")).toBe(true);
  });

  it("CORE tools are never filtered out, regardless of the user message", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const result = middleware.filterTools(CORE_TOOLS.map(tool));
    expect(result.activeTools).toEqual([...CORE_TOOLS]);
    expect(result.filteredCount).toBe(0);
  });

  it("keyword 'evolve' enables evolution.* tools transparently", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const enabled = middleware.applyKeywordTriggers(
      "Please evolve the agent prompt for the next iteration",
    );
    expect(enabled).toContain("evolution.propose");
    expect(enabled).toContain("evolution.pending");

    // After enabling, schemas in the active set are no longer filtered.
    const tools: readonly ToolSchemaLike[] = [
      ...CORE_TOOLS.map(tool),
      tool("evolution.propose"),
      tool("benchmark.run"), // still deferred — keyword didn't match
    ];
    const filtered = middleware.filterTools(tools);
    expect(filtered.activeTools).toContain("evolution.propose");
    expect(filtered.activeTools).not.toContain("benchmark.run");
    expect(filtered.filteredCount).toBe(1);
  });

  it("keyword 'benchmark' enables benchmark.* tools", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const enabled = middleware.applyKeywordTriggers(
      "Run a benchmark sweep across the providers",
    );
    expect(enabled).toContain("benchmark.run");
    expect(enabled).toContain("benchmark.history");
    expect(enabled).toContain("benchmark.best");
    // Sibling families stay disabled.
    expect(middleware.getRegistry().isDeferred("evolution.propose")).toBe(true);
    expect(middleware.getRegistry().isDeferred("training.extract")).toBe(true);
  });

  it("keyword 'train' enables training.* tools", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const enabled = middleware.applyKeywordTriggers(
      "I want to train a DPO reward model on the corpus",
    );
    expect(enabled).toContain("training.extract");
  });

  it("keyword 'mcp' enables mcp__wotann__* tools", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const enabled = middleware.applyKeywordTriggers(
      "Configure the MCP servers and load the wotann MCP",
    );
    expect(enabled).toContain("mcp__wotann__memory_search");
    expect(enabled).toContain("mcp__wotann__skill_load");
  });

  it("when no keyword matches, no filtering occurs (QB#3 honest stub)", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const enabled = middleware.applyKeywordTriggers(
      "Just write a regular function — no special flow",
    );
    expect(enabled).toEqual([]);

    // CORE tools still flow through; deferred families are still hidden.
    const filtered = middleware.filterTools([
      ...CORE_TOOLS.map(tool),
      tool("evolution.propose"),
      tool("benchmark.run"),
      tool("training.extract"),
    ]);
    expect(filtered.activeTools).toEqual([...CORE_TOOLS]);
    expect(filtered.filteredCount).toBe(3);
  });

  it("explicit enable() opts a tool in even without a keyword match", () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    middleware.enable("benchmark.run");
    const filtered = middleware.filterTools([tool("benchmark.run"), tool("training.extract")]);
    expect(filtered.activeTools).toContain("benchmark.run");
    expect(filtered.activeTools).not.toContain("training.extract");
  });

  it("the pipeline-default registry is populated by buildDefaultDeferredToolEntries", () => {
    // QB#19 zombie-instance check: the default singleton must reach the
    // populated state, not start empty. Round 1 audit caught this — the
    // pipeline used `new DeferredToolFilterMiddleware({})`. Pin that the
    // wire is alive.
    const filter = getDefaultDeferredToolFilter();
    const registry = filter.getRegistry();
    expect(registry.getEntries().length).toBeGreaterThan(0);
    for (const core of CORE_TOOLS) {
      expect(registry.isEnabled(core)).toBe(true);
    }
  });

  it("createDefaultPipeline includes the DeferredToolFilter layer", () => {
    const pipeline = createDefaultPipeline();
    expect(pipeline.getLayerNames()).toContain("DeferredToolFilter");
  });

  it("running the pipeline before-hook stamps boundToolNames + deferredToolsEnabledOnTurn", async () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
    });
    const adapter = createDeferredToolFilterMiddleware(middleware);
    const ctx = makeCtx("Let's evolve the prompt template");
    const next = await adapter.before!(ctx);

    expect(next.deferredToolsEnabledOnTurn).toBeDefined();
    expect(next.deferredToolsEnabledOnTurn!).toContain("evolution.propose");

    expect(next.boundToolNames).toBeDefined();
    // CORE always present, plus newly-enabled evolution.* family.
    for (const core of CORE_TOOLS) {
      expect(next.boundToolNames).toContain(core);
    }
    expect(next.boundToolNames).toContain("evolution.propose");
  });

  it("autoEnableOnKeywords:false suppresses keyword wiring (caller opt-out)", async () => {
    const middleware = new DeferredToolFilterMiddleware({
      initialEntries: buildDefaultDeferredToolEntries(),
      autoEnableOnKeywords: false,
    });
    const enabled = middleware.applyKeywordTriggers("benchmark sweep please");
    expect(enabled).toEqual([]);
    expect(middleware.getRegistry().isDeferred("benchmark.run")).toBe(true);
  });

  it("registry.enable returns a NEW registry (immutability — QB#7 per-session state)", () => {
    const before = DeferredToolRegistry.fromEntries(buildDefaultDeferredToolEntries());
    const after = before.enable("benchmark.run");
    expect(after).not.toBe(before);
    expect(before.isDeferred("benchmark.run")).toBe(true);
    expect(after.isEnabled("benchmark.run")).toBe(true);
  });

  it("registry.disable cannot disable an alwaysActive CORE tool", () => {
    const reg = DeferredToolRegistry.fromEntries(buildDefaultDeferredToolEntries());
    const next = reg.disable("Bash");
    // No-op: CORE is alwaysActive.
    expect(next.isEnabled("Bash")).toBe(true);
  });

  it("seed entries cover at least every documented family", () => {
    const entries: readonly DeferredToolEntry[] = buildDefaultDeferredToolEntries();
    const names = entries.map((e) => e.name);
    expect(names).toContain("Bash");
    expect(names).toContain("evolution.propose");
    expect(names).toContain("benchmark.run");
    expect(names).toContain("training.extract");
    expect(names.some((n) => n.startsWith("mcp__"))).toBe(true);
  });
});
