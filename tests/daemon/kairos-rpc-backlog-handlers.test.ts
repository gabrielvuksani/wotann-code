/**
 * Daemon RPC handlers wired in the backlog-port pass:
 *   - research.run
 *   - skill.optimize_description
 *   - manifest.render
 *   - route.classify
 *
 * These are exercised through KairosRPCHandler.handleMessage so the
 * test runs the REAL JSON-RPC dispatch, not the bare handler. Cross-
 * surface (CLI / desktop / iOS) callers all reach the modules via this
 * path.
 */
import { describe, expect, it } from "vitest";
import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";

let nextId = 1;
async function call(
  handler: KairosRPCHandler,
  method: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  const raw = JSON.stringify({ jsonrpc: "2.0", method, params, id: nextId++ });
  const res = (await handler.handleMessage(raw)) as RPCResponse;
  if ("error" in res && res.error) throw res.error;
  return res.result;
}

describe("research.run", () => {
  it("dual-confidence (default) — returns confidence + diverged shape", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "research.run", {
      query: "test query",
    })) as {
      ok: boolean;
      strategy: string;
      result: { confidence: number; diverged: boolean };
    };
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("dual-confidence");
    expect(typeof r.result.confidence).toBe("number");
    expect(typeof r.result.diverged).toBe("boolean");
  });

  it("iterdrag mode — returns root node with hits + aggregated", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "research.run", {
      query: "alpha and beta",
      strategy: "iterdrag",
      maxDepth: 1,
    })) as {
      ok: boolean;
      root: { question: string; aggregated: string };
    };
    expect(r.ok).toBe(true);
    expect(r.root.question).toBe("alpha and beta");
    expect(r.root.aggregated).toMatch(/Q: alpha and beta/);
  });

  it("rejects empty query with structured error", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "research.run", {})) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/query required/);
  });
});

describe("skill.optimize_description", () => {
  it("returns best variant + eval shape on labeled corpus", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "skill.optimize_description", {
      current: "Helps with stuff",
      positives: [
        "Write a SQL migration",
        "Update the SQL schema",
        "Run a database migration script",
      ],
      negatives: ["Render a React component"],
    })) as {
      ok: boolean;
      best: string;
      bestEval: { f1: number; precision: number; recall: number };
      originalEval: { f1: number };
    };
    expect(r.ok).toBe(true);
    expect(typeof r.best).toBe("string");
    expect(r.bestEval.f1).toBeGreaterThanOrEqual(r.originalEval.f1);
  });

  it("rejects missing current with ok:false", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "skill.optimize_description", {})) as {
      ok: boolean;
      error: string;
    };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/current required/);
  });
});

describe("manifest.render", () => {
  it("rejects missing trajectoryPath", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "manifest.render", {})) as {
      ok: boolean;
      error: string;
    };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/trajectoryPath required/);
  });

  it("rejects path outside ~/.wotann (path traversal guard)", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "manifest.render", {
      trajectoryPath: "/etc/passwd",
    })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/inside ~\/\.wotann/);
  });

  it("rejects missing file with structured error", async () => {
    const handler = new KairosRPCHandler();
    const { homedir } = await import("node:os");
    const { join } = await import("node:path");
    // Use platform path join so the prefix-validator (which canonicalizes
    // with native path semantics) sees the path as "inside ~/.wotann" and
    // then proceeds to the not-found branch — instead of rejecting up
    // front because of mixed-separator drift on Windows.
    const r = (await call(handler, "manifest.render", {
      trajectoryPath: join(
        homedir(),
        ".wotann",
        "trajectories",
        "does-not-exist.json",
      ),
    })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
  });
});

describe("skill.telemetry_record + skill.telemetry_corpus", () => {
  it("records an event then mines a corpus for the same skill", async () => {
    const handler = new KairosRPCHandler();
    const recordResult = (await call(handler, "skill.telemetry_record", {
      sessionId: "test-rpc",
      prompt: "Add a SQL migration via daemon RPC",
      triggered: { skill: "sql-rpc-test", kind: "auto" },
      candidates: [{ skill: "sql-rpc-test", score: 0.9 }],
    })) as { ok: boolean; event?: { triggered?: { skill?: string } } };
    expect(recordResult.ok).toBe(true);
    expect(recordResult.event?.triggered?.skill).toBe("sql-rpc-test");

    const corpusResult = (await call(handler, "skill.telemetry_corpus", {
      skill: "sql-rpc-test",
    })) as {
      ok: boolean;
      positives: string[];
      negatives: string[];
      scanned: number;
    };
    expect(corpusResult.ok).toBe(true);
    expect(corpusResult.positives).toContain("Add a SQL migration via daemon RPC");
  });

  it("rejects telemetry_record missing sessionId", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "skill.telemetry_record", {
      prompt: "missing session",
    })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/sessionId \+ prompt required/);
  });

  it("rejects telemetry_corpus missing skill", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "skill.telemetry_corpus", {})) as {
      ok: boolean;
      error: string;
    };
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/skill required/);
  });

  it("telemetry_mark_outcome accepts ok|regret|unknown and rejects others", async () => {
    const handler = new KairosRPCHandler();
    // Valid outcome
    const okResp = (await call(handler, "skill.telemetry_mark_outcome", {
      sessionId: "rpc-mark-test",
      outcome: "regret",
    })) as { ok: boolean; patched: boolean };
    expect(okResp.ok).toBe(true);
    // Invalid outcome
    const badResp = (await call(handler, "skill.telemetry_mark_outcome", {
      sessionId: "rpc-mark-test",
      outcome: "garbage",
    })) as { ok: boolean; error: string };
    expect(badResp.ok).toBe(false);
    expect(badResp.error).toMatch(/ok.*regret.*unknown/);
    // Missing sessionId
    const missingResp = (await call(handler, "skill.telemetry_mark_outcome", {
      outcome: "ok",
    })) as { ok: boolean; error: string };
    expect(missingResp.ok).toBe(false);
    expect(missingResp.error).toMatch(/sessionId required/);
  });
});

describe("effort.classify (effort-cascade tier classifier)", () => {
  it("classifies a long-reasoning prompt as high tier", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "effort.classify", {
      prompt: "Please derive the optimal algorithm step by step",
    })) as { ok: boolean; tier: string; ladder: readonly string[] };
    expect(r.ok).toBe(true);
    expect(r.tier).toBe("high");
    expect(r.ladder).toEqual(["minimal", "low", "medium", "high"]);
  });

  it("respects minTier hint", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "effort.classify", {
      prompt: "rename",
      minTier: "medium",
    })) as { ok: boolean; tier: string };
    expect(r.tier).toBe("medium");
  });

  it("respects bump", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "effort.classify", {
      prompt: "rename this file",
      bump: true,
    })) as { ok: boolean; tier: string };
    // rename short prompt → minimal; bump → low
    expect(r.tier).toBe("low");
  });

  it("rejects missing prompt", async () => {
    const handler = new KairosRPCHandler();
    const r = (await call(handler, "effort.classify", {})) as {
      ok: boolean;
      error: string;
    };
    expect(r.ok).toBe(false);
  });
});
