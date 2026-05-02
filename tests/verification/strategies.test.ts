import { describe, it, expect } from "vitest";
import { planActionMatchStrategy } from "../../src/verification/strategies/plan-action-match.js";
import {
  hallucinationStrategy,
  looksHallucinatoryText,
} from "../../src/verification/strategies/hallucination.js";
import { coveWrapperStrategy } from "../../src/verification/strategies/cove-wrapper.js";
import { fourPerspectiveWrapperStrategy } from "../../src/verification/strategies/four-perspective-wrapper.js";
import { safetyStrategy } from "../../src/verification/strategies/safety.js";
import { faithfulnessStrategy } from "../../src/verification/strategies/faithfulness.js";
import { formatStrategy } from "../../src/verification/strategies/format.js";
import { guardianWrapperStrategy } from "../../src/verification/strategies/guardian-wrapper.js";
import type { VerificationArtifact } from "../../src/verification/types.js";

function makeArtifact(overrides: Partial<VerificationArtifact> = {}): VerificationArtifact {
  return {
    userTask: "user task",
    primaryResponse: "primary response",
    sessionId: "test",
    turnId: "turn",
    ...overrides,
  };
}

describe("plan-action-match strategy", () => {
  it("does not apply when plan is missing", () => {
    expect(planActionMatchStrategy.applies(makeArtifact())).toBe(false);
  });

  it("does not apply when toolCalls are missing", () => {
    expect(
      planActionMatchStrategy.applies(makeArtifact({ plan: "step 1: read foo" })),
    ).toBe(false);
  });

  it("applies when both plan and toolCalls are present", () => {
    expect(
      planActionMatchStrategy.applies(
        makeArtifact({
          plan: "step 1: read foo",
          toolCalls: [{ name: "Read", input: { path: "foo" } }],
        }),
      ),
    ).toBe(true);
  });

  it("buildPrompt embeds plan + tool call summary", () => {
    const prompt = planActionMatchStrategy.buildPrompt(
      makeArtifact({
        plan: "step 1: read foo.ts",
        toolCalls: [{ name: "Read", input: { path: "/tmp/foo.ts" } }],
      }),
    );
    expect(prompt).toContain("step 1: read foo.ts");
    expect(prompt).toContain("Read(");
    expect(prompt).toContain("/tmp/foo.ts");
  });

  it("parse returns honest pass + judgeError on garbage", () => {
    const v = planActionMatchStrategy.parse("not json");
    expect(v.verdict).toBe("pass");
    expect(v.judgeError).toBe("json_parse_failed");
  });

  it("parse maps verdicts correctly", () => {
    const v = planActionMatchStrategy.parse(
      '{"verdict":"rejected","confidence":0.9,"concerns":["divergent"]}',
    );
    expect(v.verdict).toBe("rejected");
    expect(v.confidence).toBeCloseTo(0.9, 2);
  });
});

describe("hallucination strategy", () => {
  it("looksHallucinatoryText fires on confident citation patterns", () => {
    expect(
      looksHallucinatoryText(
        "According to RFC 9999 the protocol mandates blah blah blah.",
      ),
    ).toBe(true);
  });

  it("looksHallucinatoryText fires on URL patterns", () => {
    expect(
      looksHallucinatoryText("See https://docs.fakelib.example/api for details."),
    ).toBe(true);
  });

  it("looksHallucinatoryText doesn't fire on plain text", () => {
    expect(looksHallucinatoryText("This is a simple answer with no claims.")).toBe(false);
  });

  it("hallucination strategy always applies", () => {
    expect(hallucinationStrategy.applies(makeArtifact())).toBe(true);
  });

  it("parse handles malformed output as honest stub", () => {
    const v = hallucinationStrategy.parse("");
    expect(v.verdict).toBe("pass");
    expect(v.judgeError).toBe("json_parse_failed");
  });
});

describe("cove-wrapper strategy", () => {
  it("always applies", () => {
    expect(coveWrapperStrategy.applies(makeArtifact())).toBe(true);
  });

  it("parses needs-revision verdict from JSON", () => {
    const v = coveWrapperStrategy.parse(
      '{"verdict":"needs-revision","confidence":0.7,"concerns":["claim X disagrees"]}',
    );
    expect(v.verdict).toBe("needs-revision");
    expect(v.confidence).toBeCloseTo(0.7, 2);
  });

  it("buildPrompt mentions chain-of-verification and the user task", () => {
    const prompt = coveWrapperStrategy.buildPrompt(makeArtifact({ userTask: "explain X" }));
    expect(prompt).toContain("Chain-of-Verification");
    expect(prompt).toContain("explain X");
  });
});

describe("four-perspective-wrapper strategy", () => {
  it("always applies", () => {
    expect(fourPerspectiveWrapperStrategy.applies(makeArtifact())).toBe(true);
  });

  it("buildPrompt names the four perspectives", () => {
    const prompt = fourPerspectiveWrapperStrategy.buildPrompt(makeArtifact());
    expect(prompt).toContain("IMPLEMENTER");
    expect(prompt).toContain("REVIEWER");
    expect(prompt).toContain("TESTER");
    expect(prompt).toContain("USER");
  });

  it("parses with confidence clamping (>1 -> 1)", () => {
    const v = fourPerspectiveWrapperStrategy.parse(
      '{"verdict":"pass","confidence":1.5,"concerns":[]}',
    );
    expect(v.confidence).toBe(1);
  });

  it("parses with confidence clamping (<0 -> 0)", () => {
    const v = fourPerspectiveWrapperStrategy.parse(
      '{"verdict":"pass","confidence":-0.5,"concerns":[]}',
    );
    expect(v.confidence).toBe(0);
  });
});

describe("strategy registry", () => {
  it("every M1 strategy has a unique name", () => {
    const names = new Set([
      safetyStrategy.name,
      faithfulnessStrategy.name,
      formatStrategy.name,
    ]);
    expect(names.size).toBe(3);
  });

  it("every full-set strategy has a unique name", () => {
    const all = [
      safetyStrategy.name,
      faithfulnessStrategy.name,
      formatStrategy.name,
      planActionMatchStrategy.name,
      hallucinationStrategy.name,
      guardianWrapperStrategy.name,
      fourPerspectiveWrapperStrategy.name,
      coveWrapperStrategy.name,
    ];
    expect(new Set(all).size).toBe(all.length); // 8 unique names
  });
});
