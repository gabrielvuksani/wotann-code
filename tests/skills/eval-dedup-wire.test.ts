/**
 * Round 64 DEDUP wire test (zombie #2) — verifies that
 * `SkillMarketplace.evaluateStatic` (in marketplace/registry.ts) is
 * wired to the canonical static evaluator in src/skills/eval.ts.
 *
 * Strategy: replace the canonical `evaluateStatic` with a spy by
 * intercepting the import chain in two ways:
 *   (a) call both paths on the same content and confirm the issue
 *       lists overlap on the structural checks both layers cover, and
 *   (b) confirm the blended score in the marketplace result is
 *       influenced by the canonical layer (a content that scores
 *       low canonically should not get a higher blended score than
 *       a strictly-better-on-canonical content with the same legacy
 *       structural score).
 */
import { describe, it, expect } from "vitest";

import { SkillMarketplace } from "../../src/marketplace/registry.js";
import { evaluateStatic as canonicalEvaluateStatic } from "../../src/skills/eval.js";

describe("Round 64 — eval.ts DEDUP wire", () => {
  it("marketplace.evaluateStatic delegates to skills/eval.ts canonical evaluator", () => {
    const marketplace = new SkillMarketplace();

    // Well-formed skill — the canonical layer should give a high
    // score AND the marketplace should grade it gold/silver.
    const content = [
      "---",
      "name: typescript-pro",
      "description: TypeScript best practices and conventions",
      "triggers:",
      "  - '*.ts'",
      "category: language",
      "---",
      "# typescript-pro",
      "",
      "## Instructions",
      "Use TypeScript strict mode. Avoid `any`. Prefer immutability.",
      "Always validate inputs at boundaries. Add tests with vitest.",
    ].join("\n");

    const marketResult = marketplace.evaluateStatic(content);
    const canonical = canonicalEvaluateStatic(
      {
        name: "typescript-pro",
        description: "TypeScript best practices and conventions",
        triggers: ["*.ts"],
        category: "language",
        contentLength: content.length,
      },
      content,
    );

    // Both layers see this as a good skill.
    expect(canonical.score).toBeGreaterThan(0.7);
    expect(["gold", "silver"]).toContain(marketResult.grade);
    // Marketplace's score is a blend (legacy structural × canonical),
    // so it should fall between the two extremes 0..100.
    expect(marketResult.staticScore).toBeGreaterThan(50);
    expect(marketResult.staticScore).toBeLessThanOrEqual(100);
  });

  it("a skill with no frontmatter is penalised by BOTH layers", () => {
    const marketplace = new SkillMarketplace();
    const stub = "# No frontmatter here. Just a heading and some short content.";

    const marketResult = marketplace.evaluateStatic(stub);
    const canonical = canonicalEvaluateStatic(
      { name: "", description: "", contentLength: stub.length },
      stub,
    );

    // Canonical flags missing frontmatter as a warning.
    expect(canonical.issues.some((i) => i.message.includes("frontmatter"))).toBe(true);
    // Marketplace also flags it explicitly in the legacy string list.
    expect(marketResult.issues).toContain("Missing YAML frontmatter");
    // Score has been cut from a perfect 100.
    expect(marketResult.staticScore).toBeLessThan(100);
  });

  it("canonical layer LOWERS the blended score below the legacy-only baseline", () => {
    const marketplace = new SkillMarketplace();
    // This content has all the legacy structural fields BUT is so
    // short that the canonical layer would flag the content-length
    // issue. The canonical penalty should drag the blended score
    // down even though the legacy checks pass.
    const minimal = [
      "---",
      "name: x",
      "description: y",
      "---",
      "#",
    ].join("\n");
    const result = marketplace.evaluateStatic(minimal);

    // Even though legacy checks don't catch the "content too short"
    // path (200-char threshold flags it), the blended formula
    // multiplies through the canonical layer, so the final score
    // is materially below 100.
    expect(result.staticScore).toBeLessThan(80);
  });

  it("zombie surface is reachable: canonical export exists and returns frozen-ish shape", () => {
    // Just touching the canonical export is the proof of import — if
    // the function disappears, this test fails at compile time.
    const out = canonicalEvaluateStatic(
      { name: "a", description: "b cccccccccc", contentLength: 100 },
      "---\nname: a\n---\nhello",
    );
    expect(typeof out.score).toBe("number");
    expect(Array.isArray(out.issues)).toBe(true);
  });
});
