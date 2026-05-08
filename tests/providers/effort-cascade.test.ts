import { describe, expect, it } from "vitest";
import {
  cascadeProbe,
  classifyEffort,
  EFFORT_ORDER,
  nextTier,
  tierAtLeast,
  type EffortTier,
  type ProbeCallback,
} from "../../src/providers/effort-cascade.js";

describe("effort-cascade / classifyEffort", () => {
  it("returns minimal for empty input", () => {
    expect(classifyEffort("")).toBe("minimal");
  });

  it("returns minimal for very short prompts", () => {
    expect(classifyEffort("rename this file")).toBe("minimal");
  });

  it("returns low for short generic prompts", () => {
    expect(classifyEffort("how do I read a file in node?")).toBe("low");
  });

  it("returns medium when one medium-effort keyword is present", () => {
    expect(classifyEffort("can you refactor this module?")).toBe("medium");
  });

  it("returns medium when prompt is very long even with no keywords", () => {
    const longPrompt = "blah ".repeat(300);
    expect(classifyEffort(longPrompt)).toBe("medium");
  });

  it("returns high for prompts with explicit reasoning verbs", () => {
    expect(
      classifyEffort("Please derive the optimal algorithm step by step"),
    ).toBe("high");
  });

  it("respects minTier hint", () => {
    expect(classifyEffort("rename this", { minTier: "medium" })).toBe("medium");
  });

  it("respects maxTier hint", () => {
    expect(
      classifyEffort("derive the optimal algorithm step by step", {
        maxTier: "low",
      }),
    ).toBe("low");
  });

  it("bumps tier by one when bump:true", () => {
    expect(classifyEffort("rename this", { bump: true })).toBe("low");
    expect(classifyEffort("refactor this module", { bump: true })).toBe("high");
  });

  it("bump cannot exceed high", () => {
    expect(
      classifyEffort("derive the optimal algorithm step by step", { bump: true }),
    ).toBe("high");
  });
});

describe("effort-cascade / tier helpers", () => {
  it("EFFORT_ORDER is monotone", () => {
    expect([...EFFORT_ORDER]).toEqual(["minimal", "low", "medium", "high"]);
  });

  it("nextTier returns next, null at top", () => {
    expect(nextTier("minimal")).toBe("low");
    expect(nextTier("low")).toBe("medium");
    expect(nextTier("medium")).toBe("high");
    expect(nextTier("high")).toBeNull();
  });

  it("tierAtLeast compares correctly", () => {
    expect(tierAtLeast("medium", "low")).toBe(true);
    expect(tierAtLeast("low", "medium")).toBe(false);
    expect(tierAtLeast("high", "high")).toBe(true);
  });
});

describe("effort-cascade / cascadeProbe", () => {
  const makeCallback = (
    behavior: ReadonlyMap<EffortTier, { ok: boolean; confidence?: number; error?: string }>,
  ): ProbeCallback<string> => async (tier) => {
    const reply = behavior.get(tier);
    if (!reply) {
      return { ok: false, response: null, confidence: 0, error: "no behavior" };
    }
    return {
      ok: reply.ok,
      response: reply.ok ? `${tier}-response` : null,
      ...(typeof reply.confidence === "number" ? { confidence: reply.confidence } : {}),
      ...(reply.error ? { error: reply.error } : {}),
    };
  };

  it("stops at the first attempt when confidence ≥ threshold", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "minimal" },
      makeCallback(
        new Map([
          ["minimal", { ok: true, confidence: 0.95 }],
          ["low", { ok: true, confidence: 0.99 }],
        ]),
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.startingTier).toBe("minimal");
    expect(result.finalTier).toBe("minimal");
    expect(result.attempts.length).toBe(1);
    expect(result.response).toBe("minimal-response");
  });

  it("escalates when low-tier confidence is below threshold", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "minimal", confidenceThreshold: 0.8 },
      makeCallback(
        new Map([
          ["minimal", { ok: true, confidence: 0.4 }],
          ["low", { ok: true, confidence: 0.6 }],
          ["medium", { ok: true, confidence: 0.95 }],
        ]),
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.finalTier).toBe("medium");
    expect(result.attempts.length).toBe(3);
    expect(result.attempts.map((a) => a.tier)).toEqual(["minimal", "low", "medium"]);
    expect(result.response).toBe("medium-response");
  });

  it("escalates on outright failure (ok:false)", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "low" },
      makeCallback(
        new Map([
          ["low", { ok: false, error: "boom" }],
          ["medium", { ok: true, confidence: 0.9 }],
        ]),
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.finalTier).toBe("medium");
    expect(result.attempts[0]?.error).toBe("boom");
  });

  it("respects maxTier and stops escalating beyond it", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "low", maxTier: "medium" },
      makeCallback(
        new Map([
          ["low", { ok: true, confidence: 0.3 }],
          ["medium", { ok: true, confidence: 0.4 }],
          ["high", { ok: true, confidence: 0.95 }],
        ]),
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.finalTier).toBe("medium");
    expect(result.attempts.map((a) => a.tier)).toEqual(["low", "medium"]);
    // best-so-far response from the medium attempt should still be returned
    expect(result.response).toBe("medium-response");
  });

  it("returns ok:false when every tier fails", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "minimal" },
      makeCallback(
        new Map([
          ["minimal", { ok: false, error: "x" }],
          ["low", { ok: false, error: "y" }],
          ["medium", { ok: false, error: "z" }],
          ["high", { ok: false, error: "w" }],
        ]),
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.attempts.length).toBe(4);
    expect(result.finalTier).toBe("high");
  });

  it("classifies prompt automatically when no tier given", async () => {
    const result = await cascadeProbe(
      "Please prove the correctness of this algorithm step by step",
      { confidenceThreshold: 0 },
      makeCallback(new Map([["high", { ok: true, confidence: 1 }]])),
    );
    expect(result.startingTier).toBe("high");
    expect(result.attempts[0]?.tier).toBe("high");
  });

  it("threshold 0 accepts first ok response regardless of confidence", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "low", confidenceThreshold: 0 },
      makeCallback(new Map([["low", { ok: true, confidence: 0.0001 }]])),
    );
    expect(result.ok).toBe(true);
    expect(result.attempts.length).toBe(1);
  });

  it("clamps starting tier with maxTier hint", async () => {
    const result = await cascadeProbe(
      "Please derive the optimal algorithm step by step",
      { maxTier: "low" },
      makeCallback(new Map([["low", { ok: true, confidence: 1 }]])),
    );
    expect(result.startingTier).toBe("low");
  });

  it("records elapsedMs ≥ 0 per attempt", async () => {
    const result = await cascadeProbe(
      null,
      { tier: "minimal" },
      makeCallback(new Map([["minimal", { ok: true, confidence: 1 }]])),
    );
    expect(result.attempts[0]?.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("defaults to 'low' when prompt is null and no tier given", async () => {
    const result = await cascadeProbe(
      null,
      {},
      makeCallback(new Map([["low", { ok: true, confidence: 1 }]])),
    );
    expect(result.startingTier).toBe("low");
  });
});
