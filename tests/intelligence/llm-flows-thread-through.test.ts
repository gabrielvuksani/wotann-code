/**
 * Wave A3.1 — LLMFlow thread-through verification tests.
 *
 * Round 26 introduced the `LLMFlow` registry but shipped without
 * threading flow tags through the actual provider call sites. The
 * architectural audit found ZERO non-test consumers of the registry.
 *
 * These tests pin the contract the resurrection establishes:
 *   - architect-editor passes ARCHITECT_PLAN/EDITOR_APPLY through to
 *     the executor's `flow` field
 *   - critic-model.ts llmQueryCritic tags spans with CRITIC_REVIEW
 *   - chain-of-verification tags baseline as CHAT_RESPONSE and
 *     verifications as CRITIC_REVIEW
 *   - cost-tracker indexes spans by the threaded flow so byFlow()
 *     groups them correctly
 */
import { describe, it, expect } from "vitest";
import { CostTracker } from "../../src/telemetry/cost-tracker.js";
import {
  LLMFlow,
  type LLMFlowName,
} from "../../src/intelligence/llm-flows.js";
import { runArchitectEditor } from "../../src/orchestration/architect-editor.js";
import { llmQueryCritic } from "../../src/intelligence/critic-model.js";
import { chainOfVerification } from "../../src/intelligence/chain-of-verification.js";

describe("LLMFlow thread-through — Wave A3.1 resurrection", () => {
  it("architect-editor forwards ARCHITECT_PLAN and EDITOR_APPLY to executor", async () => {
    const observed: LLMFlowName[] = [];
    const tracker = new CostTracker();

    const executor = async (opts: { prompt: string; flow?: LLMFlowName }) => {
      const flow = opts.flow;
      if (flow !== undefined) observed.push(flow);
      // Mirror the real wiring: the executor is what records the cost
      // span, so this stub feeds the tracker with the same flow it
      // received from architect-editor.
      tracker.record(
        "anthropic",
        "claude-sonnet-4-7",
        100,
        50,
        undefined,
        flow,
      );
      return { output: "stub", tokensUsed: 150 };
    };

    await runArchitectEditor(executor, "task description");

    expect(observed).toEqual([LLMFlow.ARCHITECT_PLAN, LLMFlow.EDITOR_APPLY]);

    const groups = tracker.byFlow();
    expect(groups.get(LLMFlow.ARCHITECT_PLAN)?.spans).toBe(1);
    expect(groups.get(LLMFlow.EDITOR_APPLY)?.spans).toBe(1);
    // No untagged drift — both spans carried a real tag.
    expect(groups.has(LLMFlow.UNTAGGED_INVOKE)).toBe(false);
  });

  it("llmQueryCritic tags the underlying call as CRITIC_REVIEW", async () => {
    const observed: (LLMFlowName | undefined)[] = [];
    const tracker = new CostTracker();

    const critic = llmQueryCritic(async (_prompt, options) => {
      observed.push(options?.flow);
      tracker.record(
        "anthropic",
        "claude-sonnet-4-7",
        50,
        25,
        undefined,
        options?.flow,
      );
      // Return a parseable JSON so parseCriticResponse doesn't throw.
      return '{"score": 80, "reasoning": "ok"}';
    });

    await critic({ task: "task" }, { output: "candidate", metadata: {} });

    expect(observed).toEqual([LLMFlow.CRITIC_REVIEW]);
    expect(tracker.byFlow().get(LLMFlow.CRITIC_REVIEW)?.spans).toBe(1);
  });

  it("chainOfVerification tags baseline + verification spans distinctly", async () => {
    const observed: (LLMFlowName | undefined)[] = [];
    const tracker = new CostTracker();

    let callCount = 0;
    const llmQuery = async (
      _prompt: string,
      options?: { readonly flow?: LLMFlowName },
    ) => {
      observed.push(options?.flow);
      tracker.record(
        "anthropic",
        "claude-sonnet-4-7",
        100,
        50,
        undefined,
        options?.flow,
      );
      callCount++;
      // Drive the protocol:
      //   call 1 = baseline answer
      //   call 2 = list verification questions (return one with "?")
      //   call 3 = answer the single verification question
      //   call 4 = revise baseline
      if (callCount === 2) return "Is the claim factually correct?";
      return "stub answer";
    };

    await chainOfVerification("user query", { llmQuery });

    // First call (baseline) is CHAT_RESPONSE; rest are CRITIC_REVIEW.
    expect(observed[0]).toBe(LLMFlow.CHAT_RESPONSE);
    for (let i = 1; i < observed.length; i++) {
      expect(observed[i]).toBe(LLMFlow.CRITIC_REVIEW);
    }

    const groups = tracker.byFlow();
    expect(groups.get(LLMFlow.CHAT_RESPONSE)?.spans).toBe(1);
    expect(groups.get(LLMFlow.CRITIC_REVIEW)?.spans).toBeGreaterThanOrEqual(2);
  });

  it("cost-tracker groups byFlow() with mixed flow tags", () => {
    const tracker = new CostTracker();

    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      1000,
      500,
      undefined,
      LLMFlow.CHAT_RESPONSE,
    );
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      200,
      100,
      undefined,
      LLMFlow.ARCHITECT_PLAN,
    );
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      300,
      150,
      undefined,
      LLMFlow.EDITOR_APPLY,
    );
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      50,
      25,
      undefined,
      LLMFlow.CRITIC_REVIEW,
    );

    const groups = tracker.byFlow();
    expect(groups.size).toBe(4);
    // Sum of cost across the four flow groups equals the total cost.
    let sum = 0;
    for (const v of groups.values()) sum += v.cost;
    expect(sum).toBeCloseTo(tracker.getTotalCost(), 6);
  });
});
