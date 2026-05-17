/**
 * Tests for the `wotann episodes` CLI surface.
 *
 * Two code paths exercised:
 *   - In-process (`listEpisodesDirect`, etc.) — runs against a real
 *     EpisodicMemory instance seeded in a tmp dir. Verifies DTO shape,
 *     ISO timestamps, outcome filtering.
 *   - RPC bridge (`listEpisodesViaRpc`, etc.) — runs against a tiny mock
 *     `EpisodesRpcDispatch` so we exercise the JSON-RPC envelope and error
 *     path without spinning up a daemon. Memory #12240 confirmed the
 *     feature exists but had ZERO surface; these tests pin the surface.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EpisodicMemory } from "../../src/memory/episodic-memory.js";
import {
  listEpisodesDirect,
  getEpisodeDirect,
  recallEpisodesDirect,
  patternsDirect,
  listEpisodesViaRpc,
  getEpisodeViaRpc,
  recallEpisodesViaRpc,
  patternsViaRpc,
  formatEpisodeList,
  formatPatterns,
  type EpisodesRpcDispatch,
} from "../../src/cli/commands/episodes.js";

// ── Tests ──────────────────────────────────────────────────

describe("wotann episodes (direct mode)", () => {
  let tmp: string;
  let ep: EpisodicMemory;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-episodes-cli-"));
    ep = new EpisodicMemory(tmp);
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("listEpisodesDirect surfaces ISO timestamps + DTO shape", () => {
    const id = ep.startEpisode("Implement auth login", "anthropic", "model");
    ep.completeEpisode("success");

    const res = listEpisodesDirect(ep);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.length).toBe(1);
    const first = res.data[0]!;
    expect(first.id).toBe(id);
    expect(first.outcome).toBe("success");
    expect(first.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Array.isArray(first.tags)).toBe(true);
  });

  it("listEpisodesDirect filters by outcome", () => {
    ep.startEpisode("good", "anthropic", "model");
    ep.completeEpisode("success");
    ep.startEpisode("bad", "anthropic", "model");
    ep.completeEpisode("failure");

    const failures = listEpisodesDirect(ep, { outcome: "failure" });
    expect(failures.ok).toBe(true);
    if (!failures.ok) return;
    expect(failures.data.length).toBe(1);
    expect(failures.data[0]!.outcome).toBe("failure");
  });

  it("getEpisodeDirect returns the full Episode + null for unknown", () => {
    const id = ep.startEpisode("session", "anthropic", "model");
    ep.recordEvent("edit", "wrote some code", { file: "src/foo.ts" });
    ep.completeEpisode("success");

    const found = getEpisodeDirect(ep, { id });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.data).not.toBeNull();
    expect(found.data!.id).toBe(id);
    expect(found.data!.events.some((e) => e.file === "src/foo.ts")).toBe(true);

    const missing = getEpisodeDirect(ep, { id: "nope" });
    expect(missing.ok).toBe(true);
    if (!missing.ok) return;
    expect(missing.data).toBeNull();
  });

  it("recallEpisodesDirect surfaces multi-hop recall results", () => {
    ep.startEpisode("auth login refactor", "anthropic", "model");
    ep.completeEpisode("success");
    ep.startEpisode("auth session bug fix", "anthropic", "model");
    ep.completeEpisode("success");

    const res = recallEpisodesDirect(ep, { keyword: "auth" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.length).toBeGreaterThanOrEqual(1);
    expect(res.data[0]!.hop).toBeGreaterThanOrEqual(0);
  });

  it("patternsDirect honors min-occurrences", () => {
    ep.startEpisode("auth task 1", "anthropic", "model");
    ep.recordLesson("always validate sessions");
    ep.completeEpisode("success");
    ep.startEpisode("auth task 2", "anthropic", "model");
    ep.recordLesson("always validate sessions");
    ep.completeEpisode("success");

    const res = patternsDirect(ep, { minOccurrences: 2 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.some((p) => p.occurrences >= 2)).toBe(true);
  });

  it("formatEpisodeList renders an empty-state for no episodes", () => {
    const res = listEpisodesDirect(ep);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const out = formatEpisodeList(res.data);
    expect(out).toContain("No episodes");
  });

  it("formatPatterns renders no-patterns message", () => {
    expect(formatPatterns([])).toContain("No recurring patterns");
  });
});

describe("wotann episodes (RPC bridge)", () => {
  it("listEpisodesViaRpc forwards params to the dispatcher", async () => {
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const rpc: EpisodesRpcDispatch = {
      call: async (method, params) => {
        calls.push({ method, params });
        return { episodes: [] };
      },
    };
    const res = await listEpisodesViaRpc(rpc, { outcome: "success", limit: 5 });
    expect(res.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]!.method).toBe("episodes.list");
    expect(calls[0]!.params).toMatchObject({ outcome: "success", limit: 5 });
  });

  it("listEpisodesViaRpc returns ok:false on RPC throw", async () => {
    const rpc: EpisodesRpcDispatch = {
      call: async () => {
        throw new Error("daemon not running");
      },
    };
    const res = await listEpisodesViaRpc(rpc);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toContain("daemon not running");
  });

  it("getEpisodeViaRpc validates id parameter", async () => {
    const rpc: EpisodesRpcDispatch = {
      call: async () => ({ episode: null }),
    };
    const res = await getEpisodeViaRpc(rpc, { id: "" });
    expect(res.ok).toBe(false);
  });

  it("recallEpisodesViaRpc rejects empty keyword without RPC call", async () => {
    let called = false;
    const rpc: EpisodesRpcDispatch = {
      call: async () => {
        called = true;
        return { episodes: [] };
      },
    };
    const res = await recallEpisodesViaRpc(rpc, { keyword: "   " });
    expect(res.ok).toBe(false);
    expect(called).toBe(false);
  });

  it("patternsViaRpc forwards optional outcome + minOccurrences", async () => {
    const calls: Array<{ params?: Record<string, unknown> }> = [];
    const rpc: EpisodesRpcDispatch = {
      call: async (_method, params) => {
        calls.push({ params });
        return { patterns: [] };
      },
    };
    const res = await patternsViaRpc(rpc, { outcome: "success", minOccurrences: 3 });
    expect(res.ok).toBe(true);
    expect(calls[0]!.params).toMatchObject({ outcome: "success", minOccurrences: 3 });
  });
});
