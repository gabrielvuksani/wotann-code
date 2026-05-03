/**
 * Tests for src/ports/promptfoo-assertions.ts.
 *
 * Verifies all 11 assertion kinds + the case/batch evaluators.
 */

import { describe, it, expect } from "vitest";
import {
  evaluateAssertion,
  evaluateCase,
  evaluateCases,
  type Assertion,
  type AssertionCase,
  type AssertionContext,
} from "../../src/ports/promptfoo-assertions.js";

describe("promptfoo-assertions: contains/icontains/not-contains", () => {
  it("contains passes when output contains value", async () => {
    const r = await evaluateAssertion({ type: "contains", value: "hello" }, "hello world");
    expect(r.pass).toBe(true);
    expect(r.verdict).toBe("pass");
  });

  it("contains fails when output lacks value", async () => {
    const r = await evaluateAssertion({ type: "contains", value: "xyz" }, "hello world");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("expected");
  });

  it("icontains is case-insensitive", async () => {
    const r = await evaluateAssertion(
      { type: "icontains", value: "HELLO" },
      "hello world",
    );
    expect(r.pass).toBe(true);
  });

  it("not-contains passes when output lacks value", async () => {
    const r = await evaluateAssertion({ type: "not-contains", value: "xyz" }, "hello world");
    expect(r.pass).toBe(true);
  });

  it("not-contains fails when output has value", async () => {
    const r = await evaluateAssertion({ type: "not-contains", value: "hello" }, "hello world");
    expect(r.pass).toBe(false);
  });
});

describe("promptfoo-assertions: equals/regex/starts-with/ends-with", () => {
  it("equals passes on exact match", async () => {
    const r = await evaluateAssertion({ type: "equals", value: "abc" }, "abc");
    expect(r.pass).toBe(true);
  });

  it("equals shows char position on mismatch", async () => {
    const r = await evaluateAssertion({ type: "equals", value: "abcd" }, "abce");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("char 3");
  });

  it("regex passes on match", async () => {
    const r = await evaluateAssertion({ type: "regex", value: "^h.*o$" }, "hello");
    expect(r.pass).toBe(true);
  });

  it("regex returns invalid-regex error for malformed pattern", async () => {
    const r = await evaluateAssertion({ type: "regex", value: "[" }, "hello");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("invalid regex");
  });

  it("starts-with works", async () => {
    const r = await evaluateAssertion({ type: "starts-with", value: "hello" }, "hello world");
    expect(r.pass).toBe(true);
  });

  it("ends-with works", async () => {
    const r = await evaluateAssertion({ type: "ends-with", value: "world" }, "hello world");
    expect(r.pass).toBe(true);
  });
});

describe("promptfoo-assertions: is-json", () => {
  it("passes on valid JSON", async () => {
    const r = await evaluateAssertion({ type: "is-json" }, '{"a": 1}');
    expect(r.pass).toBe(true);
  });

  it("fails on invalid JSON with verbatim error", async () => {
    const r = await evaluateAssertion({ type: "is-json" }, "{not json");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("not valid JSON");
  });
});

describe("promptfoo-assertions: javascript", () => {
  it("passes on truthy boolean return", async () => {
    const a: Assertion = {
      type: "javascript",
      fn: (output) => output.length > 5,
    };
    const r = await evaluateAssertion(a, "hello world");
    expect(r.pass).toBe(true);
  });

  it("fails on false return", async () => {
    const a: Assertion = {
      type: "javascript",
      fn: () => false,
    };
    const r = await evaluateAssertion(a, "x");
    expect(r.pass).toBe(false);
  });

  it("uses string return as reason", async () => {
    const a: Assertion = {
      type: "javascript",
      fn: () => "all good",
    };
    const r = await evaluateAssertion(a, "x");
    expect(r.pass).toBe(true);
    expect(r.reason).toBe("all good");
  });

  it("surfaces thrown errors verbatim (QB#10)", async () => {
    const a: Assertion = {
      type: "javascript",
      fn: () => {
        throw new Error("boom");
      },
    };
    const r = await evaluateAssertion(a, "x");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("boom");
  });
});

describe("promptfoo-assertions: cost/latency contextual", () => {
  it("cost returns unknown when not in context (QB#3)", async () => {
    const r = await evaluateAssertion({ type: "cost", maxCents: 10 }, "x");
    expect(r.verdict).toBe("unknown");
    expect(r.pass).toBe(false);
  });

  it("cost passes when within limit", async () => {
    const ctx: AssertionContext = { latencyMs: null, costCents: 5, vars: {} };
    const r = await evaluateAssertion({ type: "cost", maxCents: 10 }, "x", ctx);
    expect(r.pass).toBe(true);
  });

  it("cost fails when over limit", async () => {
    const ctx: AssertionContext = { latencyMs: null, costCents: 20, vars: {} };
    const r = await evaluateAssertion({ type: "cost", maxCents: 10 }, "x", ctx);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("exceeded");
  });

  it("latency similarly enforces limit", async () => {
    const ctx: AssertionContext = { latencyMs: 500, costCents: null, vars: {} };
    const r1 = await evaluateAssertion({ type: "latency", maxMs: 1000 }, "x", ctx);
    expect(r1.pass).toBe(true);
    const r2 = await evaluateAssertion({ type: "latency", maxMs: 100 }, "x", ctx);
    expect(r2.pass).toBe(false);
  });
});

describe("promptfoo-assertions: llm-rubric", () => {
  it("returns unknown when no grader supplied (QB#3 honest stub)", async () => {
    const r = await evaluateAssertion(
      { type: "llm-rubric", rubric: "Is the output kind?" },
      "hello",
    );
    expect(r.verdict).toBe("unknown");
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("grader callback");
  });

  it("uses grader callback when supplied", async () => {
    const r = await evaluateAssertion(
      {
        type: "llm-rubric",
        rubric: "kind?",
        grader: () => ({ pass: true, reason: "is kind" }),
      },
      "hello",
    );
    expect(r.pass).toBe(true);
    expect(r.reason).toBe("is kind");
  });

  it("surfaces grader errors as fail (QB#10)", async () => {
    const r = await evaluateAssertion(
      {
        type: "llm-rubric",
        rubric: "x",
        grader: () => {
          throw new Error("rubric net err");
        },
      },
      "hello",
    );
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("rubric net err");
  });

  it("supports async grader", async () => {
    const r = await evaluateAssertion(
      {
        type: "llm-rubric",
        rubric: "x",
        grader: async () => ({ pass: false, reason: "async fail" }),
      },
      "hello",
    );
    expect(r.pass).toBe(false);
    expect(r.reason).toBe("async fail");
  });
});

describe("promptfoo-assertions: case + batch evaluation", () => {
  it("AND semantics — case fails if any assertion fails", async () => {
    const c: AssertionCase = {
      id: "case-1",
      output: "hello world",
      assertions: [
        { type: "contains", value: "hello" },
        { type: "contains", value: "missing" },
      ],
    };
    const r = await evaluateCase(c);
    expect(r.pass).toBe(false);
    expect(r.results).toHaveLength(2);
    expect(r.results[0]?.pass).toBe(true);
    expect(r.results[1]?.pass).toBe(false);
  });

  it("case passes when all assertions pass and tracks score", async () => {
    const c: AssertionCase = {
      id: "case-2",
      output: "hello world",
      assertions: [
        { type: "contains", value: "hello", weight: 2 },
        { type: "ends-with", value: "world", weight: 1 },
      ],
    };
    const r = await evaluateCase(c);
    expect(r.pass).toBe(true);
    expect(r.score).toBe(3);
    expect(r.maxScore).toBe(3);
  });

  it("evaluateCases aggregates passed/failed/unknown counts", async () => {
    const cases: AssertionCase[] = [
      {
        id: "passing",
        output: "hello",
        assertions: [{ type: "contains", value: "hello" }],
      },
      {
        id: "failing",
        output: "hello",
        assertions: [{ type: "contains", value: "missing" }],
      },
      {
        id: "unknown",
        output: "hello",
        assertions: [{ type: "llm-rubric", rubric: "x" }],
      },
    ];
    const out = await evaluateCases(cases);
    expect(out.passed).toBe(1);
    expect(out.failed).toBe(1);
    expect(out.unknown).toBe(1);
    expect(out.cases).toHaveLength(3);
  });
});
