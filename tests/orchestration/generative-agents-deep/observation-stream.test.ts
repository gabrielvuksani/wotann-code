import { describe, it, expect } from "vitest";
import {
  scoreImportance,
  ingest,
  retrieve,
  type Observation,
  type MemoryRecord,
} from "../../../src/orchestration/generative-agents-deep/observation-stream.js";

describe("generative-agents-deep/observation-stream", () => {
  it("scoreImportance: empty -> 0", () => {
    expect(scoreImportance("")).toBe(0);
  });

  it("scoreImportance: weak < medium < strong", () => {
    const w = scoreImportance("walked to the door");
    const m = scoreImportance("had a meeting with bob");
    const s = scoreImportance("got fired today");
    expect(w).toBeLessThan(m);
    expect(m).toBeLessThan(s);
    expect(s).toBeLessThanOrEqual(1);
  });

  it("ingest produces frozen MemoryRecord with importance", () => {
    const obs: Observation = { tick: 5, content: "saw bob", embedding: [0.1, 0.2] };
    const m = ingest(obs);
    expect(m.tick).toBe(5);
    expect(m.embedding).toEqual([0.1, 0.2]);
    expect(m.importance).toBeGreaterThan(0);
  });

  it("retrieve: empty memory -> empty result", () => {
    const r = retrieve([], {
      embedding: [1, 0],
      currentTick: 10,
      decayRate: 0.1,
      topK: 3,
    });
    expect(r).toEqual([]);
  });

  it("retrieve: recent memories outscore old ones with same content", () => {
    const memOld: MemoryRecord = {
      tick: 0,
      content: "important breakthrough",
      embedding: [1, 0],
      importance: 0.9,
    };
    const memRecent: MemoryRecord = {
      tick: 9,
      content: "important breakthrough",
      embedding: [1, 0],
      importance: 0.9,
    };
    const r = retrieve([memOld, memRecent], {
      embedding: [1, 0],
      currentTick: 10,
      decayRate: 0.5,
      topK: 2,
    });
    expect(r[0]?.memory.tick).toBe(9);
  });

  it("retrieve: relevance via cosine — orthogonal scores 0", () => {
    const m: MemoryRecord = {
      tick: 5,
      content: "walked",
      embedding: [1, 0],
      importance: 0.5,
    };
    const r = retrieve([m], {
      embedding: [0, 1],
      currentTick: 5,
      decayRate: 0.1,
      topK: 1,
    });
    expect(r[0]?.relevance).toBe(0);
  });

  it("retrieve rejects bad decayRate", () => {
    expect(() =>
      retrieve([], { embedding: [1], currentTick: 0, decayRate: 0, topK: 1 }),
    ).toThrow(/decayRate/);
  });

  it("ingest rejects negative tick", () => {
    expect(() => ingest({ tick: -1, content: "x", embedding: [] })).toThrow();
  });
});
