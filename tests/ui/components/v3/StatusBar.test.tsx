/**
 * StatusBar — width breakpoint tests.
 *
 * Four width tiers (wide / standard / narrow / tight) reveal a
 * different cluster of fields. The bar always renders the gauge +
 * percent + tier indicator, and at each tier-up adds one or more
 * fields (mode pill → model → provider → cost → R·E·B).
 *
 * Tests pin the columnsOverride prop so we don't depend on the live
 * stdout width during CI runs.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { StatusBar, WidthAwareLayout } from "../../../../src/ui/components/v3/index.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";

function withTheme(node: React.ReactElement, overrideColumns: number): React.ReactElement {
  return (
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={overrideColumns}>{node}</WidthAwareLayout>
    </ThemeProvider>
  );
}

const tierAProfile = detectCapabilityProfile({
  KITTY_WINDOW_ID: "123",
  TERM: "xterm-kitty",
});
const tierCProfile = detectCapabilityProfile({
  TMUX: "/tmp/tmux/0,1,0",
});

describe("StatusBar — width breakpoints", () => {
  it("tight (<60) shows gauge + mode + tier only", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="gpt-5"
          provider="openai"
          mode="plan"
          usedTokens={1000}
          maxTokens={10000}
          costUsd={0.5}
          reads={3}
          edits={1}
          bashCalls={0}
          profile={tierAProfile}
          columnsOverride={50}
        />,
        50,
      ),
    );
    const frame = lastFrame() ?? "";
    // Percentage indicator and mode pill present
    expect(frame).toContain("%");
    expect(frame).toContain("plan");
    // Compact model name (with `gpt-` prefix stripped) is NOT
    // rendered at the tight breakpoint.
    expect(frame).not.toContain("openai");
  });

  it("narrow (60-79) adds model + cost", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="gpt-5"
          provider="openai"
          mode="plan"
          usedTokens={1000}
          maxTokens={10000}
          costUsd={0.5}
          reads={0}
          edits={0}
          bashCalls={0}
          profile={tierAProfile}
          columnsOverride={70}
        />,
        70,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("%");
    expect(frame).toContain("5"); // compact model "5" remains
    // Cost appears at narrow tier.
    expect(frame).toContain("$");
    // Provider name is dropped at narrow tier — only standard+ shows it.
    expect(frame).not.toContain("openai");
  });

  it("standard (80-119) adds provider name", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="gpt-5"
          provider="openai"
          mode="default"
          usedTokens={1000}
          maxTokens={10000}
          costUsd={0.123}
          reads={0}
          edits={0}
          bashCalls={0}
          profile={tierAProfile}
          columnsOverride={100}
        />,
        100,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("openai");
    expect(frame).toContain("default");
    expect(frame).toContain("$");
  });

  it("wide (≥120) includes provider + tool-activity cluster", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="gpt-5"
          provider="openai"
          mode="auto"
          usedTokens={1000}
          maxTokens={10000}
          costUsd={0.5}
          reads={3}
          edits={1}
          bashCalls={2}
          profile={tierAProfile}
          columnsOverride={140}
        />,
        140,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("openai");
    expect(frame).toContain("auto");
    // R·E·B activity cluster — `R3` `E1` `B2` substrings present
    expect(frame).toContain("R3");
    expect(frame).toContain("E1");
    expect(frame).toContain("B2");
  });
});

describe("StatusBar — tier-aware glyphs", () => {
  it("Tier A renders the ▲ tier indicator on the right edge", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="m"
          provider="p"
          mode="default"
          usedTokens={0}
          maxTokens={100}
          costUsd={0}
          reads={0}
          edits={0}
          bashCalls={0}
          profile={tierAProfile}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("▲");
  });

  it("Tier C renders the ASCII 'C' tier indicator", () => {
    const { lastFrame } = render(
      withTheme(
        <StatusBar
          model="m"
          provider="p"
          mode="default"
          usedTokens={0}
          maxTokens={100}
          costUsd={0}
          reads={0}
          edits={0}
          bashCalls={0}
          profile={tierCProfile}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    // ASCII fallback letter present in the right-edge indicator slot.
    expect(frame).toContain("C");
  });
});
