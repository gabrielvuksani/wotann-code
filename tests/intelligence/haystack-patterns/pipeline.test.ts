import { describe, it, expect } from "vitest";
import {
  validatePipeline,
  makePipeline,
  type RagPipeline,
} from "../../../src/intelligence/haystack-patterns/pipeline.js";

function basePipeline(): RagPipeline {
  return makePipeline({
    id: "p1",
    retriever: { kind: "dense", topK: 20 },
    reranker: { kind: "cross-encoder", topN: 5 },
    reader: { kind: "extractive", maxAnswerTokens: 64 },
  });
}

describe("haystack-patterns/validatePipeline", () => {
  it("accepts a minimal valid pipeline", () => {
    const r = validatePipeline(basePipeline());
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it("flags reranker.topN > retriever.topK as error", () => {
    const p: RagPipeline = makePipeline({
      id: "bad",
      retriever: { kind: "dense", topK: 5 },
      reranker: { kind: "cross-encoder", topN: 10 },
      reader: { kind: "extractive", maxAnswerTokens: 32 },
    });
    const r = validatePipeline(p);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("cannot exceed"))).toBe(true);
  });

  it("flags non-positive topK", () => {
    const p: RagPipeline = makePipeline({
      id: "bad",
      retriever: { kind: "dense", topK: 0 },
      reader: { kind: "extractive", maxAnswerTokens: 32 },
    });
    const r = validatePipeline(p);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.component === "retriever")).toBe(true);
  });

  it("warns hybrid retriever without reranker", () => {
    const p: RagPipeline = makePipeline({
      id: "h",
      retriever: { kind: "hybrid", topK: 10 },
      reader: { kind: "extractive", maxAnswerTokens: 32 },
    });
    const r = validatePipeline(p);
    expect(r.ok).toBe(true);
    expect(r.issues.some((i) => i.severity === "warning")).toBe(true);
  });

  it("flags missing id", () => {
    const p: RagPipeline = makePipeline({
      id: "",
      retriever: { kind: "dense", topK: 10 },
      reader: { kind: "extractive", maxAnswerTokens: 32 },
    });
    const r = validatePipeline(p);
    expect(r.ok).toBe(false);
  });

  it("flags maxAnswerTokens < 1", () => {
    const p: RagPipeline = makePipeline({
      id: "p",
      retriever: { kind: "dense", topK: 10 },
      reader: { kind: "extractive", maxAnswerTokens: 0 },
    });
    const r = validatePipeline(p);
    expect(r.ok).toBe(false);
  });

  it("makePipeline freezes returned object", () => {
    const p = basePipeline();
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.retriever)).toBe(true);
  });
});
