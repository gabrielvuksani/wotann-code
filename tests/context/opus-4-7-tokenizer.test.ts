/**
 * Tests for S0-2 from research-2026-sota.md:
 *   Opus 4.7's new tokenizer uses ~35% more tokens than 4.6 for the
 *   same text. WOTANN's budget heuristics must scale the chars/4
 *   baseline by 1.35x when the active model is Opus 4.7.
 *
 * Covered surfaces:
 *   - src/context/inspector.ts: `estimateTokens(text, model?)` + the
 *     `tokenMultiplierForModel(model)` helper
 *   - src/context/budget-estimator.ts: `estimateContextBudget` honors
 *     `options.model` and scales per-file + aggregate counts
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  estimateTokens,
  tokenMultiplierForModel,
  OPUS_4_7_TOKEN_MULTIPLIER,
} from "../../src/context/inspector.js";
import { estimateContextBudget } from "../../src/context/budget-estimator.js";

describe("tokenMultiplierForModel", () => {
  it("returns 1.35 for claude-opus-4-7", () => {
    expect(tokenMultiplierForModel("claude-opus-4-7")).toBe(OPUS_4_7_TOKEN_MULTIPLIER);
    expect(OPUS_4_7_TOKEN_MULTIPLIER).toBe(1.35);
  });

  it("returns 1.35 for date-tagged variants", () => {
    expect(tokenMultiplierForModel("claude-opus-4-7-20251101")).toBe(1.35);
  });

  it("is case-insensitive", () => {
    expect(tokenMultiplierForModel("Claude-Opus-4-7")).toBe(1.35);
    expect(tokenMultiplierForModel("CLAUDE-OPUS-4-7")).toBe(1.35);
  });

  it("returns 1.0 for Opus 4.6 (prior tokenizer)", () => {
    expect(tokenMultiplierForModel("claude-opus-4-6")).toBe(1.0);
    expect(tokenMultiplierForModel("claude-opus-4-6-20251015")).toBe(1.0);
  });

  it("returns 1.0 for sonnet/haiku/other models", () => {
    expect(tokenMultiplierForModel("claude-sonnet-4-7")).toBe(1.0);
    expect(tokenMultiplierForModel("claude-haiku-4-5")).toBe(1.0);
    expect(tokenMultiplierForModel("gpt-5.5")).toBe(1.0);
    expect(tokenMultiplierForModel("gemini-3.1-pro")).toBe(1.0);
  });

  it("returns 1.0 for undefined/unknown models (preserves legacy estimate)", () => {
    expect(tokenMultiplierForModel(undefined)).toBe(1.0);
    expect(tokenMultiplierForModel("")).toBe(1.0);
    expect(tokenMultiplierForModel("some-future-model")).toBe(1.0);
  });
});

describe("estimateTokens — model-conditional baseline", () => {
  it("returns 0 for empty string regardless of model", () => {
    expect(estimateTokens("", "claude-opus-4-7")).toBe(0);
    expect(estimateTokens("", "claude-opus-4-6")).toBe(0);
    expect(estimateTokens("")).toBe(0);
  });

  it("preserves chars/4 baseline when no model is provided", () => {
    const text = "x".repeat(1000);
    expect(estimateTokens(text)).toBe(250); // 1000 / 4
  });

  it("preserves chars/4 baseline for Opus 4.6", () => {
    const text = "x".repeat(1000);
    expect(estimateTokens(text, "claude-opus-4-6")).toBe(250);
  });

  it("scales by 1.35x for Opus 4.7", () => {
    const text = "x".repeat(1000);
    // baseline = 250; 250 * 1.35 = 337.5 → ceil = 338
    expect(estimateTokens(text, "claude-opus-4-7")).toBe(338);
  });

  it("Opus 4.7 estimate is exactly 1.35x the 4.6 estimate (within ceil rounding)", () => {
    // The S0-2 contract: a 1000-char string should return ~135% of the
    // 4.6 estimate when the model is 4.7.
    const text = "abcdefghij".repeat(100); // 1000 chars
    const opus46 = estimateTokens(text, "claude-opus-4-6");
    const opus47 = estimateTokens(text, "claude-opus-4-7");
    expect(opus46).toBe(250);
    expect(opus47).toBe(338); // ceil(250 * 1.35)
    // Ratio is within 1% of 1.35 (rounding-tolerant)
    const ratio = opus47 / opus46;
    expect(ratio).toBeGreaterThanOrEqual(1.34);
    expect(ratio).toBeLessThanOrEqual(1.36);
  });

  it("works for date-tagged Opus 4.7 variants", () => {
    const text = "x".repeat(1000);
    expect(estimateTokens(text, "claude-opus-4-7-20251101")).toBe(338);
  });
});

describe("estimateContextBudget — Opus 4.7 multiplier", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-tokenizer-"));
    process.env["WOTANN_WORKSPACE_TRUST_OFF"] = "1";
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
  });

  it("scales per-file token counts by 1.35x for Opus 4.7", () => {
    // 4000-byte WOTANN.md
    writeFileSync(join(tempDir, "WOTANN.md"), "x".repeat(4000));

    const baseline = estimateContextBudget({ workspaceRoot: tempDir });
    const opus47 = estimateContextBudget({
      workspaceRoot: tempDir,
      model: "claude-opus-4-7",
    });

    expect(baseline.files.length).toBeGreaterThan(0);
    expect(opus47.files.length).toBe(baseline.files.length);

    // baseline: 4000 / 4 = 1000 tokens
    // opus 4.7: ceil(1000 * 1.35) = 1350 tokens
    const baselineFile = baseline.files.find((f) => f.label === "WOTANN.md");
    const opusFile = opus47.files.find((f) => f.label === "WOTANN.md");
    expect(baselineFile?.estimatedTokens).toBe(1000);
    expect(opusFile?.estimatedTokens).toBe(1350);
  });

  it("scales aggregate estimatedTokens by 1.35x for Opus 4.7", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "x".repeat(4000));
    writeFileSync(join(tempDir, "identity.md"), "y".repeat(2000));

    const baseline = estimateContextBudget({ workspaceRoot: tempDir });
    const opus47 = estimateContextBudget({
      workspaceRoot: tempDir,
      model: "claude-opus-4-7",
    });

    // Both files: 6000 bytes total. baseline = 1500. opus = ceil(1000*1.35) + ceil(500*1.35) = 1350 + 675 = 2025
    expect(baseline.estimatedTokens).toBe(1500);
    expect(opus47.estimatedTokens).toBe(2025);
  });

  it("does NOT scale tokens for non-Opus-4.7 models", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "x".repeat(4000));

    const sonnet = estimateContextBudget({
      workspaceRoot: tempDir,
      model: "claude-sonnet-4-7",
    });
    const opus46 = estimateContextBudget({
      workspaceRoot: tempDir,
      model: "claude-opus-4-6",
    });
    const baseline = estimateContextBudget({ workspaceRoot: tempDir });

    // All three return the same legacy estimate
    expect(sonnet.estimatedTokens).toBe(baseline.estimatedTokens);
    expect(opus46.estimatedTokens).toBe(baseline.estimatedTokens);
  });

  it("scales contextFraction when Opus 4.7 multiplier kicks in", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "x".repeat(4000));

    const baseline = estimateContextBudget({
      workspaceRoot: tempDir,
      maxContextTokens: 10_000,
    });
    const opus47 = estimateContextBudget({
      workspaceRoot: tempDir,
      maxContextTokens: 10_000,
      model: "claude-opus-4-7",
    });

    // Opus 4.7 takes a larger fraction of the same budget
    expect(opus47.contextFraction).toBeGreaterThan(baseline.contextFraction);
    // Within rounding tolerance of 1.35x
    const ratio = opus47.contextFraction / baseline.contextFraction;
    expect(ratio).toBeGreaterThanOrEqual(1.34);
    expect(ratio).toBeLessThanOrEqual(1.36);
  });
});
