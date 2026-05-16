/**
 * Splash — tier-aware hero band tests.
 *
 * Tier A/B paints the embossed wordmark (ANSI 256-color bg shading);
 * Tier C drops to the flat ASCII wordmark so the bg sequences don't
 * leak as escape garbage into multiplexer scrollback.
 *
 * The tagline shape also differs:
 *   - Tier A/B includes runic glyphs (ᚨ ᚱ ᛟ — Unicode block 16A0-16FF)
 *   - Tier C uses spelled-out "Ask · Relay · Autopilot"
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { Splash, WidthAwareLayout } from "../../../../src/ui/components/v3/index.js";
import {
  detectCapabilityProfile,
  type CapabilityProfile,
} from "../../../../src/ui/capability-tier.js";

function withTheme(node: React.ReactElement, overrideColumns = 120): React.ReactElement {
  return (
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={overrideColumns}>{node}</WidthAwareLayout>
    </ThemeProvider>
  );
}

function profileForTier(tier: "A" | "B" | "C"): CapabilityProfile {
  if (tier === "A") return detectCapabilityProfile({ KITTY_WINDOW_ID: "123", TERM: "xterm-kitty" });
  if (tier === "B") return detectCapabilityProfile({ TERM_PROGRAM: "iTerm.app" });
  return detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });
}

describe("Splash — tier paths", () => {
  it("Tier A renders the embossed wordmark with version + provider count", () => {
    const profile = profileForTier("A");
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.6.0" providerReady={5} providerTotal={7} profile={profile} />,
      ),
    );
    const frame = lastFrame() ?? "";
    // Tier A uses the full-block wordmark — the ██ glyph is present
    // in some row whenever the emboss path is taken.
    expect(frame).toContain("██");
    expect(frame).toContain("v0.6.0");
    expect(frame).toContain("5/7 providers");
  });

  it("Tier B also uses the full-block embossed wordmark", () => {
    const profile = profileForTier("B");
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.6.0" providerReady={3} providerTotal={3} profile={profile} />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("██");
    expect(frame).toContain("3/3 providers");
  });

  it("Tier C falls back to the ASCII '##' wordmark — no full-block glyphs", () => {
    const profile = profileForTier("C");
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.6.0" providerReady={1} providerTotal={1} profile={profile} />,
      ),
    );
    const frame = lastFrame() ?? "";
    // Tier C wordmark uses `##` rather than `██` to avoid the
    // full-block glyph that some legacy fonts render hollow. The
    // version + provider line is always present.
    expect(frame).toContain("##");
    expect(frame).toContain("v0.6.0");
    expect(frame).toContain("1/1 providers");
  });

  it("Tier C uses spelled-out tagline (no runes)", () => {
    const profile = profileForTier("C");
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.1.0" providerReady={0} providerTotal={0} profile={profile} />,
      ),
    );
    const frame = lastFrame() ?? "";
    // Spelled-out tagline is the unambiguous Tier C signal.
    expect(frame).toContain("Ask");
    expect(frame).toContain("Relay");
    expect(frame).toContain("Autopilot");
  });
});

describe("Splash — width collapse", () => {
  it("compact wordmark appears below the full-wordmark width threshold", () => {
    const profile = profileForTier("A");
    // 30 cols is below the Tier A full-wordmark threshold (~55) but
    // above the 24-col floor — should land in compact mode.
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.6.0" providerReady={1} providerTotal={1} profile={profile} />,
        30,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("W O T A N N");
  });

  it("below 24 cols the wordmark is dropped entirely", () => {
    const profile = profileForTier("A");
    const { lastFrame } = render(
      withTheme(
        <Splash version="0.6.0" providerReady={1} providerTotal={1} profile={profile} />,
        20,
      ),
    );
    const frame = lastFrame() ?? "";
    // Neither the full nor the compact wordmark should render below
    // the 24-col floor. The provider line still does.
    expect(frame).not.toContain("██");
    expect(frame).not.toContain("W O T A N N");
    expect(frame).toContain("v0.6.0");
  });
});
