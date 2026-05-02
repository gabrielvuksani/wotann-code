import { describe, it, expect } from "vitest";
import {
  conduct,
  scoreByLength,
  type Performer,
} from "../../../src/orchestration/symphony/conductor.js";

const short: Performer<string, string> = {
  id: "short",
  perform: (q) => `${q}.`,
};

const medium: Performer<string, string> = {
  id: "medium",
  perform: (q) => `${q}, with detail.`,
};

const long: Performer<string, string> = {
  id: "long",
  perform: (q) => `${q}, with much more elaborate prose and references.`,
};

const broken: Performer<string, string> = {
  id: "broken",
  perform: () => {
    throw new Error("boom");
  },
};

describe("symphony conductor", () => {
  it("picks the highest-scoring answer", async () => {
    const out = await conduct([short, medium, long], "explain", { score: scoreByLength });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.winnerId).toBe("long");
      expect(out.results).toHaveLength(3);
    }
  });

  it("isolates a thrown performer; others still score", async () => {
    const out = await conduct([short, broken, long], "explain", {
      score: scoreByLength,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.winnerId).toBe("long");
      const brokenResult = out.results.find((r) => r.performerId === "broken");
      expect(brokenResult?.error).toBe("boom");
    }
  });

  it("rejects empty performer list", async () => {
    const out = await conduct([], "x", { score: scoreByLength });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toMatch(/no performers/i);
    }
  });

  it("respects minScore floor", async () => {
    const out = await conduct([short], "explain", {
      score: scoreByLength,
      minScore: 1_000_000,
    });
    expect(out.ok).toBe(false);
  });

  it("ties resolve to first-in-insertion-order", async () => {
    const a: Performer<string, string> = { id: "a", perform: () => "same" };
    const b: Performer<string, string> = { id: "b", perform: () => "same" };
    const out = await conduct([a, b], "x", { score: () => 5 });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.winnerId).toBe("a");
  });

  it("scoreByLength on arrays", () => {
    expect(scoreByLength(null, [1, 2, 3])).toBe(3);
  });

  it("captures scorer throws as per-result error", async () => {
    const out = await conduct([short], "x", {
      score: () => {
        throw new Error("scorer-boom");
      },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.results[0]?.error).toBe("scorer-boom");
    }
  });
});
