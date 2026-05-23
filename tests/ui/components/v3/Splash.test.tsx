/**
 * Splash — v3 chrome-contract boot state tests (2026-05-16 redesign).
 *
 * The new Splash is the BOOT moment only — gradient strip + WOTANN +
 * "initializing…" subtitle. The big embossed wordmark + runic tagline
 * from the v3-original have been replaced; the steady-state ready UX is
 * composed by AppV3 from GradientBanner + ModeCycle + ProviderStrip
 * (see AppV3.test.tsx).
 *
 * What we still verify here:
 *   - Tier A/B paints the truecolor gradient (`█▇▆▅▄▃▂▁` half-blocks)
 *   - Tier C falls back to plain `########` (no half-block glyphs)
 *   - All tiers render the WOTANN identity + version + provider count
 *   - The "initializing…" affordance is present so users know it's boot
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

function withoutNoColor<T>(run: () => T): T {
  const previousNoColor = process.env["NO_COLOR"];
  delete process.env["NO_COLOR"];
  try {
    return run();
  } finally {
    if (previousNoColor === undefined) delete process.env["NO_COLOR"];
    else process.env["NO_COLOR"] = previousNoColor;
  }
}

function profileForTier(tier: "A" | "B" | "C"): CapabilityProfile {
  if (tier === "A") return detectCapabilityProfile({ KITTY_WINDOW_ID: "123", TERM: "xterm-kitty" });
  if (tier === "B") return detectCapabilityProfile({ TERM_PROGRAM: "iTerm.app" });
  return detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });
}

describe("Splash — tier paths", () => {
  it("Tier A renders the Aurora half-block gradient + identity + provider count", () => {
    withoutNoColor(() => {
      const profile = profileForTier("A");
      const { lastFrame } = render(
        withTheme(
          <Splash version="0.6.0" providerReady={5} providerTotal={7} profile={profile} />,
        ),
      );
      const frame = lastFrame() ?? "";
      // Tier A/B uses the truecolor half-block gradient.
      expect(frame).toContain("█");
      expect(frame).toContain("WOTANN");
      expect(frame).toContain("v0.6.0");
      expect(frame).toContain("5/7 providers");
      // Boot affordance: the "initializing…" subtitle tells users this is
      // a transient frame, not the steady-state ready UI.
      expect(frame).toContain("initializing");
    });
  });

  it("Tier B also uses the half-block gradient", () => {
    withoutNoColor(() => {
      const profile = profileForTier("B");
      const { lastFrame } = render(
        withTheme(
          <Splash version="0.6.0" providerReady={3} providerTotal={3} profile={profile} />,
        ),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("█");
      expect(frame).toContain("WOTANN");
      expect(frame).toContain("3/3 providers");
    });
  });

  it("Tier C falls back to plain '########' (no half-block glyphs)", () => {
    withoutNoColor(() => {
      const profile = profileForTier("C");
      const { lastFrame } = render(
        withTheme(
          <Splash version="0.6.0" providerReady={1} providerTotal={1} profile={profile} />,
        ),
      );
      const frame = lastFrame() ?? "";
      // Tier C gradient is the ASCII `########` row — half-block glyphs
      // do not paint reliably under multiplexers.
      expect(frame).toContain("########");
      expect(frame).not.toContain("█");
      expect(frame).toContain("WOTANN");
      expect(frame).toContain("v0.6.0");
      expect(frame).toContain("1/1 providers");
    });
  });
});

describe("Splash — width invariance", () => {
  // The new Splash is intentionally compact (2 rows) so no width-collapse
  // logic is needed below 24 cols — it just truncates naturally. The chrome
  // contract delegates the steady-state width logic to GradientBanner /
  // ModeCycle / StatusBar, not to Splash.
  it("renders the gradient + identity at narrow widths (30 cols)", () => {
    withoutNoColor(() => {
      const profile = profileForTier("A");
      const { lastFrame } = render(
        withTheme(
          <Splash version="0.6.0" providerReady={1} providerTotal={1} profile={profile} />,
          30,
        ),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("█");
      expect(frame).toContain("WOTANN");
      expect(frame).toContain("v0.6.0");
    });
  });
});
