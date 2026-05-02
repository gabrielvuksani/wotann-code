import { describe, it, expect } from "vitest";
import {
  suggestChips,
  listRuleIds,
  type ChipContext,
} from "../../src/intelligence/follow-up-chips-v2.js";

function ctx(overrides: Partial<ChipContext> = {}): ChipContext {
  return {
    userTurn: "",
    assistantTurn: "",
    kind: "chat",
    enabledFeatures: [],
    ...overrides,
  };
}

describe("suggestChips", () => {
  it("returns [] when both turns are empty", () => {
    expect(suggestChips(ctx())).toEqual([]);
  });

  it("suggests verify when there's code and verify is enabled", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "Here you go:\n```ts\nconst x = 1;\n```",
        kind: "build",
        enabledFeatures: ["verify"],
      }),
    );
    const ids = out.map((c) => c.ruleId);
    expect(ids).toContain("verify-after-code");
  });

  it("does not suggest verify when feature is disabled", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "```ts\nx\n```",
        kind: "build",
        enabledFeatures: [],
      }),
    );
    expect(out.map((c) => c.ruleId)).not.toContain("verify-after-code");
  });

  it("suggests trace when error keywords appear in debug mode", () => {
    const out = suggestChips(
      ctx({
        userTurn: "I see a stack trace",
        assistantTurn: "Looks like an error in the parser",
        kind: "debug",
      }),
    );
    expect(out.map((c) => c.ruleId)).toContain("trace-root-cause");
  });

  it("suggests planning when assistant emits a checklist", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "Steps:\n- [ ] one\n- [ ] two",
        kind: "build",
      }),
    );
    expect(out.map((c) => c.ruleId)).toContain("plan-from-todos");
  });

  it("suggests answering when assistant ends with a question", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "Should I do option A or B?",
        kind: "chat",
      }),
    );
    expect(out.map((c) => c.ruleId)).toContain("answer-the-question");
  });

  it("respects maxChips cap", () => {
    const out = suggestChips(
      ctx({
        userTurn: "I had an error",
        assistantTurn:
          "```ts\n// long code\n```\nSee src/foo.ts. Should I retry?",
        kind: "debug",
        enabledFeatures: ["verify"],
      }),
      { maxChips: 2 },
    );
    expect(out.length).toBeLessThanOrEqual(2);
  });

  it("ranks chips by score (descending)", () => {
    const out = suggestChips(
      ctx({
        userTurn: "I had an error in src/parser.ts",
        assistantTurn: "Here is a fix:\n```ts\nconst x = 1\n```",
        kind: "debug",
        enabledFeatures: ["verify"],
      }),
    );
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1]!.score).toBeGreaterThanOrEqual(out[i]!.score);
    }
  });

  it("dedupes by ruleId", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "```ts\nx\n```",
        kind: "build",
        enabledFeatures: ["verify"],
      }),
    );
    const ids = out.map((c) => c.ruleId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("filters chips below minScore", () => {
    const out = suggestChips(
      ctx({
        assistantTurn: "Short answer.",
      }),
      { minScore: 0.99 },
    );
    expect(out.length).toBe(0);
  });
});

describe("listRuleIds", () => {
  it("lists at least 8 built-in rule ids", () => {
    expect(listRuleIds().length).toBeGreaterThanOrEqual(8);
  });
});
