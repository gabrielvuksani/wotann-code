/**
 * Tests for the mandatoryRetrieval amplifier flag.
 *
 * Closes deferred research item #5 from session memory
 * wotann-session-2026-05-16-fourth-pass: "Wire RAG into the mandatory
 * small-model preamble". Small models cannot effectively browse memory
 * mid-context; pre-fetched chunks injected into the prompt outperform
 * large context windows for sub-13B models.
 *
 * The amplifier doesn't run retrieval itself — it INSTRUCTS the model
 * to retrieve before planning. The caller is responsible for running
 * the retrieval step (typically via src/memory/hybrid-retrieval-v2.ts).
 */

import { describe, it, expect } from "vitest";
import { IntelligenceAmplifier } from "../../src/intelligence/amplifier.js";

describe("amplifier — mandatoryRetrieval flag", () => {
  it("is OFF by default (large-model behaviour unchanged)", () => {
    const amp = new IntelligenceAmplifier();
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    expect(result.amplified).not.toContain("BEFORE planning or coding, retrieve relevant context");
  });

  it("when enabled, injects the retrieval preamble on non-trivial tasks", () => {
    const amp = new IntelligenceAmplifier({ mandatoryRetrieval: true });
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    expect(result.amplified).toContain("BEFORE planning or coding, retrieve relevant context");
    expect(result.amplified).toContain("Search memory for prior decisions");
    expect(result.amplified).toContain("Read any referenced or adjacent files");
  });

  it("retrieval preamble appears BEFORE the planning preamble (order matters)", () => {
    const amp = new IntelligenceAmplifier({ mandatoryRetrieval: true });
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    const retrievalIdx = result.amplified.indexOf("BEFORE planning or coding, retrieve relevant context");
    const planningIdx = result.amplified.indexOf("BEFORE writing any code");
    expect(retrievalIdx).toBeGreaterThan(-1);
    expect(planningIdx).toBeGreaterThan(-1);
    // Retrieval should run FIRST so the plan is grounded in retrieved facts.
    expect(retrievalIdx).toBeLessThan(planningIdx);
  });

  it("skips entirely on trivial prompts (no preamble at all)", () => {
    // Same gate as mandatoryPlanning: trivial complexity short-circuits
    // before the section assembly so the retrieval preamble doesn't
    // fire on chitchat.
    const amp = new IntelligenceAmplifier({ mandatoryRetrieval: true });
    const result = amp.amplify("Hello");
    expect(result.taskComplexity).toBe("trivial");
    expect(result.amplified).toBe("Hello");
  });

  it("retrieval ON + planning OFF still injects retrieval", () => {
    const amp = new IntelligenceAmplifier({
      mandatoryRetrieval: true,
      mandatoryPlanning: false,
    });
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    expect(result.amplified).toContain("BEFORE planning or coding, retrieve relevant context");
    expect(result.amplified).not.toContain("BEFORE writing any code");
  });
});
