import { describe, expect, it } from "vitest";
import {
  evaluateDescription,
  generateHeuristicRewrites,
  heuristicScorer,
  optimizeDescription,
} from "../../src/skills/description-optimizer.js";

describe("description-optimizer / heuristicScorer", () => {
  it("returns 0 when either input is empty", () => {
    expect(heuristicScorer("", "any prompt")).toBe(0);
    expect(heuristicScorer("desc", "")).toBe(0);
  });

  it("returns >0 when description anchors appear in prompt", () => {
    const score = heuristicScorer(
      "Use for SQL migrations and schema changes",
      "Write a SQL migration to add a created_at column",
    );
    expect(score).toBeGreaterThan(0.4);
  });

  it("returns near-zero when no anchors overlap", () => {
    const score = heuristicScorer(
      "React component design",
      "Optimize PostgreSQL query plan for join order",
    );
    expect(score).toBeLessThan(0.1);
  });

  it("ignores stopwords + short tokens", () => {
    expect(heuristicScorer("a b c the and to", "the and to")).toBe(0);
  });
});

describe("description-optimizer / evaluateDescription", () => {
  it("returns degenerate-input note when no labels supplied", async () => {
    const r = await evaluateDescription("desc", [], []);
    expect(r.note).toMatch(/no labeled prompts/);
    expect(r.f1).toBe(0);
  });

  it("computes precision/recall/f1 for a tight matcher", async () => {
    const desc = "Use for SQL migrations and schema changes";
    const positives = [
      "Add a SQL migration creating a users table",
      "Rewrite this SQL schema for the bookings table",
      "Generate a database migration to drop old columns",
    ];
    const negatives = [
      "Write a React component for a date picker",
      "Tune Redis cache eviction policy",
    ];
    const r = await evaluateDescription(desc, positives, negatives);
    expect(r.precision).toBeGreaterThan(0);
    expect(r.recall).toBeGreaterThan(0);
    expect(r.f1).toBeGreaterThan(0);
    expect(r.perPrompt.length).toBe(positives.length + negatives.length);
  });

  it("flags everything as not-triggered when description has no anchors", async () => {
    const r = await evaluateDescription(
      "abc", // tokenizer drops this (stopword? no, but very short)
      ["SQL migration"],
      ["React component"],
      heuristicScorer,
      0.5,
    );
    expect(r.recall).toBe(0);
  });

  it("uses the supplied threshold", async () => {
    // Description has 4 anchors; prompt hits 1 of them → coverage 0.25.
    // Threshold 0.1 triggers, threshold 0.5 doesn't.
    const desc = "auth login session token";
    const positives = ["Add auth somewhere in the codebase"];
    const negatives = ["Random other thing"];
    const lowThreshold = await evaluateDescription(
      desc,
      positives,
      negatives,
      heuristicScorer,
      0.1,
    );
    const highThreshold = await evaluateDescription(
      desc,
      positives,
      negatives,
      heuristicScorer,
      0.5,
    );
    expect(lowThreshold.perPrompt[0]?.triggered).toBe(true);
    expect(highThreshold.perPrompt[0]?.triggered).toBe(false);
  });
});

describe("description-optimizer / generateHeuristicRewrites", () => {
  it("prepends 'Use when' when missing", () => {
    const rewrites = generateHeuristicRewrites(
      "Optimize SQL queries",
      ["Optimize this SQL query"],
    );
    expect(rewrites.find((r) => r.startsWith("Use when"))).toBeTruthy();
  });

  it("does not prepend when description already starts with 'Use when'", () => {
    const rewrites = generateHeuristicRewrites(
      "Use when working with SQL queries",
      ["Optimize SQL query"],
    );
    expect(rewrites.every((r) => !r.startsWith("Use when use when"))).toBe(true);
  });

  it("appends missing anchors when positives reveal new tokens", () => {
    const rewrites = generateHeuristicRewrites(
      "SQL helper",
      ["Optimize the index strategy", "Check the index strategy", "Index strategy advice"],
    );
    // anchors: index, strategy, optimize, check, advice (deduplicated by counts)
    expect(rewrites.some((r) => r.includes("triggers:"))).toBe(true);
  });

  it("truncates very long descriptions", () => {
    const longDesc = "very long " + "blah ".repeat(60);
    const rewrites = generateHeuristicRewrites(longDesc, ["x"]);
    expect(rewrites.some((r) => r.endsWith("…"))).toBe(true);
  });
});

describe("description-optimizer / optimizeDescription", () => {
  it("never regresses F1 vs the original", async () => {
    const r = await optimizeDescription({
      current: "Use for SQL migrations and schema changes",
      positives: ["Write a SQL migration to add a column"],
      negatives: ["Render a React component"],
    });
    expect(r.bestEval.f1).toBeGreaterThanOrEqual(r.originalEval.f1);
    expect(r.bestEval.f1).toBeGreaterThan(0);
  });

  it("picks the rewrite when it improves F1", async () => {
    // Description that misses domain anchors.
    const r = await optimizeDescription({
      current: "Helps with stuff",
      positives: [
        "Write a SQL migration",
        "Update the SQL schema",
        "Run a database migration script",
      ],
      negatives: ["Render a React component"],
    });
    expect(r.bestEval.f1).toBeGreaterThanOrEqual(r.originalEval.f1);
  });

  it("incorporates LLM-style mutations when mutate is provided", async () => {
    const mutator = async (parent: string, count: number) =>
      Array.from(
        { length: count },
        (_, i) =>
          `${parent} — variant ${i} for SQL migrations and database schema work`,
      );
    const r = await optimizeDescription({
      current: "Helps with stuff",
      positives: [
        "Write a SQL migration",
        "Update the SQL schema",
        "Run a database migration script",
      ],
      negatives: ["Render a React component"],
      mutate: mutator,
      mutationCount: 3,
    });
    expect(r.candidates.length).toBeGreaterThan(1);
    // The mutated variant should trigger more positives than the original.
    const originalCandidate = r.candidates.find(
      (c) => c.description === "Helps with stuff",
    );
    expect(r.bestEval.f1).toBeGreaterThanOrEqual(originalCandidate?.eval.f1 ?? 0);
  });

  it("respects custom scorer", async () => {
    const constantScorer = () => 1;
    const r = await optimizeDescription({
      current: "anything",
      positives: ["does it match?"],
      negatives: [],
      scorer: constantScorer,
    });
    expect(r.bestEval.recall).toBe(1);
    // No negatives → precision is 1 because no FP possible.
    expect(r.bestEval.precision).toBe(1);
  });

  it("dedupes identical candidates", async () => {
    const dupMutator = async () => ["dup", "dup", "dup"];
    const r = await optimizeDescription({
      current: "current",
      positives: ["x"],
      negatives: [],
      mutate: dupMutator,
    });
    const descs = r.candidates.map((c) => c.description);
    expect(new Set(descs).size).toBe(descs.length);
  });
});
