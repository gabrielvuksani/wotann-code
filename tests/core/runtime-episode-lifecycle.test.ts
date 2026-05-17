/**
 * Regression test for the EpisodicMemory lifecycle wire.
 *
 * Before this fix, `runtime.query()` called `episodicMemory.startEpisode()`
 * at the start of every query but NEVER called `completeEpisode()` — only
 * the daemon RPC handler `episodes.complete` invoked it, and that RPC was
 * never auto-fired by the runtime. Every WOTANN query therefore leaked a
 * permanently "in-progress" episode on disk.
 *
 * The fix wires completion into the existing try/finally at the end of
 * `query()` so:
 *   - successful stream (streamCompleted=true)  → outcome="success"
 *   - abandoned / aborted stream                → outcome="abandoned"
 * In both cases `this.currentEpisodeId` is reset to undefined so the next
 * query starts a fresh episode rather than appending to a stale one.
 *
 * These tests prove the wire fires (or does not) without spinning up the
 * full provider bridge — we stub the bridge so the query loop runs end to
 * end deterministically.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WotannRuntime } from "../../src/core/runtime.js";

// Stub the provider bridge so query() yields deterministic chunks
// without hitting the network. Mirrors the helper in
// tests/core/runtime-wire-invocation.test.ts.
function stubBridge(runtime: WotannRuntime, content: string = "done."): void {
  (
    runtime as unknown as {
      infra: {
        bridge: {
          query: () => AsyncGenerator<
            | { type: "text"; content: string; provider: "anthropic" }
            | { type: "done"; content: string; provider: "anthropic" }
          >;
        };
      };
    }
  ).infra = {
    bridge: {
      async *query() {
        yield { type: "text", content, provider: "anthropic" as const };
        yield { type: "done", content: "", provider: "anthropic" as const };
      },
    },
  };
}

async function drain(gen: AsyncGenerator<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const c of gen) out.push(c);
  return out;
}

// Resolve persisted episodes through the public EpisodicMemory.search()
// API instead of reading the on-disk directory directly. The persist
// path depends on how the runtime constructs the EpisodicMemory (there's
// a cosmetic double-suffix today: `.wotann/episodes/memory/episodes/`),
// but every consumer should reach episodes through the public API.

describe("WotannRuntime episode lifecycle wire", () => {
  let tempDir: string = "";

  afterEach(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function makeTempDir(): string {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-episode-lifecycle-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    return tempDir;
  }

  it("finalizes the in-progress episode after a successful query", async () => {
    const dir = makeTempDir();
    vi.stubEnv("WOTANN_SKIP_CLI_CHECK", "1");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent");
    const runtime = new WotannRuntime({
      workingDir: dir,
      enableMemory: false,
      hookProfile: "standard",
    });
    await runtime.initialize();
    stubBridge(runtime, "answer.");

    const ep = runtime.getEpisodicMemory();
    // Sanity: no persisted episodes before the query runs.
    expect(ep.search({ maxResults: 100 }).length).toBe(0);

    await drain(runtime.query({ prompt: "test prompt" }));

    // After a successful drain, the in-progress slot should be cleared.
    expect(ep.getCurrentEpisode()).toBeNull();

    // Exactly one persisted episode with outcome="success".
    const summaries = ep.search({ maxResults: 100 });
    expect(summaries.length).toBe(1);
    const onlySummary = summaries[0];
    expect(onlySummary).toBeDefined();
    expect(onlySummary?.outcome).toBe("success");

    // The full episode reload should carry the completedAt timestamp.
    const full = onlySummary ? ep.recall(onlySummary.id) : null;
    expect(full).not.toBeNull();
    expect(full?.completedAt).toBeTypeOf("number");
  });

  it("starts a fresh episode for each subsequent query (no leakage across queries)", async () => {
    const dir = makeTempDir();
    vi.stubEnv("WOTANN_SKIP_CLI_CHECK", "1");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent");
    const runtime = new WotannRuntime({
      workingDir: dir,
      enableMemory: false,
      hookProfile: "standard",
    });
    await runtime.initialize();
    stubBridge(runtime, "answer.");

    await drain(runtime.query({ prompt: "first prompt" }));
    await drain(runtime.query({ prompt: "second prompt" }));
    await drain(runtime.query({ prompt: "third prompt" }));

    const ep = runtime.getEpisodicMemory();
    expect(ep.getCurrentEpisode()).toBeNull();

    // Three queries → three persisted episodes, each marked success.
    const summaries = ep.search({ maxResults: 100 });
    expect(summaries.length).toBe(3);
    for (const s of summaries) {
      expect(s.outcome).toBe("success");
    }

    // Each episode should have a unique id (no replays / appends).
    const ids = new Set(summaries.map((s) => s.id));
    expect(ids.size).toBe(3);
  });

  it("finalizes as 'abandoned' when the caller stops consuming the generator", async () => {
    const dir = makeTempDir();
    vi.stubEnv("WOTANN_SKIP_CLI_CHECK", "1");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent");
    const runtime = new WotannRuntime({
      workingDir: dir,
      enableMemory: false,
      hookProfile: "standard",
    });
    await runtime.initialize();
    // Stub a bridge that yields once and then awaits indefinitely so we
    // can break out mid-stream. The caller's .return() triggers the
    // async generator's finally block.
    (
      runtime as unknown as {
        infra: {
          bridge: {
            query: () => AsyncGenerator<
              { type: "text"; content: string; provider: "anthropic" }
            >;
          };
        };
      }
    ).infra = {
      bridge: {
        async *query() {
          yield { type: "text", content: "partial.", provider: "anthropic" as const };
          // Never resolve — caller will break out before the next yield.
          await new Promise<void>(() => {});
        },
      },
    };

    const gen = runtime.query({ prompt: "interrupted prompt" });
    // Pull one chunk, then bail. .return() propagates through every
    // try/finally on the way out, including our episode-finalization.
    const first = await gen.next();
    expect(first.done).toBe(false);
    await gen.return(undefined);

    // After the break, the in-progress slot must be cleared.
    const ep = runtime.getEpisodicMemory();
    expect(ep.getCurrentEpisode()).toBeNull();

    // And the persisted episode is marked "abandoned" — not lost.
    const summaries = ep.search({ maxResults: 100 });
    expect(summaries.length).toBe(1);
    expect(summaries[0]?.outcome).toBe("abandoned");
  });
});
