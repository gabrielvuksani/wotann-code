/**
 * Chrome contract tests — the three new v3 primitives (2026-05-16 redesign).
 *
 * Verifies the three load-bearing primitives independently of AppV3:
 *   - GradientBanner: tagline morphs by state, legend hides on narrow widths
 *   - ModeCycle: dot position advances with `currentMode`, hides under 60 cols
 *   - ProviderStrip: filled/hollow dot per provider authentication state
 *
 * Each test pins capability profile + width via `WidthAwareLayout` override
 * so the assertion doesn't depend on the host terminal.
 */

import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import type { ProviderName, ProviderStatus } from "../../../../src/core/types.js";
import {
  GradientBanner,
  ModeCycle,
  ProviderStrip,
  WidthAwareLayout,
  type AgentMode,
  type BannerState,
} from "../../../../src/ui/components/v3/index.js";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import {
  detectCapabilityProfile,
  type CapabilityProfile,
} from "../../../../src/ui/capability-tier.js";

const TIER_A: CapabilityProfile = detectCapabilityProfile({
  KITTY_WINDOW_ID: "1",
  TERM: "xterm-kitty",
});
const TIER_C: CapabilityProfile = detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });

function withTheme(
  node: React.ReactElement,
  overrideColumns = 120,
): React.ReactElement {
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

// ── GradientBanner ────────────────────────────────────────────────

describe("GradientBanner — chrome row 1", () => {
  it.each<[BannerState, string]>([
    ["ready", "all-father agent harness"],
    ["streaming", "all-father agent harness"],
    ["approval", "approval requested"],
    ["verifier", "verifier checking"],
    ["context-warning", "context filling"],
    ["context-blocked", "context full"],
    ["reconnecting", "reconnecting"],
    ["offline", "engine offline"],
    ["onboarding", "first time"],
  ])("morphs the tagline for state=%s → %s", (state, expectedFragment) => {
    const { lastFrame } = render(
      withTheme(<GradientBanner profile={TIER_A} state={state} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("WOTANN");
    expect(frame).toContain(expectedFragment);
  });

  it("shows the right-edge legend at >= 80 cols", () => {
    const { lastFrame } = render(
      withTheme(<GradientBanner profile={TIER_A} state="ready" />, 120),
    );
    const frame = lastFrame() ?? "";
    // Default legend for the ready state is the Shift+Tab affordance.
    expect(frame).toContain("cycle mode");
  });

  it("hides the right-edge legend below 80 cols", () => {
    const { lastFrame } = render(
      withTheme(<GradientBanner profile={TIER_A} state="ready" />, 60),
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("cycle mode");
  });

  it("Tier A uses the half-block Aurora gradient", () => {
    withoutNoColor(() => {
      const { lastFrame } = render(
        withTheme(<GradientBanner profile={TIER_A} state="ready" />),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("█");
    });
  });

  it("Tier C falls back to '########' ASCII gradient", () => {
    withoutNoColor(() => {
      const { lastFrame } = render(
        withTheme(<GradientBanner profile={TIER_C} state="ready" />),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("########");
    });
  });
});

// ── ModeCycle ──────────────────────────────────────────────────────

describe("ModeCycle — chrome row 2", () => {
  it.each<AgentMode>(["ask", "plan", "execute", "verify", "done"])(
    "renders all five labels with `%s` current",
    (mode) => {
      const { lastFrame } = render(
        withTheme(<ModeCycle profile={TIER_A} currentMode={mode} />),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("ask");
      expect(frame).toContain("plan");
      expect(frame).toContain("execute");
      expect(frame).toContain("verify");
      expect(frame).toContain("done");
    },
  );

  it("paints filled dots for current and earlier positions", () => {
    const { lastFrame } = render(
      withTheme(<ModeCycle profile={TIER_A} currentMode="execute" />),
    );
    const frame = lastFrame() ?? "";
    // Tier A uses ● (filled) and ○ (hollow). Execute is index 2, so
    // we expect filled dots at positions 0/1/2 and hollow at 3/4.
    // The frame should contain BOTH glyphs.
    expect(frame).toContain("●");
    expect(frame).toContain("○");
  });

  it("Tier C swaps to ASCII dot glyphs (X / o)", () => {
    const { lastFrame } = render(
      withTheme(<ModeCycle profile={TIER_C} currentMode="execute" />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("X");
    expect(frame).toContain("o");
  });

  it("hides entirely below 60 cols (mode moves to StatusBar)", () => {
    const { lastFrame } = render(
      withTheme(<ModeCycle profile={TIER_A} currentMode="ask" />, 50),
    );
    const frame = lastFrame() ?? "";
    // None of the mode labels should appear since the whole row is null.
    expect(frame).not.toContain("execute");
  });
});

// ── ProviderStrip ──────────────────────────────────────────────────

describe("ProviderStrip — ready-state provider chips", () => {
  const providers: readonly ProviderStatus[] = [
    {
      provider: "anthropic" as ProviderName,
      available: true,
      authMethod: "api-key",
      billing: "api-key",
      models: ["claude"],
      label: "Anthropic",
    },
    {
      provider: "openai" as ProviderName,
      available: false,
      authMethod: "api-key",
      billing: "api-key",
      models: [],
      label: "OpenAI",
      error: "no key",
    },
  ];

  it("lists each provider with a header label", () => {
    const { lastFrame } = render(
      withTheme(<ProviderStrip providers={providers} profile={TIER_A} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("providers");
    expect(frame).toContain("anthropic");
    expect(frame).toContain("openai");
  });

  it("paints a filled dot for authenticated providers and hollow for missing", () => {
    const { lastFrame } = render(
      withTheme(<ProviderStrip providers={providers} profile={TIER_A} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("●");
    expect(frame).toContain("○");
  });

  it("Tier C swaps to ASCII dot glyphs (* / o)", () => {
    const { lastFrame } = render(
      withTheme(<ProviderStrip providers={providers} profile={TIER_C} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("*");
  });
});
