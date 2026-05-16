/**
 * Adaptive Search Router tests.
 *
 * Coverage:
 *   - classify() recognizes factual / academic / news / code / multimedia
 *   - pickBackends() honours category preference and maxBackends
 *   - route() dispatches in parallel, isolates per-backend failures
 *   - honestStubBackend() flows through as `status: "skipped"` + reason
 *   - forceCategory option overrides classification
 *   - missing providers reported as `skipped` with `reason`
 *   - per-call state isolation (QB#7)
 */

import { describe, it, expect } from "vitest";
import {
  classify,
  pickBackends,
  route,
  honestStubBackend,
  _internals,
  type BackendFn,
  type BackendHit,
  type RouterProviders,
} from "../../src/search/adaptive-router.js";

// ── Helpers ──────────────────────────────────────────────────

function hit(source: BackendHit["source"], title: string, url: string): BackendHit {
  return Object.freeze({ source, title, url, snippet: `snippet for ${title}` });
}

function stubBackend(source: BackendHit["source"], titles: readonly string[]): BackendFn {
  return async (_q: string) =>
    Object.freeze(titles.map((t) => hit(source, t, `https://${source}.test/${t}`)));
}

function throwingBackend(message: string): BackendFn {
  return async (_q: string) => {
    throw new Error(message);
  };
}

// ── classify() ──────────────────────────────────────────────

describe("classify — factual default", () => {
  it("falls back to factual with 0.5 confidence on empty signal text", () => {
    const c = classify("tallest mountain on earth");
    expect(c.category).toBe("factual");
    expect(c.confidence).toBe(0.5);
    expect(c.signals.length).toBe(0);
  });

  it("returns factual even for one-word queries", () => {
    const c = classify("Eiffel");
    expect(c.category).toBe("factual");
  });
});

describe("classify — academic", () => {
  it("recognizes 'arxiv' as strong academic signal", () => {
    const c = classify("Find me a paper on arxiv about transformers");
    expect(c.category).toBe("academic");
    expect(c.confidence).toBeGreaterThan(0.4);
    expect(c.signals.some((s) => s.startsWith("academic:"))).toBe(true);
  });

  it("recognizes 'doi' + 'preprint' as academic", () => {
    const c = classify("preprint with a doi citation");
    expect(c.category).toBe("academic");
  });
});

describe("classify — news", () => {
  it("recognizes 'breaking news today' as news", () => {
    const c = classify("breaking news today about elections");
    expect(c.category).toBe("news");
  });

  it("recognizes 'latest announcement this week'", () => {
    const c = classify("latest announcement this week");
    expect(c.category).toBe("news");
  });
});

describe("classify — code", () => {
  it("recognizes 'how to implement' + 'github' as code", () => {
    const c = classify("how to implement a parser in typescript on github");
    expect(c.category).toBe("code");
  });

  it("recognizes 'stack trace' + 'exception' as code", () => {
    const c = classify("python stack trace from this exception");
    expect(c.category).toBe("code");
  });

  it("recognizes 'npm' and 'package' as code", () => {
    const c = classify("which npm package handles dates");
    expect(c.category).toBe("code");
  });
});

describe("classify — multimedia", () => {
  it("recognizes 'youtube video'", () => {
    const c = classify("show me a youtube video tutorial");
    expect(c.category).toBe("multimedia");
  });

  it("recognizes 'screenshot of an image'", () => {
    const c = classify("screenshot of an image showing the bug");
    expect(c.category).toBe("multimedia");
  });
});

describe("classify — winner selection on overlapping signals", () => {
  it("picks the highest-weight category when signals overlap", () => {
    // "arxiv" weight 5 vs "code" weight 4 (github) — academic wins.
    const c = classify("github arxiv preprint about parsers");
    expect(c.category).toBe("academic");
  });

  it("returns frozen result", () => {
    const c = classify("anything");
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.signals)).toBe(true);
  });
});

// ── pickBackends() ─────────────────────────────────────────

describe("pickBackends", () => {
  it("returns only registered providers in preference order", () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", []),
      github: stubBackend("github", []),
    };
    const picked = pickBackends("code", providers, 3);
    // code preference: github, stack-overflow, npm, pypi, web-search
    expect(picked).toEqual(["github", "web-search"]);
  });

  it("caps the number of picked backends at max", () => {
    const providers: RouterProviders = {
      github: stubBackend("github", []),
      "stack-overflow": stubBackend("stack-overflow", []),
      npm: stubBackend("npm", []),
      pypi: stubBackend("pypi", []),
    };
    const picked = pickBackends("code", providers, 2);
    expect(picked.length).toBe(2);
    expect(picked[0]).toBe("github");
    expect(picked[1]).toBe("stack-overflow");
  });

  it("returns empty array when no providers are registered", () => {
    const picked = pickBackends("factual", {}, 3);
    expect(picked).toEqual([]);
  });

  it("returns frozen array", () => {
    const providers: RouterProviders = { "web-search": stubBackend("web-search", []) };
    const picked = pickBackends("factual", providers, 3);
    expect(Object.isFrozen(picked)).toBe(true);
  });
});

// ── route() ─────────────────────────────────────────────────

describe("route — happy paths", () => {
  it("dispatches to picked backends and accumulates hits", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A", "B"]),
      "stack-overflow": stubBackend("stack-overflow", ["C"]),
    };
    const r = await route("tallest mountain on earth", providers);
    expect(r.classification.category).toBe("factual");
    expect(r.picked).toContain("web-search");
    expect(r.allHits.length).toBeGreaterThanOrEqual(2);
    for (const result of r.results) {
      if (result.status === "ok") expect(result.hits.length).toBeGreaterThan(0);
    }
  });

  it("respects maxBackends option", async () => {
    const providers: RouterProviders = {
      github: stubBackend("github", ["A"]),
      "stack-overflow": stubBackend("stack-overflow", ["B"]),
      npm: stubBackend("npm", ["C"]),
      pypi: stubBackend("pypi", ["D"]),
    };
    const r = await route("how to implement a parser", providers, { maxBackends: 2 });
    expect(r.picked.length).toBe(2);
  });

  it("honours forceCategory override", async () => {
    const providers: RouterProviders = {
      arxiv: stubBackend("arxiv", ["paper"]),
      "web-search": stubBackend("web-search", ["snippet"]),
    };
    const r = await route("anything at all", providers, { forceCategory: "academic" });
    expect(r.classification.category).toBe("academic");
    expect(r.classification.confidence).toBe(1.0);
    expect(r.picked).toContain("arxiv");
  });
});

describe("route — failure isolation", () => {
  it("isolates a backend throw — other backends still report ok", async () => {
    const providers: RouterProviders = {
      "web-search": throwingBackend("boom"),
      "stack-overflow": stubBackend("stack-overflow", ["ok"]),
    };
    const r = await route("factual question", providers);
    const ws = r.results.find((x) => x.backend === "web-search");
    const so = r.results.find((x) => x.backend === "stack-overflow");
    expect(ws?.status).toBe("error");
    expect(ws?.error).toBe("boom");
    expect(so?.status).toBe("ok");
    expect(so?.hits.length).toBe(1);
  });

  it("captures non-Error throws as strings", async () => {
    const providers: RouterProviders = {
      "web-search": async () => {
        throw "string-error";
      },
      "stack-overflow": stubBackend("stack-overflow", ["ok"]),
    };
    const r = await route("factual", providers);
    const ws = r.results.find((x) => x.backend === "web-search");
    expect(ws?.status).toBe("error");
    expect(ws?.error).toBe("string-error");
  });
});

describe("route — honest stubs", () => {
  it("returns status=skipped with the stub's reason", async () => {
    const providers: RouterProviders = {
      arxiv: honestStubBackend("no-api-key"),
      "web-search": stubBackend("web-search", ["fallback"]),
    };
    const r = await route("arxiv paper on transformers", providers);
    const a = r.results.find((x) => x.backend === "arxiv");
    expect(a?.status).toBe("skipped");
    expect(a?.reason).toBe("no-api-key");
    expect(a?.hits.length).toBe(0);
  });

  it("flags a provider that is not registered at all", async () => {
    const providers: RouterProviders = {
      // arxiv preference is first but not registered
      "web-search": stubBackend("web-search", ["fallback"]),
    };
    const r = await route("arxiv paper on transformers", providers);
    // arxiv was skipped at pickBackends because it's missing — confirm no
    // arxiv entry in picked. web-search picked up.
    expect(r.picked).not.toContain("arxiv");
    expect(r.picked).toContain("web-search");
  });

  it("each stub carries its own reason — no shared state (QB#7)", async () => {
    const stubA = honestStubBackend("reason-A");
    const stubB = honestStubBackend("reason-B");
    const hitsA = await stubA("q1");
    const hitsB = await stubB("q2");
    expect(_internals.readStubReason(hitsA)).toBe("reason-A");
    expect(_internals.readStubReason(hitsB)).toBe("reason-B");
  });
});

describe("route — defensive defaults", () => {
  it("maxBackends < 1 clamps up to 1", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
    };
    const r = await route("factual", providers, { maxBackends: 0 });
    expect(r.picked.length).toBe(1);
  });

  it("returns frozen RouteResult", async () => {
    const providers: RouterProviders = {
      "web-search": stubBackend("web-search", ["A"]),
    };
    const r = await route("factual", providers);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.results)).toBe(true);
    expect(Object.isFrozen(r.allHits)).toBe(true);
  });

  it("returns empty results array when no providers match the category", async () => {
    const r = await route("factual question", {});
    expect(r.results).toEqual([]);
    expect(r.allHits).toEqual([]);
  });
});

// ── _internals direct ────────────────────────────────────────

describe("_internals — direct exercising", () => {
  it("CATEGORY_RULES has 4 explicit categories (factual is default)", () => {
    const cats = _internals.CATEGORY_RULES.map((r) => r.category);
    expect(cats).toContain("academic");
    expect(cats).toContain("news");
    expect(cats).toContain("code");
    expect(cats).toContain("multimedia");
  });

  it("PREFERENCES covers all 5 buckets", () => {
    expect(_internals.PREFERENCES.factual.length).toBeGreaterThan(0);
    expect(_internals.PREFERENCES.academic.length).toBeGreaterThan(0);
    expect(_internals.PREFERENCES.news.length).toBeGreaterThan(0);
    expect(_internals.PREFERENCES.code.length).toBeGreaterThan(0);
    expect(_internals.PREFERENCES.multimedia.length).toBeGreaterThan(0);
  });

  it("readStubReason returns undefined for untagged arrays", () => {
    expect(_internals.readStubReason([])).toBeUndefined();
    expect(_internals.readStubReason([hit("web-search", "t", "u")])).toBeUndefined();
  });
});
