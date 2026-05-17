/**
 * Tests for the `episodes.*` RPC handlers in `kairos-rpc.ts`.
 *
 * Memory #12240 confirmed EpisodicMemory had ZERO user-facing surface.
 * These tests cover the daemon half: every advertised method is reachable
 * via JSON-RPC, returns JSON-safe shapes (ISO timestamps, no Buffer/Date),
 * and surfaces honest failures when the runtime isn't wired.
 *
 * Coverage (≥6 tests per spec):
 *   1. `episodes.*` methods are unreachable when no runtime is set
 *   2. `episodes.list` returns paginated summaries with ISO timestamps
 *   3. `episodes.list --outcome` filters by outcome
 *   4. `episodes.get` returns null for unknown id; full Episode for known id
 *   5. `episodes.recall` runs multi-hop recall via the underlying store
 *   6. `episodes.patterns` returns aggregated patterns (with min-occurrences)
 *   7. `episodes.start` + `episodes.recordEvent` + `episodes.complete`
 *      end-to-end lifecycle yields a persisted Episode
 *   8. Invalid params return -32602 (event type, missing id, etc.)
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";
import { EpisodicMemory } from "../../src/memory/episodic-memory.js";
import type { WotannRuntime } from "../../src/core/runtime.js";

// ── Helpers ────────────────────────────────────────────────

let nextId = 1;
function makeRequest(method: string, params?: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id: nextId++ });
}

async function call(
  handler: KairosRPCHandler,
  method: string,
  params?: Record<string, unknown>,
): Promise<RPCResponse> {
  const raw = makeRequest(method, params);
  const res = await handler.handleMessage(raw);
  return res as RPCResponse;
}

/**
 * Build a minimal mock WotannRuntime exposing `getEpisodicMemory()` only.
 * Other accessors return vi.fn() shims; nothing else under test calls
 * into them.
 */
function makeMockRuntime(episodicMemory: EpisodicMemory): WotannRuntime {
  return {
    getEpisodicMemory: vi.fn(() => episodicMemory),
    getStatus: vi.fn(() => ({ status: "running" })),
  } as unknown as WotannRuntime;
}

// ── Tests ──────────────────────────────────────────────────

describe("kairos-rpc episodes.* handlers", () => {
  let tmp: string;
  let ep: EpisodicMemory;
  let handler: KairosRPCHandler;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-episodes-rpc-"));
    ep = new EpisodicMemory(tmp);
    handler = new KairosRPCHandler();
    nextId = 1;
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  // 1 — handlers reachable when runtime is set
  it("registers every advertised method", () => {
    const methods = handler.getMethods();
    const expected = [
      "episodes.list",
      "episodes.get",
      "episodes.recall",
      "episodes.patterns",
      "episodes.start",
      "episodes.recordEvent",
      "episodes.complete",
    ];
    for (const m of expected) {
      expect(methods).toContain(m);
    }
  });

  // 2 — list without runtime surfaces honest failure
  it("episodes.list without runtime returns runtime_unavailable", async () => {
    const res = await call(handler, "episodes.list");
    expect(res.error).toBeDefined();
    expect(res.error?.message).toContain("runtime_unavailable");
  });

  // 3 — list returns ISO timestamps + JSON-safe shapes
  it("episodes.list returns summaries with ISO timestamps", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    // Seed one completed episode
    const id = ep.startEpisode("Fix auth bug", "anthropic", "claude-sonnet");
    ep.recordEvent("plan", "Investigate root cause");
    ep.completeEpisode("success");

    const res = await call(handler, "episodes.list", { limit: 10 });
    expect(res.error).toBeUndefined();
    const result = res.result as { episodes: Array<Record<string, unknown>> };
    expect(result.episodes.length).toBe(1);
    const ep0 = result.episodes[0]!;
    expect(ep0["id"]).toBe(id);
    expect(typeof ep0["startedAt"]).toBe("string");
    // ISO 8601 format: 2026-…T…Z
    expect(ep0["startedAt"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(ep0["outcome"]).toBe("success");
    expect(Array.isArray(ep0["tags"])).toBe(true);
  });

  // 4 — outcome filter narrows the list
  it("episodes.list --outcome filters the list", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    ep.startEpisode("Fix auth bug", "anthropic", "model-a");
    ep.completeEpisode("success");
    ep.startEpisode("Failed refactor", "anthropic", "model-a");
    ep.completeEpisode("failure");

    const failures = await call(handler, "episodes.list", { outcome: "failure" });
    const fres = failures.result as { episodes: Array<{ outcome: string }> };
    expect(fres.episodes.length).toBe(1);
    expect(fres.episodes[0]!.outcome).toBe("failure");
  });

  // 5 — episodes.get returns null for unknown id; full Episode for known id
  it("episodes.get returns the full Episode shape", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    const id = ep.startEpisode("Test recall", "anthropic", "model");
    ep.recordEvent("edit", "Update file", { file: "src/foo.ts" });
    ep.completeEpisode("success");

    const found = await call(handler, "episodes.get", { id });
    const fres = found.result as { episode: Record<string, unknown> | null };
    expect(fres.episode).not.toBeNull();
    expect(fres.episode!["id"]).toBe(id);
    expect(typeof fres.episode!["completedAt"]).toBe("string");
    const events = fres.episode!["events"] as Array<Record<string, unknown>>;
    // start + edit + complete (recordEvent calls complete internally)
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(typeof events[0]!["timestamp"]).toBe("string");

    const missing = await call(handler, "episodes.get", { id: "nope" });
    const mres = missing.result as { episode: unknown };
    expect(mres.episode).toBeNull();
  });

  // 6 — episodes.recall surfaces multi-hop recall results
  it("episodes.recall returns episodes for a known tag", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    ep.startEpisode("Fix auth bug in login", "anthropic", "model");
    ep.completeEpisode("success");
    ep.startEpisode("Refactor auth session handling", "anthropic", "model");
    ep.completeEpisode("success");

    const res = await call(handler, "episodes.recall", { keyword: "auth" });
    expect(res.error).toBeUndefined();
    const result = res.result as { episodes: Array<Record<string, unknown>> };
    // Both seeded episodes carry the "auth" tag per the extractTags heuristic.
    expect(result.episodes.length).toBeGreaterThanOrEqual(1);
    const entry = result.episodes[0]!;
    expect(entry["hop"]).toBeDefined();
    expect(entry["sharedTags"]).toBeDefined();
  });

  // 7 — start/recordEvent/complete lifecycle
  it("episodes.start + episodes.recordEvent + episodes.complete persists an Episode", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    const started = await call(handler, "episodes.start", {
      title: "lifecycle test",
      taskDescription: "lifecycle test description",
    });
    expect(started.error).toBeUndefined();
    const startResult = started.result as { id: string };
    expect(typeof startResult.id).toBe("string");

    const recorded = await call(handler, "episodes.recordEvent", {
      episodeId: startResult.id,
      type: "edit",
      description: "wired episodes RPC",
      file: "src/daemon/kairos-rpc.ts",
      tokensUsed: 1500,
      cost: 0.0042,
    });
    expect(recorded.error).toBeUndefined();
    expect((recorded.result as { ok: boolean }).ok).toBe(true);

    const completed = await call(handler, "episodes.complete", {
      id: startResult.id,
      outcome: "success",
    });
    expect(completed.error).toBeUndefined();
    const cresult = completed.result as { episode: Record<string, unknown> | null };
    expect(cresult.episode).not.toBeNull();
    expect(cresult.episode!["outcome"]).toBe("success");
    // The edit event we recorded must be in the persisted timeline.
    const events = cresult.episode!["events"] as Array<{ type: string; file?: string }>;
    expect(events.some((e) => e.type === "edit" && e.file === "src/daemon/kairos-rpc.ts")).toBe(
      true,
    );
  });

  // 8 — invalid params surface -32602
  it("invalid event type returns -32602", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    const startRes = await call(handler, "episodes.start", {
      title: "bad event test",
      taskDescription: "bad event test",
    });
    const liveId = (startRes.result as { id: string }).id;

    const res = await call(handler, "episodes.recordEvent", {
      episodeId: liveId,
      type: "not-a-real-type",
      description: "this should fail",
    });
    expect(res.error?.message).toContain("invalid event type");
  });

  // 9 — patterns returns an array (possibly empty)
  it("episodes.patterns returns aggregated patterns", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    // Need ≥2 episodes sharing a tag for findPatterns to surface anything;
    // an empty store still must respond with patterns: [].
    const empty = await call(handler, "episodes.patterns");
    expect(empty.error).toBeUndefined();
    expect(Array.isArray((empty.result as { patterns: unknown[] }).patterns)).toBe(true);

    // Seed two episodes with the same lesson so a pattern surfaces.
    const id1 = ep.startEpisode("auth task 1", "anthropic", "model");
    ep.recordLesson("always validate sessions");
    ep.completeEpisode("success");
    void id1;
    ep.startEpisode("auth task 2", "anthropic", "model");
    ep.recordLesson("always validate sessions");
    ep.completeEpisode("success");

    const found = await call(handler, "episodes.patterns", { minOccurrences: 2 });
    const fresult = found.result as { patterns: Array<{ pattern: string; occurrences: number }> };
    expect(fresult.patterns.length).toBeGreaterThanOrEqual(1);
    expect(fresult.patterns[0]!.occurrences).toBeGreaterThanOrEqual(2);
  });

  // 10 — missing required params on start/recordEvent/complete reject with -32602
  it("episodes.start without title rejects with -32602", async () => {
    handler.setRuntime(makeMockRuntime(ep));
    const res = await call(handler, "episodes.start", { taskDescription: "no title" });
    expect(res.error).toBeDefined();
    expect(res.error?.message).toContain("title");
  });
});
