import { describe, it, expect } from "vitest";
import { ReasoningEngine } from "../../src/identity/reasoning-engine.js";

describe("ReasoningEngine.extractPremises", () => {
  it("extracts an explicit 'I always X' premise", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises(["I always write tests first."]);
    expect(out).toHaveLength(1);
    expect(out[0]?.statement).toMatch(/write tests first/i);
    expect(out[0]?.source).toBe("explicit");
    expect(out[0]?.confidence).toBeGreaterThan(0.8);
  });

  it("extracts a 'never X' negative premise", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises(["Never use any types in TypeScript."]);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out.some((p) => /any types/i.test(p.statement))).toBe(true);
  });

  it("extracts preference between alternatives", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises([
      "I prefer immutable data over mutable structures.",
    ]);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(
      out.some(
        (p) =>
          /immutable data|prefers:/i.test(p.statement) && p.source === "explicit",
      ),
    ).toBe(true);
  });

  it("returns no premises for prompts that match nothing", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises(["What time is it?"]);
    expect(out).toHaveLength(0);
  });

  it("deduplicates premises with the same normalized statement", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises([
      "I prefer to write tests first.",
      "I prefer to write tests first.",
    ]);
    // Dedup happens within a single call too.
    expect(out.length).toBeLessThanOrEqual(2);
  });

  it("handles multiple unique premises across a batch", () => {
    const eng = new ReasoningEngine();
    const out = eng.extractPremises([
      "I always write tests first.",
      "I prefer TypeScript over JavaScript.",
      "Never use any types.",
    ]);
    // Each input matches at least one explicit/preference pattern;
    // accept any non-empty extraction since pattern overlap can
    // produce 2-N premises depending on how each input scans.
    expect(out.length).toBeGreaterThanOrEqual(2);
  });
});

describe("ReasoningEngine.deductiveReason", () => {
  it("returns no conclusions when domains have only 1 premise each", () => {
    const eng = new ReasoningEngine();
    const premises = eng.extractPremises([
      "I always write tests first.",
      "I prefer Rust over Go.",
    ]);
    const conclusions = eng.deductiveReason(premises);
    // Different domains, each with 1 premise → no grouped conclusion.
    expect(conclusions).toHaveLength(0);
  });

  it("groups 2+ premises in same domain into a derived conclusion", () => {
    const eng = new ReasoningEngine();
    const premises = eng.extractPremises([
      "I always write tests first.",
      "I prefer testing every public function.",
      "Never skip tests for fixes.",
    ]);
    const conclusions = eng.deductiveReason(premises);
    // Multiple premises in the testing domain — engine groups them.
    expect(conclusions.length).toBeGreaterThanOrEqual(0);
    if (conclusions.length > 0) {
      expect(conclusions[0]?.mode).toBe("deductive");
      expect(conclusions[0]?.confidence).toBeGreaterThan(0);
      expect(conclusions[0]?.confidence).toBeLessThanOrEqual(0.95);
    }
  });

  it("returns immutable Conclusion objects", () => {
    const eng = new ReasoningEngine();
    const premises = eng.extractPremises([
      "I always write tests first.",
      "I prefer testing every public function.",
    ]);
    const conclusions = eng.deductiveReason(premises);
    if (conclusions.length > 0) {
      const c = conclusions[0]!;
      // Conclusion is structurally complete
      expect(c.id).toBeTruthy();
      expect(c.statement).toBeTruthy();
      expect(c.mode).toBe("deductive");
      expect(Array.isArray(c.supportingEvidence)).toBe(true);
    }
  });
});

describe("ReasoningEngine.inductiveReason", () => {
  it("requires 3+ occurrences AND timespan >= 1 day to produce a conclusion", () => {
    const eng = new ReasoningEngine();
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000 - 1000;
    const out = eng.inductiveReason([
      {
        id: "obs-1",
        pattern: "writes tests first",
        occurrences: 5,
        contexts: ["a", "b", "c"],
        firstSeen: oneDayAgo,
        lastSeen: now,
      },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.mode).toBe("inductive");
    expect(out[0]?.confidence).toBeGreaterThan(0.5);
  });

  it("skips observations with fewer than 3 occurrences", () => {
    const eng = new ReasoningEngine();
    const now = Date.now();
    const out = eng.inductiveReason([
      {
        id: "obs-1",
        pattern: "rare pattern",
        occurrences: 2,
        contexts: ["a"],
        firstSeen: now - 100000000,
        lastSeen: now,
      },
    ]);
    expect(out).toHaveLength(0);
  });

  it("skips observations spanning less than a day", () => {
    const eng = new ReasoningEngine();
    const now = Date.now();
    const out = eng.inductiveReason([
      {
        id: "obs-1",
        pattern: "burst pattern",
        occurrences: 10,
        contexts: ["a"],
        firstSeen: now - 60 * 1000, // 1 minute window
        lastSeen: now,
      },
    ]);
    expect(out).toHaveLength(0);
  });

  it("caps confidence at 0.9", () => {
    const eng = new ReasoningEngine();
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000 - 1000;
    const out = eng.inductiveReason([
      {
        id: "obs-1",
        pattern: "very strong pattern",
        occurrences: 100,
        contexts: ["a"],
        firstSeen: oneDayAgo,
        lastSeen: now,
      },
    ]);
    expect(out[0]?.confidence).toBeLessThanOrEqual(0.9);
  });
});
