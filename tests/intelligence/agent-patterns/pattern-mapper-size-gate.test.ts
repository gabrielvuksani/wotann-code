/**
 * Tests for the model-size-aware pattern gate.
 *
 * Closes the regression vector documented by Huang et al. 2310.01798
 * (intrinsic self-reflection degrades sub-13B models) and CRITIC
 * arXiv:2305.11738 (small models need EXTERNAL feedback, not just
 * self-reflection). The pattern-mapper now refuses to recommend
 * `regresses`-marked patterns for tiers where the evidence shows a
 * measured negative delta.
 *
 * Truth table for Reflexion (the canonical regressing pattern):
 *   model               | tier  | suggests Reflexion?
 *   ────────────────────────────────────────────────────
 *   gemma-3-4b          | small | NO
 *   qwen2.5-coder:7b    | small | NO
 *   llama-3.1-8b        | small | NO
 *   yi-9b-chat          | medium| YES (neutral — no regression)
 *   claude-opus-4-7     | large | YES (boosted +2 — large benefits)
 *   gemma-2b            | tiny  | NO
 *   custom-finetune     | unknown| YES (no evidence either way)
 *
 * Plus the escape hatch: `includeRegressions: true` overrides the
 * gate so callers with external feedback (test runner / type-check
 * output) can still opt in.
 */

import { describe, it, expect } from "vitest";
import {
  suggestPatternsForModel,
  suggestPatterns,
} from "../../../src/intelligence/agent-patterns/catalog.js";

const REFLEXION_TASK = "previous attempt failed — retry with lessons from the mistake";

describe("suggestPatternsForModel — Reflexion regression gate", () => {
  it("DROPS Reflexion when model is tiny (sub-3B)", () => {
    const out = suggestPatternsForModel(REFLEXION_TASK, "gemma-2b", { limit: 10 });
    const names = out.map((s) => s.pattern.name);
    expect(names).not.toContain("Reflexion");
  });

  it("DROPS Reflexion when model is small (3-8B)", () => {
    for (const m of ["gemma-3-4b", "qwen2.5-coder:7b", "llama-3.1-8b"]) {
      const out = suggestPatternsForModel(REFLEXION_TASK, m, { limit: 10 });
      const names = out.map((s) => s.pattern.name);
      expect(names, `expected no Reflexion for ${m}`).not.toContain("Reflexion");
    }
  });

  it("KEEPS Reflexion when model is medium (9-30B) as neutral", () => {
    const out = suggestPatternsForModel(REFLEXION_TASK, "yi-9b-chat", { limit: 10 });
    const names = out.map((s) => s.pattern.name);
    expect(names).toContain("Reflexion");
  });

  it("KEEPS Reflexion at large tier with the boost note", () => {
    const out = suggestPatternsForModel(REFLEXION_TASK, "claude-opus-4-7", { limit: 10 });
    const reflex = out.find((s) => s.pattern.name === "Reflexion");
    expect(reflex).toBeDefined();
    // Boost rationale appended.
    expect(reflex?.rationale).toMatch(/large-tier model benefits/);
  });

  it("KEEPS Reflexion when tier is unknown (no evidence to gate on)", () => {
    const out = suggestPatternsForModel(REFLEXION_TASK, "custom-finetune-2026", {
      limit: 10,
    });
    const names = out.map((s) => s.pattern.name);
    expect(names).toContain("Reflexion");
  });
});

describe("suggestPatternsForModel — boost effect on large models", () => {
  it("boosts score by +2 for patterns marked 'boosts' at the active tier", () => {
    const raw = suggestPatterns(REFLEXION_TASK, 10).find((s) => s.pattern.name === "Reflexion");
    const boosted = suggestPatternsForModel(REFLEXION_TASK, "claude-opus-4-7", {
      limit: 10,
    }).find((s) => s.pattern.name === "Reflexion");
    expect(raw).toBeDefined();
    expect(boosted).toBeDefined();
    if (!raw || !boosted) throw new Error("unreachable");
    expect(boosted.score).toBe(raw.score + 2);
  });
});

describe("suggestPatternsForModel — escape hatch", () => {
  it("includeRegressions: true returns Reflexion even on a small model", () => {
    const out = suggestPatternsForModel(REFLEXION_TASK, "qwen2.5-coder:7b", {
      limit: 10,
      includeRegressions: true,
    });
    const names = out.map((s) => s.pattern.name);
    expect(names).toContain("Reflexion");
  });
});

describe("suggestPatternsForModel — backward compatibility", () => {
  it("patterns without an `applicability` field are NOT filtered (kept across all tiers)", () => {
    // The REFLEXION_TASK matches multiple patterns. After Reflexion is
    // gated out for small models, OTHER matched patterns (Critic-Refine,
    // Chain-of-Verification, etc. which have no `applicability` set)
    // should still survive — the gate is targeted, not blanket.
    for (const m of ["gemma-2b", "qwen-7b", "yi-9b-chat", "claude-opus-4-7"]) {
      const out = suggestPatternsForModel(REFLEXION_TASK, m, { limit: 10 });
      const names = out.map((s) => s.pattern.name);
      // At least one non-Reflexion pattern must remain — proves the
      // gate is selective rather than wiping every match.
      expect(out.length).toBeGreaterThan(0);
      const nonReflexion = names.filter((n) => n !== "Reflexion");
      expect(nonReflexion.length).toBeGreaterThan(0);
    }
  });
});
