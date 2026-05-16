/**
 * Research recipes tests.
 *
 * Coverage:
 *   - 4 named recipes pick distinct profiles (1/2/3 backends, 3/5/10/50 hits)
 *   - quickSummary headline is top hit's title
 *   - dedup of hits across backends
 *   - snippets-only mode (no fetchBody) reports a warning
 *   - body fetch + compression integrates correctly
 *   - fetchBody throws are isolated and surfaced as warnings
 *   - empty question rejects
 *   - caller-supplied UrlMap is reused (QB#7)
 *   - runByName dispatches correctly
 */

import { describe, it, expect, vi } from "vitest";
import {
  quickSummary,
  detailed,
  report,
  document,
  runByName,
  _internals,
  type FetchBody,
  type RecipeDeps,
} from "../../src/search/recipes.js";
import {
  honestStubBackend,
  type BackendFn,
  type BackendHit,
  type RouterProviders,
} from "../../src/search/adaptive-router.js";
import { createUrlMap } from "../../src/context/token-juice.js";

// ── Helpers ──────────────────────────────────────────────────

function hit(source: BackendHit["source"], title: string, url: string): BackendHit {
  return Object.freeze({ source, title, url, snippet: `snip:${title}` });
}

function stubBackend(source: BackendHit["source"], titles: readonly string[]): BackendFn {
  return async (_q: string) =>
    Object.freeze(titles.map((t) => hit(source, t, `https://${source}.test/${t}`)));
}

function constantFetchBody(text: string): FetchBody {
  return async (_url: string) => text;
}

// ── Profile shape ───────────────────────────────────────────

describe("recipe profiles", () => {
  it("quickSummary uses 1 backend / 3 hits", () => {
    const p = _internals.PROFILES.quickSummary;
    expect(p.maxBackends).toBe(1);
    expect(p.maxHits).toBe(3);
  });

  it("detailed uses 2 backends / 5 hits", () => {
    const p = _internals.PROFILES.detailed;
    expect(p.maxBackends).toBe(2);
    expect(p.maxHits).toBe(5);
  });

  it("report uses 3 backends / 10 hits", () => {
    const p = _internals.PROFILES.report;
    expect(p.maxBackends).toBe(3);
    expect(p.maxHits).toBe(10);
  });

  it("document uses 3 backends / 50 hits with tighter window", () => {
    const p = _internals.PROFILES.document;
    expect(p.maxBackends).toBe(3);
    expect(p.maxHits).toBe(50);
    expect(p.fragmentWindowSize).toBeLessThanOrEqual(64);
  });

  it("PROFILES is frozen", () => {
    expect(Object.isFrozen(_internals.PROFILES)).toBe(true);
  });
});

// ── quickSummary ────────────────────────────────────────────

describe("quickSummary", () => {
  it("dispatches to a single backend and caps hits at 3", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B", "C", "D", "E"]),
      "stack-overflow": stubBackend("stack-overflow", ["X"]),
    };
    const r = await quickSummary("tallest mountain on earth", { providers });
    // factual preference → web-search first; quickSummary uses maxBackends=1
    expect(r.meta.route.picked.length).toBe(1);
    expect(r.meta.route.picked[0]).toBe("web-search");
    expect(r.hits.length).toBe(3);
  });

  it("headline is the top hit's title", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["FirstTitle", "Second"]),
    };
    const r = await quickSummary("tallest mountain on earth", { providers });
    expect(r.headline).toBe("FirstTitle");
  });

  it("returns frozen result and meta", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["X"]),
    };
    const r = await quickSummary("tallest mountain on earth", { providers });
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.meta)).toBe(true);
    expect(Object.isFrozen(r.hits)).toBe(true);
    expect(Object.isFrozen(r.meta.warnings)).toBe(true);
  });
});

// ── detailed ────────────────────────────────────────────────

describe("detailed", () => {
  it("uses 2 backends and caps at 5 hits with a multi-title headline", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A1", "A2", "A3"]),
      "stack-overflow": stubBackend("stack-overflow", ["B1", "B2", "B3"]),
    };
    const r = await detailed("tallest mountain", { providers });
    expect(r.meta.route.picked.length).toBe(2);
    expect(r.hits.length).toBe(5);
    expect(r.headline).toContain(" · "); // joined titles
  });
});

// ── report ──────────────────────────────────────────────────

describe("report", () => {
  it("uses up to 3 backends and caps at 10 hits", async () => {
    const providers: RouterProviders = {
      github: stubBackend("github", ["g1", "g2", "g3", "g4"]),
      "stack-overflow": stubBackend("stack-overflow", ["s1", "s2", "s3", "s4"]),
      npm: stubBackend("npm", ["n1", "n2", "n3", "n4"]),
    };
    const r = await report("how to implement a parser in typescript", { providers });
    expect(r.meta.route.picked.length).toBe(3);
    expect(r.hits.length).toBe(10);
  });
});

// ── document ────────────────────────────────────────────────

describe("document", () => {
  it("uses 3 backends and accepts up to 50 hits", async () => {
    const titles = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const providers: RouterProviders = {
      github: stubBackend("github", titles),
      "stack-overflow": stubBackend("stack-overflow", titles),
      npm: stubBackend("npm", titles),
    };
    const r = await document("how to implement parser typescript", { providers });
    expect(r.meta.route.picked.length).toBe(3);
    expect(r.hits.length).toBeLessThanOrEqual(50);
  });
});

// ── Dedup ──────────────────────────────────────────────────

describe("dedup of hits", () => {
  it("collapses duplicate URLs across backends", async () => {
    const dup = hit("web-search", "same", "https://same.test/x");
    const dup2 = hit("stack-overflow", "same", "https://same.test/x");
    const providers: RouterProviders = {
      "web-search": async () => Object.freeze([dup, hit("web-search", "u1", "https://w.test/1")]),
      "stack-overflow": async () =>
        Object.freeze([dup2, hit("stack-overflow", "u2", "https://so.test/2")]),
    };
    const r = await detailed("tallest mountain", { providers });
    const urls = r.hits.map((h) => h.url);
    // Same URL should appear at most once.
    const same = urls.filter((u) => u === "https://same.test/x");
    expect(same.length).toBe(1);
  });
});

// ── Snippets-only mode ─────────────────────────────────────

describe("snippets-only mode (no fetchBody)", () => {
  it("returns empty body and a warning when fetchBody is omitted", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["X"]),
    };
    const r = await quickSummary("tallest mountain", { providers });
    expect(r.body).toBe("");
    expect(r.meta.warnings.some((w) => w.includes("fetchBody"))).toBe(true);
    expect(r.meta.hitsFetched).toBe(0);
  });
});

// ── Body fetch + compression ──────────────────────────────

describe("body fetch + compression", () => {
  it("fetches bodies and compresses the joined result", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B", "C"]),
    };
    // Long enough body to exceed quickSummary's minInputBytes (400).
    const bigBody = "lorem ipsum dolor sit amet ".repeat(40);
    const fetchBody = vi.fn(constantFetchBody(bigBody));
    const r = await quickSummary("tallest mountain", { providers, fetchBody });
    expect(fetchBody).toHaveBeenCalledTimes(3);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body).toContain("# A");
    expect(r.meta.hitsFetched).toBe(3);
    expect(r.meta.hitsSkipped).toBe(0);
    expect(r.meta.compression).toBeDefined();
  });

  it("skips a hit when fetchBody returns null", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B"]),
    };
    const fetchBody: FetchBody = async (url) =>
      url.endsWith("A") ? "kept body content".repeat(40) : null;
    const r = await quickSummary("tallest mountain", { providers, fetchBody });
    expect(r.meta.hitsFetched).toBe(1);
    expect(r.meta.hitsSkipped).toBe(1);
  });

  it("captures fetchBody throws as warnings without aborting other fetches", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B"]),
    };
    const fetchBody: FetchBody = async (url) => {
      if (url.endsWith("A")) throw new Error("network down");
      return "kept body content ".repeat(40);
    };
    const r = await quickSummary("tallest mountain", { providers, fetchBody });
    expect(r.meta.hitsFetched).toBe(1);
    expect(r.meta.hitsSkipped).toBe(1);
    expect(r.meta.warnings.some((w) => w.includes("network down"))).toBe(true);
  });

  it("returns empty body when fetchBody returns empty strings only", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B"]),
    };
    const fetchBody: FetchBody = async (_url) => "";
    const r = await quickSummary("tallest mountain", { providers, fetchBody });
    expect(r.body).toBe("");
    expect(r.meta.hitsFetched).toBe(0);
  });
});

// ── Warnings propagation ──────────────────────────────────

describe("warnings — honest stubs and missing providers", () => {
  it("propagates honest-stub reason as a warning", async () => {
    const providers: RouterProviders = {
      arxiv: honestStubBackend("no-api-key"),
      "web-search": stubBackend("web-search", ["fallback"]),
    };
    const r = await report("arxiv preprint about transformers", { providers });
    expect(r.meta.warnings.some((w) => w.includes("no-api-key"))).toBe(true);
  });

  it("warns when no backends return any hits", async () => {
    const providers: RouterProviders = {
      "web-search": async () => Object.freeze([]),
    };
    const r = await quickSummary("tallest mountain", { providers });
    expect(r.meta.warnings.some((w) => w.includes("no hits"))).toBe(true);
  });
});

// ── Caller-owned UrlMap (QB#7) ────────────────────────────

describe("caller-owned UrlMap", () => {
  it("reuses the caller's UrlMap across recipe invocations", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
    };
    const fetchBody = constantFetchBody(
      "see https://example.com/very/long/path/to/some/resource/abc and details ".repeat(15),
    );
    const urlMap = createUrlMap();
    const r1 = await quickSummary("tallest mountain", { providers, fetchBody, urlMap });
    const sizeAfterFirst = urlMap.size();
    const r2 = await quickSummary("tallest mountain again", { providers, fetchBody, urlMap });
    // Same URL across both calls → urlMap should not grow further.
    expect(urlMap.size()).toBe(sizeAfterFirst);
    expect(r1.meta.urlMap).toBe(urlMap);
    expect(r2.meta.urlMap).toBe(urlMap);
  });

  it("creates a fresh UrlMap when caller omits one", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
    };
    const r = await quickSummary("tallest mountain", { providers });
    expect(r.meta.urlMap.size()).toBe(0);
  });
});

// ── Validation ───────────────────────────────────────────

describe("input validation", () => {
  it("rejects an empty question", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", []),
    };
    await expect(quickSummary("", { providers })).rejects.toThrow("non-empty");
    await expect(quickSummary("   ", { providers })).rejects.toThrow("non-empty");
  });
});

// ── runByName ────────────────────────────────────────────

describe("runByName", () => {
  it("dispatches to the named recipe", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B", "C", "D"]),
      "stack-overflow": stubBackend("stack-overflow", ["E", "F", "G"]),
    };
    const r = await runByName("detailed", "tallest mountain", { providers });
    expect(r.meta.recipe).toBe("detailed");
    expect(r.meta.route.picked.length).toBe(2);
  });
});

// ── Options override ─────────────────────────────────────

describe("options override profile defaults", () => {
  it("respects maxBackends override", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
      "stack-overflow": stubBackend("stack-overflow", ["B"]),
    };
    // quickSummary default is 1 — override to 2.
    const r = await quickSummary("tallest mountain", { providers }, { maxBackends: 2 });
    expect(r.meta.route.picked.length).toBe(2);
  });

  it("respects maxHits override", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B", "C", "D", "E"]),
    };
    // quickSummary default is 3 — override to 5.
    const r = await quickSummary("tallest mountain", { providers }, { maxHits: 5 });
    expect(r.hits.length).toBe(5);
  });

  it("clamps maxBackends < 1 up to 1", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
    };
    const r = await quickSummary("tallest mountain", { providers }, { maxBackends: 0 });
    expect(r.meta.route.picked.length).toBe(1);
  });
});

// ── _internals direct ─────────────────────────────────────

describe("_internals", () => {
  it("takeUniqueHits dedupes by URL", () => {
    const routeResult = {
      question: "q",
      classification: { category: "factual" as const, confidence: 0.5, signals: [] as readonly string[] },
      picked: [] as readonly BackendHit["source"][],
      results: [],
      allHits: [
        hit("web-search", "T1", "https://same.test/x"),
        hit("stack-overflow", "T1-dup", "https://same.test/x"),
        hit("web-search", "T2", "https://other.test/y"),
      ],
    } as unknown as Parameters<typeof _internals.takeUniqueHits>[0];
    const picked = _internals.takeUniqueHits(routeResult, 10);
    expect(picked.length).toBe(2);
  });

  it("buildHeadline returns empty string for empty hits", () => {
    expect(_internals.buildHeadline([], "report")).toBe("");
  });

  it("buildHeadline joins multiple titles for non-quickSummary recipes", () => {
    const hits = [
      hit("web-search", "Alpha", "https://a.test/"),
      hit("web-search", "Beta", "https://b.test/"),
    ];
    expect(_internals.buildHeadline(hits, "report")).toBe("Alpha · Beta");
  });

  it("buildHeadline returns single title for quickSummary", () => {
    const hits = [
      hit("web-search", "Alpha", "https://a.test/"),
      hit("web-search", "Beta", "https://b.test/"),
    ];
    expect(_internals.buildHeadline(hits, "quickSummary")).toBe("Alpha");
  });
});
