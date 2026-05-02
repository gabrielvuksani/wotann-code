/**
 * OpenCode Zen research-metadata tests — verifies the typed metadata
 * record correctly captures the 2026-05-01 research finding that
 * OpenCode Zen is signup-gated and CANNOT be wired as an anonymous
 * adapter.
 */

import { describe, it, expect } from "vitest";
import { OPENCODE_ZEN_RESEARCH } from "../../../src/providers/public-tier/opencode-zen-research.js";

describe("OpenCode Zen research metadata", () => {
  it("flags the service as having NO anonymous tier", () => {
    expect(OPENCODE_ZEN_RESEARCH.anonymousTier).toBe(false);
  });

  it("documents the source URL the research was verified against", () => {
    expect(OPENCODE_ZEN_RESEARCH.sourceUrl).toContain("opencode.ai/docs/zen");
    expect(OPENCODE_ZEN_RESEARCH.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("explains WHY the service can't be proxied (signup + billing required)", () => {
    expect(OPENCODE_ZEN_RESEARCH.reason).toContain("signup");
    expect(OPENCODE_ZEN_RESEARCH.reason).toContain("billing");
  });

  it("captures the canonical endpoint URLs for future authenticated adapters", () => {
    expect(OPENCODE_ZEN_RESEARCH.endpoints).toContain(
      "https://opencode.ai/zen/v1/chat/completions",
    );
    expect(OPENCODE_ZEN_RESEARCH.endpoints).toContain("https://opencode.ai/zen/v1/messages");
    expect(OPENCODE_ZEN_RESEARCH.endpoints.length).toBeGreaterThanOrEqual(3);
  });

  it("lists known model families surfaced in the docs", () => {
    expect(OPENCODE_ZEN_RESEARCH.knownModels.length).toBeGreaterThan(0);
    // All entries must be lowercase model identifiers, no spaces.
    for (const m of OPENCODE_ZEN_RESEARCH.knownModels) {
      expect(m).toMatch(/^[a-z0-9._-]+$/);
    }
  });

  it("points to where a future adapter would live", () => {
    expect(OPENCODE_ZEN_RESEARCH.futureAdapterPath).toMatch(/^src\/providers\/.*\.ts$/);
  });
});
