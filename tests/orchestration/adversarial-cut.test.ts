import { describe, expect, it } from "vitest";
import {
  adversarialCut,
  AdversarialCutParseError,
  type AdversarialCutOptions,
  type CutCandidate,
} from "../../src/orchestration/adversarial-cut.ts";

/**
 * Deterministic stub judges. The real judge would be an LLM; here we
 * inject canned JSON responses so the test verifies the LOOP and the
 * APPLICATION of cuts, not the model.
 */

function fixedJudge(responses: readonly string[]): (prompt: string) => Promise<string> {
  let i = 0;
  return async () => {
    const next = responses[Math.min(i, responses.length - 1)] ?? "[]";
    i += 1;
    return next;
  };
}

const LOREM =
  "The quick brown fox jumps over the lazy dog. The fox runs swiftly through the forest. " +
  "Meanwhile, the dog rests under the oak tree. Birds chirp loudly. Squirrels gather acorns.";

describe("adversarialCut — basic shrinkage", () => {
  it("returns shrunk text when target words met in 1 iteration", async () => {
    // Cut "Meanwhile, the dog rests under the oak tree. " (44 chars at idx 91-135 roughly).
    // Build the cut programmatically so it's correct regardless of byte exact positions.
    const target = "Meanwhile, the dog rests under the oak tree. ";
    const idx = LOREM.indexOf(target);
    expect(idx).toBeGreaterThan(0);
    const judgeBody = JSON.stringify([
      {
        start: idx,
        end: idx + target.length,
        reason: "redundant tangent",
        category: "structural",
      },
    ]);
    const result = await adversarialCut({
      text: LOREM,
      targetWords: 20,
      judge: fixedJudge([judgeBody]),
      cycles: 1,
    });
    expect(result.shrunk).not.toContain("Meanwhile");
    expect(result.shrunk).toContain("quick brown fox");
    expect(result.iterations).toBe(1);
    expect(result.cuts.length).toBe(1);
  });

  it("respects cycles cap when target not met", async () => {
    // Each round cuts just one character — far below target. Cycles=3
    // means exactly 3 iterations even though target never met.
    const judgeBody = JSON.stringify([
      { start: 0, end: 1, reason: "first char", category: "cosmetic" },
    ]);
    const result = await adversarialCut({
      text: "abcdefghij",
      targetWords: 0, // unattainable while text non-empty
      judge: fixedJudge([judgeBody, judgeBody, judgeBody, judgeBody, judgeBody]),
      cycles: 3,
    });
    expect(result.iterations).toBe(3);
    expect(result.shrunk.length).toBe(LOREM_LEN("abcdefghij") - 3);
    expect(result.cuts.length).toBe(3);
  });

  it("preserves cut categories in output", async () => {
    const text = "alpha beta gamma delta epsilon zeta";
    const judgeBody = JSON.stringify([
      { start: 0, end: 6, reason: "filler", category: "cosmetic" },
      { start: 11, end: 17, reason: "dup", category: "structural" },
      { start: 23, end: 31, reason: "drops info", category: "lossy" },
    ]);
    const result = await adversarialCut({
      text,
      judge: fixedJudge([judgeBody]),
      cycles: 1,
    });
    const categories = result.cuts.map((c) => c.category);
    expect(categories).toContain("cosmetic");
    expect(categories).toContain("structural");
    expect(categories).toContain("lossy");
  });
});

describe("adversarialCut — edge cases", () => {
  it("returns original unchanged when judge returns empty cuts list", async () => {
    const result = await adversarialCut({
      text: LOREM,
      targetWords: 5,
      judge: fixedJudge(["[]"]),
      cycles: 5,
    });
    expect(result.shrunk).toBe(LOREM);
    expect(result.cuts.length).toBe(0);
    // One iteration (we asked the judge once, got empty, exited).
    expect(result.iterations).toBe(1);
  });

  it("throws AdversarialCutParseError on malformed judge output", async () => {
    await expect(
      adversarialCut({
        text: "hello world",
        judge: fixedJudge(["this is not JSON at all"]),
      }),
    ).rejects.toBeInstanceOf(AdversarialCutParseError);
  });

  it("throws AdversarialCutParseError on JSON that is not an array", async () => {
    await expect(
      adversarialCut({
        text: "hello world",
        judge: fixedJudge(['{"start": 0, "end": 5}']),
      }),
    ).rejects.toBeInstanceOf(AdversarialCutParseError);
  });

  it("throws AdversarialCutParseError on invalid category", async () => {
    const bad = JSON.stringify([
      { start: 0, end: 5, reason: "x", category: "trivial" },
    ]);
    await expect(
      adversarialCut({
        text: "hello world",
        judge: fixedJudge([bad]),
      }),
    ).rejects.toBeInstanceOf(AdversarialCutParseError);
  });

  it("does not mutate the input text", async () => {
    const text = "the quick brown fox jumps over the lazy dog";
    const before = text;
    const judgeBody = JSON.stringify([
      { start: 4, end: 10, reason: "drop adjective", category: "cosmetic" },
    ]);
    const result = await adversarialCut({
      text,
      judge: fixedJudge([judgeBody]),
    });
    expect(text).toBe(before);
    expect(result.original).toBe(before);
    // shrunk differs from original.
    expect(result.shrunk).not.toBe(before);
  });

  it("handles code-fenced JSON responses from judge", async () => {
    const fenced =
      "```json\n[{\"start\": 0, \"end\": 5, \"reason\": \"drop prefix\", \"category\": \"cosmetic\"}]\n```";
    const result = await adversarialCut({
      text: "drop the rest please",
      judge: fixedJudge([fenced]),
    });
    expect(result.shrunk).toBe("the rest please");
    expect(result.cuts.length).toBe(1);
  });

  it("merges overlapping cuts and applies in descending order", async () => {
    // Two overlapping ranges: 0-5 and 3-10 should merge into 0-10.
    const text = "0123456789ABCDEF";
    const judgeBody = JSON.stringify([
      { start: 0, end: 5, reason: "a", category: "cosmetic" },
      { start: 3, end: 10, reason: "b", category: "lossy" },
    ]);
    const result = await adversarialCut({
      text,
      judge: fixedJudge([judgeBody]),
    });
    expect(result.shrunk).toBe("ABCDEF");
  });

  it("returns frozen immutable result", async () => {
    const result = await adversarialCut({
      text: "alpha beta gamma",
      judge: fixedJudge(["[]"]),
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.cuts)).toBe(true);
  });

  it("default cycles is 1", async () => {
    // Even though the judge keeps returning cuts, we should only iterate once.
    const judgeBody = JSON.stringify([
      { start: 0, end: 1, reason: "x", category: "cosmetic" },
    ]);
    const result = await adversarialCut({
      text: "abcdefghij",
      judge: fixedJudge([judgeBody, judgeBody, judgeBody]),
      // no cycles param → default 1
    });
    expect(result.iterations).toBe(1);
  });
});

function LOREM_LEN(s: string): number {
  return s.length;
}

// Bonus: confirm CutCandidate shape is enforceable at TS-level by checking
// runtime values. (Helps catch any drift in the public type.)
describe("adversarialCut — public type sanity", () => {
  it("CutCandidate fields match the expected shape", async () => {
    const text = "one two three four five";
    const judgeBody = JSON.stringify([
      { start: 4, end: 8, reason: "drop", category: "structural" },
    ]);
    const result = await adversarialCut({
      text,
      judge: fixedJudge([judgeBody]),
    });
    const cut = result.cuts[0] as CutCandidate;
    expect(cut.startIndex).toBe(4);
    expect(cut.endIndex).toBe(8);
    expect(cut.reason).toBe("drop");
    expect(cut.category).toBe("structural");
  });

  it("typecheck-only: AdversarialCutOptions accepts targetPctCut", async () => {
    const opts: AdversarialCutOptions = {
      text: "abc",
      targetPctCut: 0.5,
      judge: fixedJudge(["[]"]),
    };
    // Just call it to confirm the option compiles & runs.
    const r = await adversarialCut(opts);
    expect(r.shrunk).toBe("abc");
  });
});
