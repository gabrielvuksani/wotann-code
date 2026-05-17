/**
 * Tests for the `mem0.*` RPC handlers in `kairos-rpc.ts`.
 *
 * Coverage (≥4 tests per spec):
 *  1. Handlers throw mem0_store_unavailable when no store is set.
 *  2. `mem0.extract` parses LLM JSON output and persists to the store.
 *  3. `mem0.retrieve` returns ranked facts with component scores.
 *  4. `mem0.facts.list` returns paginated facts with count.
 *  5. Invalid params return -32602.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";
import { Mem0Store, type Mem0V3Fact } from "../../src/memory/mem0-store.js";

let nextId = 1;
function makeRequest(method: string, params?: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id: nextId++ });
}
async function call(
  handler: KairosRPCHandler,
  method: string,
  params?: Record<string, unknown>,
): Promise<RPCResponse> {
  const res = await handler.handleMessage(makeRequest(method, params));
  return res as RPCResponse;
}

describe("kairos-rpc mem0.* handlers", () => {
  let tmp: string;
  let store: Mem0Store;
  let handler: KairosRPCHandler;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-mem0-rpc-"));
    store = new Mem0Store({ dbPath: join(tmp, "mem0.db") });
    handler = new KairosRPCHandler();
    nextId = 1;
  });

  afterEach(() => {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("registers mem0.* methods", () => {
    const methods = handler.getMethods();
    expect(methods).toContain("mem0.extract");
    expect(methods).toContain("mem0.retrieve");
    expect(methods).toContain("mem0.facts.list");
  });

  it("throws mem0_store_unavailable when store is not set", async () => {
    const res = await call(handler, "mem0.facts.list", {});
    expect(res.error).toBeDefined();
    expect(res.error?.code).toBe(-32004);
    expect(res.error?.message).toContain("mem0_store_unavailable");
  });

  it("mem0.extract — parses LLM JSON, persists facts, returns frozen-shaped payload", async () => {
    handler.setMem0Store(store);
    handler.setMem0LlmExtractor(async () =>
      JSON.stringify(["User booked a flight to Reykjavik.", "Departure time is 08:15."]),
    );
    const res = await call(handler, "mem0.extract", {
      userMessage: "Book a flight.",
      assistantMessage: "I have booked your flight to Reykjavik at 08:15.",
      sourceTurn: 3,
    });
    expect(res.error).toBeUndefined();
    const result = res.result as { ok: boolean; facts: Array<{ text: string }> };
    expect(result.ok).toBe(true);
    expect(result.facts.length).toBe(2);
    expect(result.facts[0]?.text).toContain("Reykjavik");
    // Facts persisted to store.
    expect(store.count()).toBe(2);
  });

  it("mem0.extract — throws mem0_llm_unavailable when extractor is not set", async () => {
    handler.setMem0Store(store);
    const res = await call(handler, "mem0.extract", {
      userMessage: "x",
      assistantMessage: "y",
      sourceTurn: 1,
    });
    expect(res.error).toBeDefined();
    expect(res.error?.code).toBe(-32004);
    expect(res.error?.message).toContain("mem0_llm_unavailable");
  });

  it("mem0.retrieve — returns ranked facts with component scores", async () => {
    handler.setMem0Store(store);
    const facts: Mem0V3Fact[] = [
      Object.freeze({
        id: "f1",
        text: "Reykjavik flight booked successfully.",
        sourceTurn: 1,
        entities: Object.freeze(["Reykjavik"]),
        timestamp: Date.now(),
      }),
      Object.freeze({
        id: "f2",
        text: "Lunch ordered from the cafeteria.",
        sourceTurn: 2,
        entities: Object.freeze([]),
        timestamp: Date.now(),
      }),
    ];
    store.insertMany(facts);
    const res = await call(handler, "mem0.retrieve", { query: "Reykjavik flight", k: 2 });
    expect(res.error).toBeUndefined();
    const r = res.result as {
      results: Array<{ fact: { id: string }; score: number; components: { cosine: number } }>;
    };
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results[0]?.fact.id).toBe("f1");
    expect(r.results[0]?.components).toBeDefined();
  });

  it("mem0.facts.list — returns count + paginated facts", async () => {
    handler.setMem0Store(store);
    for (let i = 0; i < 5; i += 1) {
      store.insert(
        Object.freeze({
          id: `f${i}`,
          text: `fact ${i}`,
          sourceTurn: i,
          entities: Object.freeze([]),
          timestamp: Date.now(),
        }),
      );
    }
    const res = await call(handler, "mem0.facts.list", { limit: 3 });
    expect(res.error).toBeUndefined();
    const r = res.result as { facts: Array<{ id: string }>; count: number };
    expect(r.facts.length).toBe(3);
    expect(r.count).toBe(5);
  });

  it("mem0.retrieve — empty query returns -32602", async () => {
    handler.setMem0Store(store);
    const res = await call(handler, "mem0.retrieve", { query: "" });
    expect(res.error).toBeDefined();
    expect(res.error?.code).toBe(-32602);
  });
});
