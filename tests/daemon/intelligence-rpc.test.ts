/**
 * Unit tests for the intelligence RPC handlers (intelligence-rpc.ts).
 *
 * The handlers wrap the read-only intelligence + memory modules into
 * JSON-RPC and live behind `registerIntelligenceHandlers`. Tests use
 * the same registration entrypoint that kairos-rpc.ts uses, so we
 * exercise the REAL CODE PATH (QB #14) — not a hand-rolled stub.
 *
 * Coverage:
 *   - registration: every advertised method is reachable.
 *   - intelligence.outlineCode: rejects missing source, accepts ts/py,
 *     returns frozen outline shape.
 *   - intelligence.extractActionItems: heuristic-only path (no LLM)
 *     returns items; llm:true surfaces honest `usedLlm:false`.
 *   - intelligence.devSearch: builds site-restricted query string.
 *   - intelligence.followUpChips: returns chips array from v2.
 *   - memory.multiTierQuery: honest stub when no store; succeeds when
 *     a fake store is wired through getRuntime.
 *   - memory.webHistoryAdd: rejects un-opted-in domain by default.
 *   - memory.webHistorySearch: returns empty result for unknown query.
 *   - intelligence.ingestNotes / intelligence.multimodalExtract: return
 *     typed `{ok:false, ...}` envelope on missing path / dir.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  registerIntelligenceHandlers,
  createIntelligenceHandlers,
  type Handler,
  type RuntimeRef,
} from "../../src/daemon/rpc-handlers/intelligence-rpc.js";
import type { MemoryStore, MemorySearchResult } from "../../src/memory/store.js";

function makeHandlers(getRuntime?: () => RuntimeRef | null): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerIntelligenceHandlers(handlers, getRuntime ? { getRuntime } : {});
  return handlers;
}

/** Minimal MemoryStore shim — only the `search` surface is exercised. */
function makeFakeStore(): MemoryStore {
  const store = {
    search(_query: string, _limit?: number): readonly MemorySearchResult[] {
      return [];
    },
  } as unknown as MemoryStore;
  return store;
}

describe("intelligence-rpc — registration", () => {
  it("registers every advertised method", () => {
    const handlers = makeHandlers();
    const expected = [
      "intelligence.outlineCode",
      "intelligence.extractActionItems",
      "intelligence.devSearch",
      "intelligence.followUpChips",
      "memory.multiTierQuery",
      "memory.webHistoryAdd",
      "memory.webHistorySearch",
      "intelligence.ingestNotes",
      "intelligence.multimodalExtract",
    ];
    for (const method of expected) {
      expect(handlers.has(method)).toBe(true);
    }
  });

  it("re-registration overwrites entries (idempotent count)", () => {
    const handlers = makeHandlers();
    const before = handlers.size;
    registerIntelligenceHandlers(handlers);
    registerIntelligenceHandlers(handlers);
    expect(handlers.size).toBe(before);
  });
});

describe("intelligence.outlineCode", () => {
  it("rejects missing source with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.outlineCode");
    expect(handler).toBeDefined();
    await expect(handler!({})).rejects.toMatchObject({
      message: expect.stringContaining("source"),
      code: -32602,
    });
  });

  it("rejects unknown language with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.outlineCode")!;
    await expect(
      handler({ source: "function f() {}", language: "perl" }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/unknown language/i),
      code: -32602,
    });
  });

  it("returns ok:true with a structured outline for ts source", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.outlineCode")!;
    const result = (await handler({
      source: "export function alpha() {}\nexport class Beta {}\n",
      language: "ts",
    })) as {
      ok: boolean;
      outline: {
        functions: ReadonlyArray<{ name: string }>;
        classes: ReadonlyArray<{ name: string }>;
        exports: ReadonlyArray<{ name: string }>;
        treeSitterUsed: boolean;
      };
    };
    expect(result.ok).toBe(true);
    expect(result.outline.functions.some((f) => f.name === "alpha")).toBe(true);
    expect(result.outline.classes.some((c) => c.name === "Beta")).toBe(true);
    expect(result.outline.treeSitterUsed).toBe(false);
  });
});

describe("intelligence.extractActionItems", () => {
  it("returns ok:true with items extracted via heuristics", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.extractActionItems")!;
    const result = (await handler({
      transcript: "Alice will write the spec by Friday.\nTODO: book the room.",
    })) as {
      ok: boolean;
      items: ReadonlyArray<{ action: string; owner: string | null }>;
      usedLlm: boolean;
      llmRequested: boolean;
    };
    expect(result.ok).toBe(true);
    expect(result.usedLlm).toBe(false);
    expect(result.llmRequested).toBe(false);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.some((i) => i.owner === "Alice")).toBe(true);
  });

  it("surfaces usedLlm:false even when llm:true is requested (honest stub)", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.extractActionItems")!;
    const result = (await handler({
      transcript: "Bob will deploy the build.",
      llm: true,
    })) as { ok: boolean; usedLlm: boolean; llmRequested: boolean };
    expect(result.ok).toBe(true);
    expect(result.llmRequested).toBe(true);
    expect(result.usedLlm).toBe(false);
  });
});

describe("intelligence.devSearch", () => {
  it("rejects missing query with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.devSearch")!;
    await expect(handler({})).rejects.toMatchObject({ code: -32602 });
  });

  it("returns a site-restricted query string", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.devSearch")!;
    const result = (await handler({ query: "rust async" })) as { ok: boolean; query: string };
    expect(result.ok).toBe(true);
    expect(result.query).toContain("site:");
    expect(result.query).toContain("github.com");
  });

  it("respects an explicit domains override", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.devSearch")!;
    const result = (await handler({
      query: "promise",
      domains: ["mdn.example.org"],
    })) as { ok: boolean; query: string };
    expect(result.query).toContain("site:mdn.example.org");
    expect(result.query).not.toContain("github.com");
  });
});

describe("intelligence.followUpChips", () => {
  it("returns ok:true with a chips array", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.followUpChips")!;
    const result = (await handler({
      toolName: "write_code",
      args: "src/foo.ts",
      result: "```ts\nexport function foo() {}\n```",
      kind: "build",
      enabledFeatures: ["verify"],
    })) as { ok: boolean; chips: ReadonlyArray<{ ruleId: string }> };
    expect(result.ok).toBe(true);
    expect(Array.isArray(result.chips)).toBe(true);
    // Build kind + code fence + verify feature → at least the verify chip.
    expect(result.chips.some((c) => c.ruleId === "verify-after-code")).toBe(true);
  });
});

describe("memory.multiTierQuery", () => {
  it("returns honest stub when no runtime is wired", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("memory.multiTierQuery")!;
    const result = (await handler({ sessionId: "s1", query: "anything" })) as {
      ok: boolean;
      reason?: string;
      hits: readonly unknown[];
    };
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("memory-store-unavailable");
    expect(result.hits).toEqual([]);
  });

  it("rejects missing sessionId with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("memory.multiTierQuery")!;
    await expect(handler({ query: "x" })).rejects.toMatchObject({ code: -32602 });
  });

  it("succeeds when a runtime providing a memory store is wired", async () => {
    const store = makeFakeStore();
    const runtimeRef: RuntimeRef = { getMemoryStore: () => store };
    const handlers = makeHandlers(() => runtimeRef);
    const handler = handlers.get("memory.multiTierQuery")!;
    const result = (await handler({ sessionId: "s1", query: "alpha" })) as {
      ok: boolean;
      hits: readonly unknown[];
      errors: readonly string[];
    };
    expect(result.ok).toBe(true);
    expect(Array.isArray(result.hits)).toBe(true);
    expect(Array.isArray(result.errors)).toBe(true);
  });
});

describe("memory.webHistoryAdd / webHistorySearch", () => {
  it("rejects domain-not-opted-in by default", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("memory.webHistoryAdd")!;
    const result = (await handler({
      url: "https://example.org/page",
      title: "Example",
      content: "hello",
    })) as { ok: boolean; reason?: string };
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("domain-not-opted-in");
  });

  it("rejects invalid URL with structured envelope", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("memory.webHistoryAdd")!;
    const result = (await handler({
      url: "not-a-url",
      title: "x",
      content: "y",
    })) as { ok: boolean; reason?: string };
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("invalid-url");
  });

  it("search returns ok:true with empty results when nothing stored", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("memory.webHistorySearch")!;
    const result = (await handler({ query: "anything" })) as {
      ok: boolean;
      results: readonly unknown[];
    };
    expect(result.ok).toBe(true);
    expect(result.results).toEqual([]);
  });

  it("end-to-end: opt-in domain via shared bank lets add+search succeed", async () => {
    // Use the createIntelligenceHandlers factory directly so we can opt
    // the test domain in via the shared per-handler-set bank — proves
    // QB #7 (handlers share bank within ONE factory call) and the
    // happy-path round-trip works.
    const built = createIntelligenceHandlers();
    built._bank.setDomainOptIn("example.org", true);
    const addResult = (await built.handlers["memory.webHistoryAdd"]!({
      url: "https://example.org/page",
      title: "Example Title",
      content: "primary keyword token",
    })) as { ok: boolean };
    expect(addResult.ok).toBe(true);
    const searchResult = (await built.handlers["memory.webHistorySearch"]!({
      query: "keyword",
    })) as { ok: boolean; results: ReadonlyArray<{ entry: { url: string } }> };
    expect(searchResult.ok).toBe(true);
    expect(searchResult.results.length).toBeGreaterThan(0);
    expect(searchResult.results[0]!.entry.url).toBe("https://example.org/page");
  });
});

describe("intelligence.ingestNotes", () => {
  it("rejects missing dir with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.ingestNotes")!;
    await expect(handler({})).rejects.toMatchObject({ code: -32602 });
  });

  it("returns ok:false with hint for non-existent directory", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.ingestNotes")!;
    const bogus = join(tmpdir(), `wotann-test-no-such-${Date.now()}`);
    const result = (await handler({ dir: bogus })) as { ok: boolean };
    expect(result.ok).toBe(false);
  });

  it("walks a real notes directory and returns parsed records", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wotann-notes-"));
    await writeFile(
      join(dir, "first.md"),
      "---\ntags: [foo, bar]\n---\n# Hello\n[[Wiki]]\n",
      "utf-8",
    );
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.ingestNotes")!;
    const result = (await handler({ dir })) as {
      ok: boolean;
      records?: ReadonlyArray<{ relativePath: string }>;
    };
    expect(result.ok).toBe(true);
    expect(result.records?.length).toBe(1);
    expect(result.records?.[0]?.relativePath).toBe("first.md");
  });
});

describe("intelligence.multimodalExtract", () => {
  it("rejects missing path with -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.multimodalExtract")!;
    await expect(handler({})).rejects.toMatchObject({ code: -32602 });
  });

  it("returns typed envelope for non-existent file", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("intelligence.multimodalExtract")!;
    const bogus = join(tmpdir(), `wotann-bogus-${Date.now()}.weirdext`);
    const result = (await handler({ path: bogus })) as { ok: boolean };
    expect(typeof result.ok).toBe("boolean");
    expect(result.ok).toBe(false);
  });
});
