/**
 * Tests for hybrid-retriever (ragflow + langflow port).
 *
 * Coverage:
 *  1. Combines vector + keyword hits, blending by alpha.
 *  2. Returns top-K with stage counts.
 *  3. Honest failure on validation, vector backend, keyword backend, rerank.
 *  4. Reranker is applied to the top-N fused.
 *  5. Alpha=1 keeps vector-only ordering; alpha=0 keeps keyword-only ordering.
 */

import { describe, expect, it } from "vitest";

import {
  hybridRetrieve,
  type RetrievedDoc,
  type VectorBackend,
  type KeywordBackend,
} from "../../src/rag/hybrid-retriever.js";
import { crossEncoderRerank } from "../../src/rag/reranker.js";

function vec(docs: readonly RetrievedDoc[]): VectorBackend {
  return { search: async () => docs };
}
function kw(docs: readonly RetrievedDoc[]): KeywordBackend {
  return { search: async () => docs };
}

describe("hybrid-retriever", () => {
  it("blends vector + keyword and returns top-K", async () => {
    const vector: VectorBackend = vec([
      { id: "a", text: "alpha", score: 0.9 },
      { id: "b", text: "beta", score: 0.6 },
    ]);
    const keyword: KeywordBackend = kw([
      { id: "b", text: "beta", score: 10 },
      { id: "c", text: "gamma", score: 5 },
    ]);
    const result = await hybridRetrieve("q", { vector, keyword, topK: 2, alpha: 0.5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.docs.length).toBe(2);
    expect(result.stages.vectorHits).toBe(2);
    expect(result.stages.keywordHits).toBe(2);
    expect(result.stages.fused).toBe(3);
  });

  it("alpha=1 == vector-only ordering", async () => {
    const vector = vec([
      { id: "a", text: "a", score: 0.9 },
      { id: "b", text: "b", score: 0.1 },
    ]);
    const keyword = kw([
      { id: "b", text: "b", score: 10 },
      { id: "a", text: "a", score: 0.1 },
    ]);
    const result = await hybridRetrieve("q", { vector, keyword, alpha: 1, topK: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.docs[0]?.id).toBe("a");
  });

  it("alpha=0 == keyword-only ordering", async () => {
    const vector = vec([
      { id: "a", text: "a", score: 0.9 },
      { id: "b", text: "b", score: 0.1 },
    ]);
    const keyword = kw([
      { id: "b", text: "b", score: 10 },
      { id: "a", text: "a", score: 0.1 },
    ]);
    const result = await hybridRetrieve("q", { vector, keyword, alpha: 0, topK: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.docs[0]?.id).toBe("b");
  });

  it("returns honest validation error on empty query", async () => {
    const result = await hybridRetrieve("", { vector: vec([]), keyword: kw([]) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("validation");
  });

  it("returns vector-stage error when vector backend throws", async () => {
    const broken: VectorBackend = {
      search: async () => {
        throw new Error("vector boom");
      },
    };
    const result = await hybridRetrieve("q", { vector: broken, keyword: kw([]) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("vector");
    expect(result.error).toContain("vector boom");
  });

  it("returns keyword-stage error when keyword backend throws", async () => {
    const broken: KeywordBackend = {
      search: async () => {
        throw new Error("kw boom");
      },
    };
    const result = await hybridRetrieve("q", { vector: vec([]), keyword: broken });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("keyword");
  });

  it("applies reranker to fused candidates and reports rerank count", async () => {
    const vector = vec([
      { id: "a", text: "alpha", score: 0.5 },
      { id: "b", text: "beta", score: 0.4 },
    ]);
    const keyword = kw([{ id: "c", text: "gamma", score: 1 }]);
    // Cross encoder score: invert by id letter so c > b > a.
    const rr = crossEncoderRerank((_q, t) => (t === "gamma" ? 9 : t === "beta" ? 5 : 1));
    const result = await hybridRetrieve("q", {
      vector,
      keyword,
      reranker: rr,
      topK: 3,
      alpha: 0.5,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stages.reranked).toBeGreaterThanOrEqual(2);
    expect(result.docs[0]?.id).toBe("c");
    expect(result.docs[0]?.rerankerScore).toBe(9);
  });

  it("returns rerank-stage error when reranker throws", async () => {
    const vector = vec([{ id: "a", text: "x", score: 1 }]);
    const broken = {
      rerank: async () => {
        throw new Error("rr boom");
      },
    };
    const result = await hybridRetrieve("q", {
      vector,
      keyword: kw([]),
      reranker: broken,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("rerank");
  });
});
