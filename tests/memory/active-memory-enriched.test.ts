/**
 * Tests for the Round 63 Lane D wire: `buildEnrichedContextPrefix` —
 * the single entrypoint that combines active-memory recall with block
 * memory + folded space rendering via `context-builder.ts`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildEnrichedContextPrefix,
  type EnrichedContextOptions,
} from "../../src/memory/active-memory.js";
import { createSpace } from "../../src/context/spaces.js";
import type { SpaceFile } from "../../src/memory/context-builder.js";

let originalHome: string | undefined;
let tempHome: string;

beforeEach(() => {
  originalHome = process.env["WOTANN_HOME"];
  tempHome = mkdtempSync(join(tmpdir(), "wotann-am-enriched-"));
  process.env["WOTANN_HOME"] = tempHome;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env["WOTANN_HOME"];
  else process.env["WOTANN_HOME"] = originalHome;
  rmSync(tempHome, { recursive: true, force: true });
});

describe("buildEnrichedContextPrefix", () => {
  it("returns empty when no memory store + no space + no blocks", () => {
    const result = buildEnrichedContextPrefix("hello", null, { includeBlocks: false });
    expect(result.contextPrefix).toBe("");
    expect(result.estimatedTokens).toBe(0);
    expect(result.layers).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it("renders folded space when space + files supplied (no store)", () => {
    const space = createSpace("s1", "AuthSpace", 0, { sources: ["src/auth.ts"] });
    const spaceFiles: SpaceFile[] = [
      { path: "src/auth.ts", source: "export function login() {}" },
    ];
    const result = buildEnrichedContextPrefix("how does auth work", null, {
      space,
      spaceFiles,
      includeBlocks: false,
    });
    expect(result.contextPrefix).toContain("<memory_context>");
    expect(result.contextPrefix).toContain('<space name="AuthSpace"');
    expect(result.contextPrefix).toContain("function login");
    expect(result.layers).toEqual(["folded"]);
  });

  it("skips recall for non-question classifications", () => {
    // pre-classified to "decision" so the recall block is not invoked
    const result = buildEnrichedContextPrefix("we decided to use Postgres", null, {
      classification: "decision",
      includeBlocks: false,
    });
    expect(result.contextPrefix).toBe("");
    expect(result.layers).toEqual([]);
  });

  it("invokes store.search on questions", () => {
    let searchCalls = 0;
    const fakeStore = {
      search: (q: string, _limit: number) => {
        searchCalls += 1;
        return [
          {
            entry: { id: "m1", key: "k1", value: "remembered fact about " + q },
            score: 0.8,
          },
        ];
      },
    } as unknown as Parameters<typeof buildEnrichedContextPrefix>[1];

    const result = buildEnrichedContextPrefix("what did we decide about Postgres?", fakeStore, {
      includeBlocks: false,
    });
    expect(searchCalls).toBe(1);
    expect(result.contextPrefix).toContain("<recent_memory>");
    expect(result.contextPrefix).toContain("remembered fact");
    expect(result.contextPrefix).toContain('score="0.800"');
    expect(result.layers).toContain("hits");
  });

  it("filters store.search results that lack required fields", () => {
    const fakeStore = {
      search: () => [
        { entry: { id: 42, key: "bad-id-type", value: "x" } }, // id non-string
        { entry: { id: "ok", key: "good", value: "y" } },
        { entry: { id: "no-value", key: "k" } }, // missing value
      ],
    } as unknown as Parameters<typeof buildEnrichedContextPrefix>[1];

    const result = buildEnrichedContextPrefix("what is good?", fakeStore, {
      includeBlocks: false,
    });
    expect(result.contextPrefix).toContain('id="ok"');
    expect(result.contextPrefix).not.toContain("bad-id-type");
    expect(result.contextPrefix).not.toContain("no-value");
  });

  it("combines folded space + memory hits in one block", () => {
    const space = createSpace("s1", "Combined", 0, { sources: ["src/a.ts"] });
    const spaceFiles: SpaceFile[] = [
      { path: "src/a.ts", source: "export class Engine {}" },
    ];
    const fakeStore = {
      search: () => [
        { entry: { id: "m1", key: "kkk", value: "vvv" }, score: 0.9 },
      ],
    } as unknown as Parameters<typeof buildEnrichedContextPrefix>[1];

    const result = buildEnrichedContextPrefix("what's the engine?", fakeStore, {
      space,
      spaceFiles,
      includeBlocks: false,
    });
    expect(result.contextPrefix).toContain("<space");
    expect(result.contextPrefix).toContain("<recent_memory>");
    expect(result.layers).toEqual(["folded", "hits"]);
  });

  it("respects budget overrides", () => {
    const space = createSpace("big", "Big", 0, {
      sources: Array.from({ length: 50 }, (_, i) => `src/f${i}.ts`),
    });
    const spaceFiles: SpaceFile[] = Array.from({ length: 50 }, (_, i) => ({
      path: `src/f${i}.ts`,
      source: `export function f${i}() {}\nexport function g${i}() {}`,
    }));
    const result = buildEnrichedContextPrefix("anything?", null, {
      space,
      spaceFiles,
      includeBlocks: false,
      budget: { maxTotalChars: 800 },
    });
    expect(result.contextPrefix.length).toBeLessThanOrEqual(800);
    expect(result.truncated).toBe(true);
  });

  it("survives a search() throw without breaking", () => {
    const fakeStore = {
      search: () => {
        throw new Error("simulated DB outage");
      },
    } as unknown as Parameters<typeof buildEnrichedContextPrefix>[1];

    const result = buildEnrichedContextPrefix("question?", fakeStore, {
      includeBlocks: false,
    });
    // No hits, no space — should return empty cleanly.
    expect(result.contextPrefix).toBe("");
    expect(result.layers).toEqual([]);
  });

  it("re-classifies when no classification is provided", () => {
    // No store — but the engine should still classify. We verify that
    // a question still triggers the recall path (search not called
    // here because store is null — but no exception either).
    const result = buildEnrichedContextPrefix("what is happening?", null, {
      includeBlocks: false,
    });
    expect(result.contextPrefix).toBe("");
    expect(result.layers).toEqual([]);
  });

  it("includes staticBudget snapshot when workspaceRoot is supplied", () => {
    const ws = mkdtempSync(join(tmpdir(), "wotann-am-static-"));
    process.env["WOTANN_WORKSPACE_TRUST_OFF"] = "1";
    try {
      writeFileSync(join(ws, "WOTANN.md"), "x".repeat(800));
      writeFileSync(join(ws, "soul.md"), "y".repeat(400));
      const result = buildEnrichedContextPrefix("anything?", null, {
        includeBlocks: false,
        workspaceRoot: ws,
        maxContextTokens: 100_000,
      });
      expect(result.staticBudget).toBeDefined();
      expect(result.staticBudget!.totalBytes).toBe(1200);
      expect(result.staticBudget!.estimatedTokens).toBe(Math.ceil(1200 / 4));
      expect(result.staticBudget!.files.length).toBeGreaterThanOrEqual(2);
    } finally {
      delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("omits staticBudget when workspaceRoot is not supplied", () => {
    const result = buildEnrichedContextPrefix("hi", null, { includeBlocks: false });
    expect(result.staticBudget).toBeUndefined();
  });
});
