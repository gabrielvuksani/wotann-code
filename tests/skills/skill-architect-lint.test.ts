import { describe, it, expect } from "vitest";
import { lintSkillDescriptionArchitecture } from "../../src/skills/skill-architect-lint.js";

describe("skill-architect-lint", () => {
  it("accepts descriptions with positive and negative trigger guidance", () => {
    const result = lintSkillDescriptionArchitecture(
      "Generate release notes. Use when preparing changelogs from commits. Do not use when the user needs legal review.",
    );

    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("warns when negative trigger guidance is missing", () => {
    const result = lintSkillDescriptionArchitecture(
      "Generate release notes. Use when preparing changelogs from commits.",
    );

    expect(result.ok).toBe(true);
    expect(result.issues.map((issue) => issue.code)).toEqual(["missing-negative-trigger"]);
  });

  it("rejects descriptions over the Agent Skills 1024-character cap", () => {
    const result = lintSkillDescriptionArchitecture(
      `${"x".repeat(1025)} Use when testing. Do not use when shipping.`,
    );

    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "description-too-long")).toBe(true);
  });
});
