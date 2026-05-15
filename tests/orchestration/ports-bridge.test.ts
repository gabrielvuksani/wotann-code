/**
 * Unit tests for src/orchestration/ports-bridge.ts — the bridge functions
 * that wrap the 4 zombie ports (chatdev, deer-flow, mem0-graph,
 * scrapling) with dependency injection so the daemon RPC handlers can
 * call them with JSON-only payloads.
 *
 * Coverage philosophy (>= 10 tests, with stub primitives):
 *   - Each bridge function exercised in both happy + failure paths.
 *   - Stub runtimes / stub search providers prove DI works end-to-end.
 *   - QB#3 honest-stub policy verified: malformed input ⇒ ok:false with
 *     a verbatim `reason`. Never silent success.
 *
 * Tests run against the REAL CODE PATH (QB#14) — every bridge function
 * is imported directly; no hand-rolled fakes substitute for the bridge.
 */

import { describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  runChatDevWaterfall,
  runDeerFlowResearch,
  ingestTextToMemGraph,
  adaptiveLocateOnDom,
  _testOnly,
  type RuntimeConverseRef,
  type DomSnapshot,
} from "../../src/orchestration/ports-bridge.js";

import type { SearchProvider, SearchHit } from "../../src/intelligence/research-loops/strategies/base-strategy.js";

// ── Stub primitives ────────────────────────────────────

/**
 * Echo runtime — every call returns a deterministic string built from
 * the prompt + system prompt. Lets tests assert that the bridge wired
 * up the runtime correctly.
 */
function echoRuntime(): RuntimeConverseRef {
  return {
    complete: async (prompt, systemPrompt) => {
      // Truncate aggressively so transcripts stay manageable.
      return `[echo|sys=${systemPrompt.length}|prompt=${prompt.slice(0, 40)}]`;
    },
  };
}

/** Failing runtime — every call throws. Tests QB#10 verbatim error path. */
function failingRuntime(message: string): RuntimeConverseRef {
  return {
    complete: async () => {
      throw new Error(message);
    },
  };
}

/**
 * Fixed-hits search provider — returns the supplied hits on every query.
 * Lets tests assert evidence collection works.
 */
function fixedSearchProvider(hits: readonly SearchHit[]): SearchProvider {
  return async () => hits;
}

/** Failing search provider — throws on every query. */
function failingSearchProvider(message: string): SearchProvider {
  return async () => {
    throw new Error(message);
  };
}

// ── ChatDev waterfall bridge ───────────────────────────

describe("ports-bridge: runChatDevWaterfall (fixture mode)", () => {
  it("returns ok:true and mode=fixture when no runtime is supplied", async () => {
    const result = await runChatDevWaterfall(undefined, "design a CLI tool");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe("fixture");
    expect(result.result.ok).toBe(true);
    if (!result.result.ok) return;
    // Default waterfall has 5 phases.
    expect(result.result.phases.length).toBe(5);
  });

  it("forceFixture wins even when a runtime is supplied", async () => {
    const result = await runChatDevWaterfall(undefined, "design a thing", {
      runtime: echoRuntime(),
      forceFixture: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe("fixture");
  });

  it("rejects empty query with ok:false and a verbatim reason (QB#3)", async () => {
    const result = await runChatDevWaterfall(undefined, "");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/non-empty/);
  });

  it("rejects unknown role id in a custom phase spec", async () => {
    const result = await runChatDevWaterfall(
      {
        phases: [
          {
            id: "p1",
            description: "test",
            initiatorId: "ceo",
            responderId: "definitely-not-a-real-role",
          },
        ],
      },
      "seed",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/unknown role id/);
  });
});

describe("ports-bridge: runChatDevWaterfall (runtime mode)", () => {
  it("uses the supplied runtime ref on every phase", async () => {
    const result = await runChatDevWaterfall(undefined, "seed query", {
      runtime: echoRuntime(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe("runtime");
    expect(result.result.ok).toBe(true);
    if (!result.result.ok) return;
    // Each phase output should be an echo blob (the runtime stub).
    const lastPhase = result.result.phases[result.result.phases.length - 1];
    expect(lastPhase?.artifact).toContain("[echo|");
  });

  it("surfaces runtime errors verbatim per QB#10 (phase fails, run aborts)", async () => {
    const result = await runChatDevWaterfall(undefined, "seed", {
      runtime: failingRuntime("provider hung up"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The waterfall returns ok:false at the FIRST phase.
    expect(result.result.ok).toBe(false);
    if (result.result.ok) return;
    expect(result.result.reason).toContain("provider hung up");
  });

  it("respects a custom phase spec referencing valid role ids", async () => {
    const result = await runChatDevWaterfall(
      {
        phases: [
          { id: "kickoff", description: "x", initiatorId: "ceo", responderId: "cpo" },
          { id: "build", description: "y", initiatorId: "cto", responderId: "programmer" },
        ],
        globalCharter: "test-charter",
      },
      "seed",
      { runtime: echoRuntime() },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.ok).toBe(true);
    if (!result.result.ok) return;
    expect(result.result.phases.length).toBe(2);
    expect(result.result.phases[0]?.phaseId).toBe("ceo->cpo");
    expect(result.result.phases[1]?.phaseId).toBe("cto->programmer");
  });
});

// ── deer-flow research bridge ──────────────────────────

describe("ports-bridge: runDeerFlowResearch", () => {
  it("rejects empty query with ok:false (QB#3)", async () => {
    const result = await runDeerFlowResearch("");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/non-empty/);
  });

  it("returns ok:false when no search provider is supplied (QB#3 — research without retrieval is hallucination)", async () => {
    const result = await runDeerFlowResearch("what is X?");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/search provider/);
  });

  it("runs the fixture pipeline when forceFixture:true (deterministic)", async () => {
    const result = await runDeerFlowResearch("what is X?", { forceFixture: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mode).toBe("fixture");
    expect(result.outcome.ok).toBe(true);
    if (!result.outcome.ok) return;
    expect(result.outcome.report.synthesis).toContain("[fixture-reporter]");
  });

  it("runs the real research pipeline with a stub search provider (no runtime)", async () => {
    const hits: readonly SearchHit[] = [
      { title: "Hit One", url: "https://example.com/1", snippet: "snippet one" },
      { title: "Hit Two", url: "https://example.com/2", snippet: "snippet two" },
    ];
    const result = await runDeerFlowResearch("what is X?", {
      searchProvider: fixedSearchProvider(hits),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.outcome.ok).toBe(true);
    if (!result.outcome.ok) return;
    expect(result.outcome.report.findings.length).toBeGreaterThan(0);
    const evidence = result.outcome.report.findings[0]?.evidence ?? [];
    expect(evidence.length).toBe(2);
    expect(evidence[0]?.source).toBe("https://example.com/1");
  });

  it("stamps search-provider errors as findings.error per QB#10", async () => {
    const result = await runDeerFlowResearch("what is X?", {
      searchProvider: failingSearchProvider("provider 500"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.outcome.ok).toBe(true);
    if (!result.outcome.ok) return;
    const errors = result.outcome.report.findings.map((f) => f.error).filter((e) => e !== null);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("provider 500");
  });

  it("uses the runtime to plan + summarise when both runtime + search are supplied", async () => {
    const hits: readonly SearchHit[] = [
      { title: "H1", url: "https://example.com", snippet: "a fact" },
    ];
    const result = await runDeerFlowResearch("what is X?", {
      searchProvider: fixedSearchProvider(hits),
      runtime: echoRuntime(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.outcome.ok).toBe(true);
    if (!result.outcome.ok) return;
    // The reporter is runtime-driven so synthesis should be the echo.
    expect(result.outcome.report.synthesis).toContain("[echo|");
    // Findings should have non-empty summaries (also from echo).
    expect(result.outcome.report.findings[0]?.summary).toContain("[echo|");
  });

  it("tryParseSubQuestions extracts a JSON array and respects max", () => {
    const raw = `Sure! Here's some sub-questions: [
      {"id":"a","text":"first","rationale":"r1"},
      {"id":"b","text":"second","rationale":"r2"},
      {"id":"c","text":"third","rationale":"r3"}
    ] thanks!`;
    const parsed = _testOnly.tryParseSubQuestions(raw, 2);
    expect(parsed.length).toBe(2);
    expect(parsed[0]?.id).toBe("a");
    expect(parsed[1]?.id).toBe("b");
  });

  it("tryParseSubQuestions returns empty array on malformed JSON", () => {
    const parsed = _testOnly.tryParseSubQuestions("not a json blob at all", 5);
    expect(parsed.length).toBe(0);
  });
});

// ── mem0 graph memory bridge ───────────────────────────

describe("ports-bridge: ingestTextToMemGraph", () => {
  it("rejects non-string text with a verbatim reason (QB#3)", async () => {
    const result = await ingestTextToMemGraph(123 as unknown as string);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/string/);
  });

  it("returns empty triples for an empty string (honest no-op)", async () => {
    const result = await ingestTextToMemGraph("");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.triples.length).toBe(0);
    expect(result.entitiesAdded).toBe(0);
    expect(result.persisted).toBe(false);
  });

  it("extracts pattern-based triples from a sentence", async () => {
    const text = "Alice works at Acme. Bob knows Alice.";
    const result = await ingestTextToMemGraph(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.triples.length).toBeGreaterThanOrEqual(2);
    expect(result.entitiesAdded).toBeGreaterThan(0);
    expect(result.edgesAdded).toBeGreaterThan(0);
  });

  it("returns neighborhoods for each distinct subject", async () => {
    const text = "Alice knows Bob. Alice works at Acme.";
    const result = await ingestTextToMemGraph(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Alice is the subject of both triples, so we get one neighborhood for her.
    const aliceNbh = result.neighborhoods.find((n) => n.entityId === "alice");
    expect(aliceNbh).toBeDefined();
    expect(aliceNbh!.edges.length).toBeGreaterThanOrEqual(2);
  });

  it("persists to disk when persist:true and rehydrates on a second call", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ports-bridge-mem-"));
    const path = join(dir, "mem-graph.json");
    const first = await ingestTextToMemGraph("Alice knows Bob.", {
      persist: true,
      persistencePath: path,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.persisted).toBe(true);
    // File should now exist with both entities serialised.
    const raw = await readFile(path, "utf8");
    const snap = JSON.parse(raw) as { entities: unknown[]; edges: unknown[] };
    expect(snap.entities.length).toBeGreaterThanOrEqual(2);
    expect(snap.edges.length).toBeGreaterThanOrEqual(1);
    // Second call rehydrates and adds new info — total should grow.
    const second = await ingestTextToMemGraph("Bob manages Carol.", {
      persist: true,
      persistencePath: path,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const raw2 = await readFile(path, "utf8");
    const snap2 = JSON.parse(raw2) as { entities: unknown[]; edges: unknown[] };
    // Carol joined the graph.
    expect(snap2.entities.length).toBeGreaterThan(snap.entities.length);
  });
});

// ── scrapling adaptive locate bridge ───────────────────

const SAMPLE_SNAPSHOT: DomSnapshot = {
  root: {
    tag: "html",
    children: [
      {
        tag: "body",
        children: [
          {
            tag: "div",
            classes: ["container"],
            children: [
              { tag: "h1", classes: ["title"], text: "Welcome" },
              { tag: "p", classes: ["lead"], text: "This is the lead paragraph." },
              {
                tag: "ul",
                classes: ["nav"],
                children: [
                  { tag: "li", text: "Home" },
                  { tag: "li", text: "About" },
                  { tag: "li", text: "Contact" },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};

describe("ports-bridge: adaptiveLocateOnDom", () => {
  it("rejects a snapshot with no root", async () => {
    const result = await adaptiveLocateOnDom(
      { root: null as unknown as DomSnapshot["root"] },
      { label: "x" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/root/);
  });

  it("locates a node by selector and saves a fingerprint (one-shot mode)", async () => {
    const result = await adaptiveLocateOnDom(SAMPLE_SNAPSHOT, {
      label: "page-title",
      selector: "h1.title",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.node.tag).toBe("h1");
    expect(result.node.classes).toContain("title");
    expect(result.node.textPreview).toBe("Welcome");
    expect(result.viaOriginalSelector).toBe(true);
    expect(result.score).toBeGreaterThan(0);
  });

  it("returns ok:false when a selector matches nothing", async () => {
    const result = await adaptiveLocateOnDom(SAMPLE_SNAPSHOT, {
      label: "missing",
      selector: ".does-not-exist",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/matched no nodes/);
  });

  it("locates via the seeds pre-population (no per-call selector)", async () => {
    const result = await adaptiveLocateOnDom(
      {
        ...SAMPLE_SNAPSHOT,
        seeds: [{ label: "lead-para", selector: "p.lead" }],
      },
      { label: "lead-para" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.node.tag).toBe("p");
    expect(result.node.textPreview).toContain("This is the lead");
  });

  it("returns ok:false when no selector and no seed for the label", async () => {
    const result = await adaptiveLocateOnDom(SAMPLE_SNAPSHOT, {
      label: "never-seen",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/no selector supplied/);
  });

  it("descendant selectors (space combinator) work", async () => {
    const result = await adaptiveLocateOnDom(SAMPLE_SNAPSHOT, {
      label: "nav-item",
      selector: "ul.nav li",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.node.tag).toBe("li");
  });

  it("internal querySelectorAll handles tag-only selectors", () => {
    const { all } = _testOnly.buildBridgeTree(SAMPLE_SNAPSHOT);
    const lis = _testOnly.querySelectorAll(all, "li");
    expect(lis.length).toBe(3);
  });
});

// ── adapter / helper round-trip ────────────────────────

describe("ports-bridge: _testOnly helpers", () => {
  it("buildBridgeTree produces a parent chain with sibling indices", () => {
    const { root, all } = _testOnly.buildBridgeTree(SAMPLE_SNAPSHOT);
    expect(root.tag).toBe("html");
    expect(all.length).toBeGreaterThan(5);
    // Find one of the li elements and walk up.
    const li = all.find((n) => n.tag === "li");
    expect(li).toBeDefined();
    let depth = 0;
    let cur = li ?? null;
    while (cur?.parent) {
      cur = cur.parent;
      depth++;
    }
    expect(depth).toBeGreaterThanOrEqual(3);
  });

  it("snapshotStore round-trips entities and edges added via mem0 ingestText", async () => {
    const result = await ingestTextToMemGraph("Alice knows Bob.");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The bridge built its own store; we don't have access to it after
    // the call. The persist:true path proves round-trip — already covered.
    // Here we just confirm snapshotStore is a callable on a fresh store.
    expect(typeof _testOnly.snapshotStore).toBe("function");
    expect(typeof _testOnly.loadGraphSnapshot).toBe("function");
  });
});
