/**
 * Unit tests for runTextgradRefinement (autonomous-loop refinement wire).
 *
 * Coverage:
 *  - Stub critic + stub modifier ensure the wire actually calls them.
 *  - Telemetry callback fires with a non-negative delta when refinement
 *    improves; with delta=0 when nothing changed.
 *  - WOTANN defaults are picked up (maxIterations=3 vs optimizer's 5).
 *  - Empty inputs throw rather than silently passing.
 *  - Critic abstains (low confidence) → optimizer returns originalSolution
 *    as bestPrompt → improved=false reported.
 *  - Editor LLM is forwarded when provided.
 */

import { describe, expect, it, vi } from "vitest";
import {
  runTextgradRefinement,
  TEXTGRAD_REFINEMENT_DEFAULTS,
  type TextGradRefinementSummary,
} from "../../src/orchestration/textgrad-refinement.js";
import type {
  TextGradLlm,
  TaskInstance,
} from "../../src/optimize/textgrad-types.js";

// ── helpers ──────────────────────────────────────────────

function makeTasks(n: number): TaskInstance[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `task-${i}`,
    input: `input-${i}`,
    description: `desc-${i}`,
  }));
}

/** A critic LLM that always returns valid JSON feedback at given confidence. */
function makeCriticLlm(confidence: number, edit = "be more specific"): TextGradLlm {
  return {
    name: "stub-critic",
    query: vi.fn(async () =>
      // The critic parser (see src/optimize/textgrad-critic.ts) expects
      // snake_case keys: failure_description, suggested_edit, confidence.
      JSON.stringify({
        failure_description: "output too vague",
        suggested_edit: edit,
        confidence,
      }),
    ),
  };
}

/** A critic LLM that always throws (simulates timeout/failure). */
function makeFailingCritic(): TextGradLlm {
  return {
    name: "failing-critic",
    query: vi.fn(async () => {
      throw new Error("critic timeout");
    }),
  };
}

// ── tests ────────────────────────────────────────────────

describe("runTextgradRefinement / wire", () => {
  it("invokes the modifier for every task on every iteration", async () => {
    const tasks = makeTasks(2);
    const modifier = vi.fn(async (_prompt: string, t: TaskInstance) => `output-${t.id}`);
    const evaluator = vi.fn(async () => 0.4); // forces failure → critic gets called

    await runTextgradRefinement("initial prompt", evaluator, modifier, {
      criticLlm: makeCriticLlm(0.8),
      trainingSet: tasks,
      maxIterations: 1,
    });

    // Baseline + 1 iteration both run the training set, so modifier should
    // have been called at least tasks.length times (could be more if the
    // optimizer ran a tentative-acceptance pass).
    expect(modifier).toHaveBeenCalled();
    expect(modifier.mock.calls.length).toBeGreaterThanOrEqual(tasks.length);
  });

  it("calls the critic LLM when failures exist", async () => {
    const tasks = makeTasks(1);
    const critic = makeCriticLlm(0.9);
    const modifier = vi.fn(async () => "bad output");
    const evaluator = vi.fn(async () => 0.2); // failure

    await runTextgradRefinement("initial prompt", evaluator, modifier, {
      criticLlm: critic,
      trainingSet: tasks,
      maxIterations: 1,
    });

    expect(critic.query).toHaveBeenCalled();
  });

  it("emits a telemetry summary exactly once", async () => {
    const tasks = makeTasks(1);
    const summaries: TextGradRefinementSummary[] = [];
    await runTextgradRefinement(
      "p",
      async () => 0.9, // already perfect → stops at baseline
      async () => "out",
      {
        criticLlm: makeCriticLlm(0.9),
        trainingSet: tasks,
        onTelemetry: (s) => summaries.push(s),
      },
    );
    expect(summaries.length).toBe(1);
    expect(summaries[0]?.initialScore).toBeCloseTo(0.9);
    expect(summaries[0]?.bestScore).toBeCloseTo(0.9);
    expect(summaries[0]?.delta).toBe(0);
    expect(summaries[0]?.improved).toBe(false);
  });

  it("reports stopped='no-failures-found' when baseline is already perfect", async () => {
    const summaries: TextGradRefinementSummary[] = [];
    const result = await runTextgradRefinement(
      "p",
      async () => 1.0,
      async () => "out",
      {
        criticLlm: makeCriticLlm(0.9),
        trainingSet: makeTasks(1),
        onTelemetry: (s) => summaries.push(s),
      },
    );
    expect(result.stopped).toBe("no-failures-found");
    expect(summaries[0]?.stopped).toBe("no-failures-found");
  });

  it("falls back to defaults when overrides are omitted", () => {
    expect(TEXTGRAD_REFINEMENT_DEFAULTS.maxIterations).toBe(3);
    expect(TEXTGRAD_REFINEMENT_DEFAULTS.learningRate).toBe(0.4);
    expect(TEXTGRAD_REFINEMENT_DEFAULTS.abstainThreshold).toBe(0.5);
    expect(TEXTGRAD_REFINEMENT_DEFAULTS.failureThreshold).toBe(0.7);
    expect(TEXTGRAD_REFINEMENT_DEFAULTS.stopWhenPerfect).toBe(true);
  });

  it("throws when originalSolution is empty", async () => {
    await expect(
      runTextgradRefinement(
        "",
        async () => 1,
        async () => "x",
        { criticLlm: makeCriticLlm(0.9), trainingSet: makeTasks(1) },
      ),
    ).rejects.toThrow(/non-empty string/);
  });

  it("throws when trainingSet is empty", async () => {
    await expect(
      runTextgradRefinement(
        "p",
        async () => 1,
        async () => "x",
        { criticLlm: makeCriticLlm(0.9), trainingSet: [] },
      ),
    ).rejects.toThrow(/trainingSet must not be empty/);
  });

  it("respects maxIterations override", async () => {
    const critic = makeCriticLlm(0.9);
    const modifier = vi.fn(async () => "out");
    const evaluator = vi.fn(async () => 0.3); // always failure

    const result = await runTextgradRefinement("p", evaluator, modifier, {
      criticLlm: critic,
      trainingSet: makeTasks(1),
      maxIterations: 2,
    });

    // history = baseline + at-most-N iterations
    expect(result.history.length).toBeLessThanOrEqual(3);
  });

  it("respects abstainThreshold (default 0.5) — low-confidence critic is abstained", async () => {
    const critic = makeCriticLlm(0.3); // below WOTANN default 0.5
    const modifier = vi.fn(async () => "out");
    const evaluator = vi.fn(async () => 0.3);

    const result = await runTextgradRefinement("p", evaluator, modifier, {
      criticLlm: critic,
      trainingSet: makeTasks(1),
      maxIterations: 2,
    });

    // All iterations after baseline should have applied 0 gradients
    const postBaseline = result.history.slice(1);
    const totalApplied = postBaseline.reduce((s, h) => s + h.gradientsApplied, 0);
    expect(totalApplied).toBe(0);
  });

  it("handles a critic that throws (does not crash the loop)", async () => {
    const critic = makeFailingCritic();
    const result = await runTextgradRefinement(
      "p",
      async () => 0.3,
      async () => "out",
      {
        criticLlm: critic,
        trainingSet: makeTasks(1),
        maxIterations: 2,
      },
    );
    // Loop completes — bestPrompt is the original (no gradient ever applied)
    expect(result.bestPrompt).toBe("p");
  });

  it("forwards the editor LLM when provided", async () => {
    const editor: TextGradLlm = {
      name: "stub-editor",
      query: vi.fn(async () => "rewritten prompt"),
    };
    // High confidence so the gradient gets applied → editor gets called
    const critic = makeCriticLlm(0.95);
    const evaluator = vi.fn(async () => 0.2);

    await runTextgradRefinement("p", evaluator, async () => "out", {
      criticLlm: critic,
      editorLlm: editor,
      trainingSet: makeTasks(1),
      maxIterations: 1,
      learningRate: 0.8,
    });

    expect(editor.query).toHaveBeenCalled();
  });

  it("invokes onIteration for the baseline plus each refinement iteration", async () => {
    const iterations: number[] = [];
    await runTextgradRefinement(
      "p",
      async () => 0.3,
      async () => "out",
      {
        criticLlm: makeCriticLlm(0.9),
        trainingSet: makeTasks(1),
        maxIterations: 2,
        onIteration: (info) => iterations.push(info.iteration),
      },
    );
    // First entry should be the baseline (iteration=0)
    expect(iterations[0]).toBe(0);
    expect(iterations.length).toBeGreaterThanOrEqual(1);
  });

  it("computes delta correctly in telemetry summary", async () => {
    // Score increases from 0.4 to 0.9 between iterations
    let callCount = 0;
    const evaluator = vi.fn(async () => {
      callCount++;
      // Baseline run scores 0.4 across all calls; after gradient, returns 0.9.
      return callCount <= 1 ? 0.4 : 0.9;
    });
    const summaries: TextGradRefinementSummary[] = [];
    const result = await runTextgradRefinement(
      "p",
      evaluator,
      async () => "out",
      {
        criticLlm: makeCriticLlm(0.95),
        trainingSet: makeTasks(1),
        maxIterations: 1,
        learningRate: 0.8,
        onTelemetry: (s) => summaries.push(s),
      },
    );
    expect(summaries.length).toBe(1);
    expect(summaries[0]?.delta).toBe(result.bestScore - result.initialScore);
  });
});
