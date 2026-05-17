/**
 * Tests for the ModelTierBadge component + modelTierLabel helper.
 *
 * The badge itself is a thin Pill wrapper — we test the pure helpers
 * (tier mapping + label text) and the ink-testing-library smoke that
 * the component renders without throwing for every tier.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import {
  ModelTierBadge,
  modelTierLabel,
} from "../../../../src/ui/components/v3/ModelTierBadge.js";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";

describe("modelTierLabel", () => {
  it("returns 'tiny (<3B)' for a 2B model", () => {
    expect(modelTierLabel("gemma-2b")).toBe("tiny (<3B)");
  });

  it("returns 'small (3-8B)' for a 7B model", () => {
    expect(modelTierLabel("qwen2.5-coder:7b")).toBe("small (3-8B)");
  });

  it("returns 'medium (9-30B)' for a 14B model", () => {
    expect(modelTierLabel("qwen-14b-chat")).toBe("medium (9-30B)");
  });

  it("returns 'large (>30B)' for claude-opus-4-7", () => {
    expect(modelTierLabel("claude-opus-4-7")).toBe("large (>30B)");
  });

  it("returns 'unknown size' for an unrecognised name", () => {
    expect(modelTierLabel("custom-finetune-2026")).toBe("unknown size");
  });
});

describe("ModelTierBadge renders without throwing for every tier", () => {
  function renderWithTheme(node: React.ReactElement): string {
    const { lastFrame } = render(
      <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>,
    );
    return lastFrame() ?? "";
  }

  it("renders 't' pill for a tiny model", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="gemma-2b" />);
    expect(out).toContain("[t]");
  });

  it("renders 's' pill for a small model", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="qwen2.5-coder:7b" />);
    expect(out).toContain("[s]");
  });

  it("renders 'm' pill for a medium model", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="qwen-14b" />);
    expect(out).toContain("[m]");
  });

  it("renders 'L' pill for a large model", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="claude-opus-4-7" />);
    expect(out).toContain("[L]");
  });

  it("renders '?' pill for an unknown-tier model", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="custom-finetune" />);
    expect(out).toContain("[?]");
  });

  it("respects an explicit tier override", () => {
    const out = renderWithTheme(<ModelTierBadge modelId="claude-opus-4-7" tier="tiny" />);
    expect(out).toContain("[t]");
  });
});
