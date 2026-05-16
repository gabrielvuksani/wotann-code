/**
 * CapabilityTierIndicator — per-tier rendering tests.
 *
 * Each tier renders a different glyph in a different colour. The
 * snapshot here is intentionally text-based (frame string contains
 * the glyph) rather than colour-coded, because Ink's ANSI escapes
 * change with theme cycling and the goal of these tests is the
 * GLYPH choice, not the palette.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { CapabilityTierIndicator } from "../../../../src/ui/components/v3/index.js";
import {
  detectCapabilityProfile,
  type CapabilityProfile,
} from "../../../../src/ui/capability-tier.js";

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

function profileForTier(tier: "A" | "B" | "C"): CapabilityProfile {
  if (tier === "A") return detectCapabilityProfile({ KITTY_WINDOW_ID: "123", TERM: "xterm-kitty" });
  if (tier === "B") return detectCapabilityProfile({ TERM_PROGRAM: "iTerm.app" });
  return detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });
}

describe("CapabilityTierIndicator", () => {
  it("Tier A renders the ▲ glyph", () => {
    const profile = profileForTier("A");
    const { lastFrame } = render(withTheme(<CapabilityTierIndicator profile={profile} />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("▲");
  });

  it("Tier B renders the ■ glyph", () => {
    const profile = profileForTier("B");
    const { lastFrame } = render(withTheme(<CapabilityTierIndicator profile={profile} />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("■");
  });

  it("Tier C renders the ASCII fallback letter 'C'", () => {
    // The Tier C path falls back to ASCII letters so the indicator
    // itself stays readable on legacy terminals that lack ▢.
    const profile = profileForTier("C");
    const { lastFrame } = render(withTheme(<CapabilityTierIndicator profile={profile} />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("C");
  });

  it("verbose mode renders the tier letter + label", () => {
    const profile = profileForTier("A");
    const { lastFrame } = render(
      withTheme(<CapabilityTierIndicator profile={profile} verbose />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Tier A");
  });
});
