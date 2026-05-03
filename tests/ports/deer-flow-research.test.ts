/**
 * Tests for src/ports/deer-flow-research.ts.
 *
 * Verifies:
 *   - fixturePipeline produces deterministic output (QB#3)
 *   - runResearch composes planner, researcher, reporter
 *   - planner throw -> ok:false at planner stage
 *   - empty planner output -> ok:false at planner stage
 *   - researcher throw -> error stamped on findings, pipeline continues
 *   - reporter throw -> ok:false at reporter stage
 *   - countErrors/distinctSources helpers work
 *   - sub-questions run in parallel (timing observable)
 */

import { describe, it, expect } from "vitest";
import {
  runResearch,
  fixturePipeline,
  countErrors,
  distinctSources,
  type ResearchPipeline,
  type SubQuestion,
  type Findings,
  type Evidence,
} from "../../src/ports/deer-flow-research.js";

describe("deer-flow-research: fixturePipeline (QB#3 honest stubs)", () => {
  it("planner returns deterministic sub-questions", async () => {
    const p = fixturePipeline();
    const subQs = await p.planner({ question: "What is X?" });
    expect(subQs).toHaveLength(2);
    expect(subQs[0]?.text).toContain("[fixture-planner]");
    expect(subQs[0]?.text).toContain("What is X?");
  });

  it("researcher returns deterministic evidence", async () => {
    const p = fixturePipeline();
    const sq: SubQuestion = { id: "x", text: "What", rationale: "" };
    const findings = await p.researcher(sq, "ctx");
    expect(findings.evidence).toHaveLength(1);
    expect(findings.evidence[0]?.snippet).toContain("[fixture-researcher]");
  });

  it("reporter aggregates citations", async () => {
    const p = fixturePipeline();
    const fakeFindings: Findings[] = [
      {
        subQuestionId: "a",
        evidence: [{ source: "src1", snippet: "x", meta: {} }],
        summary: "",
        error: null,
      },
      {
        subQuestionId: "b",
        evidence: [{ source: "src2", snippet: "y", meta: {} }],
        summary: "",
        error: null,
      },
    ];
    const subQs: SubQuestion[] = [
      { id: "a", text: "", rationale: "" },
      { id: "b", text: "", rationale: "" },
    ];
    const r = await p.reporter({ question: "Q" }, subQs, fakeFindings);
    expect(r.citations).toHaveLength(2);
    expect(r.synthesis).toContain("[fixture-reporter]");
  });
});

describe("deer-flow-research: runResearch end-to-end", () => {
  it("runs full pipeline with fixture and returns ok:true report", async () => {
    const out = await runResearch({ question: "Why is the sky blue?" }, fixturePipeline());
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.report.subQuestions.length).toBeGreaterThan(0);
    expect(out.report.findings.length).toBe(out.report.subQuestions.length);
    expect(out.report.synthesis).toContain("Why is the sky blue?");
  });

  it("respects maxSubQuestions option", async () => {
    const out = await runResearch(
      { question: "X", maxSubQuestions: 5 },
      fixturePipeline(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.report.subQuestions).toHaveLength(5);
  });
});

describe("deer-flow-research: error handling (QB#10)", () => {
  it("planner throw -> ok:false at planner stage", async () => {
    const broken: ResearchPipeline = {
      ...fixturePipeline(),
      planner: () => {
        throw new Error("planner net err");
      },
    };
    const out = await runResearch({ question: "X" }, broken);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.stage).toBe("planner");
    expect(out.reason).toContain("planner net err");
  });

  it("empty planner -> ok:false", async () => {
    const broken: ResearchPipeline = {
      ...fixturePipeline(),
      planner: () => [],
    };
    const out = await runResearch({ question: "X" }, broken);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.stage).toBe("planner");
    expect(out.reason).toContain("no sub-questions");
  });

  it("researcher throw -> error stamped on findings, pipeline continues", async () => {
    let callCount = 0;
    const broken: ResearchPipeline = {
      ...fixturePipeline(),
      researcher: (sq) => {
        callCount += 1;
        if (sq.id === "subq-1") throw new Error("first one fails");
        return {
          subQuestionId: sq.id,
          evidence: [],
          summary: "ok",
          error: null,
        };
      },
    };
    const out = await runResearch({ question: "X", maxSubQuestions: 2 }, broken);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(callCount).toBe(2);
    const errored = out.report.findings.find((f) => f.subQuestionId === "subq-1");
    const okFinding = out.report.findings.find((f) => f.subQuestionId === "subq-2");
    expect(errored?.error).toContain("first one fails");
    expect(okFinding?.error).toBeNull();
  });

  it("reporter throw -> ok:false at reporter stage", async () => {
    const broken: ResearchPipeline = {
      ...fixturePipeline(),
      reporter: () => {
        throw new Error("reporter net err");
      },
    };
    const out = await runResearch({ question: "X" }, broken);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.stage).toBe("reporter");
    expect(out.reason).toContain("reporter net err");
  });
});

describe("deer-flow-research: parallelism", () => {
  it("researchers run in parallel", async () => {
    const delays = [50, 50, 50];
    const start = Date.now();
    const slowResearcher: ResearchPipeline = {
      ...fixturePipeline(),
      planner: () =>
        delays.map(
          (_, i): SubQuestion => ({
            id: `q-${i}`,
            text: `q${i}`,
            rationale: "",
          }),
        ),
      researcher: async (sq, _ctx) => {
        const idx = parseInt(sq.id.replace("q-", ""), 10);
        await new Promise((r) => setTimeout(r, delays[idx] ?? 0));
        return {
          subQuestionId: sq.id,
          evidence: [],
          summary: "",
          error: null,
        };
      },
    };
    const out = await runResearch({ question: "Q" }, slowResearcher);
    const elapsed = Date.now() - start;
    expect(out.ok).toBe(true);
    // Sequentially this would be 150ms; parallel should be ~50ms.
    // Allow generous CI headroom: <120ms is "much less than sequential".
    expect(elapsed).toBeLessThan(120);
  });
});

describe("deer-flow-research: helpers", () => {
  it("countErrors counts sub-questions with errors", () => {
    const report = {
      question: "Q",
      subQuestions: [],
      findings: [
        { subQuestionId: "a", evidence: [], summary: "", error: null },
        { subQuestionId: "b", evidence: [], summary: "", error: "boom" },
      ] as Findings[],
      synthesis: "",
      citations: [],
    };
    expect(countErrors(report)).toBe(1);
  });

  it("distinctSources returns sorted unique sources", () => {
    const cites: Evidence[] = [
      { source: "z", snippet: "", meta: {} },
      { source: "a", snippet: "", meta: {} },
      { source: "a", snippet: "", meta: {} },
    ];
    const report = {
      question: "Q",
      subQuestions: [],
      findings: [],
      synthesis: "",
      citations: cites,
    };
    expect(distinctSources(report)).toEqual(["a", "z"]);
  });
});
