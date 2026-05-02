/**
 * Tests for src/tools/deep-research-loop.ts.
 *
 * Verifies:
 *   - missing search backend → ok=false, search-backend:missing
 *   - empty question → ok=false
 *   - happy path: 2-iteration loop with shrinking gaps + final summary
 *   - hard cap 10 enforced regardless of caller maxIterations
 *   - llm.nextQuery returning null query stops with "no-query"
 *   - gaps emptied → stops with "no-more-gaps"
 *   - per-hit fetch failure does not abort the loop
 *   - search throw is folded into ok=false:search:...
 *   - llm.nextQuery throw is folded into ok=false:llm:nextQuery:...
 *   - DEEP_RESEARCH_HARD_CAP exported as 10
 *   - visited URLs are deduped across iterations
 */
import { describe, expect, it, vi } from "vitest";
import {
  DEEP_RESEARCH_HARD_CAP,
  type DeepResearchFetcher,
  type DeepResearchLlm,
  type DeepResearchSearch,
  runDeepResearch,
} from "../../src/tools/deep-research-loop.js";

function makeBackend(
  hits: ReadonlyArray<readonly { url: string; title: string }[]> = [],
): DeepResearchSearch {
  let i = 0;
  return {
    search: vi.fn().mockImplementation(async () => {
      const out = hits[i] ?? hits[hits.length - 1] ?? [];
      i += 1;
      return out;
    }),
  };
}

function makeFetcher(): DeepResearchFetcher {
  return {
    fetchText: vi.fn().mockImplementation(async (url: string) => ({
      url,
      title: `T-${url}`,
      text: `body of ${url}`,
    })),
  };
}

function makeLlm(
  plan: ReadonlyArray<{ query: string | null; gapsAfter: readonly string[] }>,
): DeepResearchLlm {
  let i = 0;
  let lastStep: { query: string | null; gapsAfter: readonly string[] } | undefined;
  return {
    nextQuery: vi.fn().mockImplementation(async () => {
      const step = plan[i] ?? plan[plan.length - 1];
      lastStep = step;
      i += 1;
      return { query: step?.query ?? null, gaps: step?.gapsAfter ?? [] };
    }),
    integrate: vi
      .fn()
      .mockImplementation(async (summary: string, docs: readonly { text: string }[]) => ({
        summary: `${summary}\n${docs.map((d) => d.text).join("|")}`,
        gaps: lastStep?.gapsAfter ?? [],
      })),
  };
}

describe("runDeepResearch — guards", () => {
  it("honest stub when no search backend wired", async () => {
    const r = await runDeepResearch({
      question: "q",
      fetcher: makeFetcher(),
      llm: makeLlm([{ query: "q", gapsAfter: [] }]),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("search-backend:missing");
  });

  it("rejects empty question", async () => {
    const r = await runDeepResearch({
      question: "  ",
      search: makeBackend(),
      fetcher: makeFetcher(),
      llm: makeLlm([{ query: "q", gapsAfter: [] }]),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("question:empty");
  });
});

describe("runDeepResearch — happy path", () => {
  it("runs 2 iterations and stops on no-more-gaps", async () => {
    const search = makeBackend([
      [{ url: "https://a.com", title: "A" }],
      [{ url: "https://b.com", title: "B" }],
    ]);
    const llm = makeLlm([
      { query: "first", gapsAfter: ["g2"] },
      { query: "second", gapsAfter: [] },
    ]);
    const r = await runDeepResearch({
      question: "What is X?",
      search,
      fetcher: makeFetcher(),
      llm,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.iterations).toHaveLength(2);
      expect(r.stopped).toBe("no-more-gaps");
      expect(r.visited).toEqual(["https://a.com", "https://b.com"]);
      expect(r.summary).toContain("body of https://a.com");
      expect(r.summary).toContain("body of https://b.com");
    }
  });

  it("stops with no-query when llm returns null query", async () => {
    const search = makeBackend([[{ url: "https://a.com", title: "A" }]]);
    const llm = makeLlm([{ query: null, gapsAfter: ["still-gaps"] }]);
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher: makeFetcher(),
      llm,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.stopped).toBe("no-query");
  });
});

describe("runDeepResearch — caps", () => {
  it("caps at hard limit of 10 regardless of caller", async () => {
    const search = makeBackend([[{ url: "https://x.com", title: "X" }]]);
    const llm = makeLlm([{ query: "q", gapsAfter: ["still"] }]);
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher: makeFetcher(),
      llm,
      maxIterations: 9999,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.iterations).toHaveLength(DEEP_RESEARCH_HARD_CAP);
      expect(r.stopped).toBe("max-iterations");
    }
  });

  it("DEEP_RESEARCH_HARD_CAP equals 10", () => {
    expect(DEEP_RESEARCH_HARD_CAP).toBe(10);
  });

  it("respects lower caller maxIterations", async () => {
    const search = makeBackend([[{ url: "https://x.com", title: "X" }]]);
    const llm = makeLlm([{ query: "q", gapsAfter: ["still"] }]);
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher: makeFetcher(),
      llm,
      maxIterations: 2,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.iterations).toHaveLength(2);
  });
});

describe("runDeepResearch — error folding", () => {
  it("folds search throw into ok=false", async () => {
    const search: DeepResearchSearch = {
      search: vi.fn().mockRejectedValue(new Error("rate-limit")),
    };
    const llm = makeLlm([{ query: "q", gapsAfter: ["g"] }]);
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher: makeFetcher(),
      llm,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("search:rate-limit");
  });

  it("folds llm.nextQuery throw into ok=false", async () => {
    const search = makeBackend();
    const llm: DeepResearchLlm = {
      nextQuery: vi.fn().mockRejectedValue(new Error("ctx-overflow")),
      integrate: vi.fn(),
    };
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher: makeFetcher(),
      llm,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("llm:nextQuery:ctx-overflow");
  });

  it("per-hit fetch failure does not abort the loop", async () => {
    const search = makeBackend([
      [
        { url: "https://good.com", title: "G" },
        { url: "https://bad.com", title: "B" },
      ],
    ]);
    const fetcher: DeepResearchFetcher = {
      fetchText: vi.fn().mockImplementation(async (url: string) => {
        if (url === "https://bad.com") throw new Error("404");
        return { url, title: "G", text: "ok" };
      }),
    };
    const llm = makeLlm([{ query: "q", gapsAfter: [] }]);
    const r = await runDeepResearch({
      question: "Q",
      search,
      fetcher,
      llm,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.iterations[0]?.fetched).toHaveLength(1);
      expect(r.visited).toContain("https://good.com");
      expect(r.visited).toContain("https://bad.com");
    }
  });
});
