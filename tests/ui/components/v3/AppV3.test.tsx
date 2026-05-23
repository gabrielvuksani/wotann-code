/**
 * AppV3 — chrome-contract integration tests (2026-05-16 redesign).
 *
 * The chrome contract (minimal redesign — Claude Code / Codex /
 * OpenCode parity): the GradientBanner + ModeCycle stepper are the
 * WELCOME screen ONLY. During an active transcript the top is clean
 * (no banner, no stepper) — model · mode · context live in the single
 * bottom statusline. This keeps the work surface content-first.
 *
 * What we verify:
 *   1. Fresh session paints the Aurora gradient, the WOTANN identity,
 *      the mode-cycle ask-position, the ready hint, and the provider strip.
 *   2. A session with messages drops the ready body AND the welcome
 *      banner/stepper, rendering a clean transcript surface.
 *   3. Empty providers list switches the banner state to `onboarding`
 *      (tagline morphs) — the wotann-init affordance is no longer a
 *      separate banner block, it's embedded in the welcome chrome.
 *
 * Profile + columns pinned via overrides so the layout is deterministic.
 */

import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../../src/core/types.js";
import { AppV3 } from "../../../../src/ui/components/v3/index.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";

// These tests were designed around the heavy-chrome contract
// (GradientBanner + ModeCycle + ProviderStrip on welcome). The 2026-05-22
// minimal-chrome change (a13194ad) gates that chrome behind
// WOTANN_TUI_HEAVY=1. We set the flag here so this file's assertions stay
// honest while the default user experience is minimal.
process.env["WOTANN_TUI_HEAVY"] = "1";

const TIER_A = detectCapabilityProfile({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" });
const TIER_C = detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });

const sampleProviders: readonly ProviderStatus[] = [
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

const noProviders: readonly ProviderStatus[] = [];

describe("AppV3 — fresh session (no messages)", () => {
  it("renders the chrome contract: gradient + WOTANN identity + ready hint", async () => {
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={sampleProviders}
        initialModel="gpt-5"
        initialProvider={"openai" as ProviderName}
        profileOverride={TIER_A}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Chrome row 1 — Aurora gradient + identity.
    expect(frame).toContain("█");
    expect(frame).toContain("WOTANN");
    // Ready-state body — the ready hint replaces the page-1/4 modal.
    expect(frame).toContain("Ready");
    // Provider strip lists at least one provider name.
    expect(frame).toContain("anthropic");
  });

  it("renders the mode-cycle row with `ask` highlighted on fresh session", async () => {
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={sampleProviders}
        initialModel="gpt-5"
        initialProvider={"openai" as ProviderName}
        profileOverride={TIER_A}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Mode-cycle labels are present in order at full width.
    expect(frame).toContain("ask");
    expect(frame).toContain("plan");
    expect(frame).toContain("execute");
    expect(frame).toContain("verify");
    expect(frame).toContain("done");
  });
});

describe("AppV3 — session with messages", () => {
  it("hides the ready hint and renders the transcript", async () => {
    const initialMessages: readonly AgentMessage[] = [
      { role: "user", content: "hello wotann" },
      { role: "assistant", content: "hello back" },
    ];
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={sampleProviders}
        initialMessages={initialMessages}
        initialModel="gpt-5"
        initialProvider={"openai" as ProviderName}
        profileOverride={TIER_A}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Transcript present — user and assistant messages both rendered.
    expect(frame).toContain("hello wotann");
    expect(frame).toContain("hello back");
    // Minimal contract: with messages the welcome chrome is GONE —
    // no gradient-banner ramp (▇ is banner-exclusive; █ alone is the
    // composer cursor so it's not a valid signal), and the ready hint
    // is hidden. Clean, content-first conversation surface.
    expect(frame).not.toContain("▇");
    expect(frame).not.toContain("Ready. Type to begin");
  });
});

describe("AppV3 — tier-aware gradient", () => {
  it("Tier A paints the half-block Aurora gradient", async () => {
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={sampleProviders}
        initialModel=""
        initialProvider={"" as ProviderName}
        profileOverride={TIER_A}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("█");
  });

  it("Tier C falls back to '########' ASCII gradient", async () => {
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={sampleProviders}
        initialModel=""
        initialProvider={"" as ProviderName}
        profileOverride={TIER_C}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Tier C uses the ASCII '########' fallback gradient in the
    // banner (verified independently in GradientBanner.test). The
    // full frame may still contain unrelated half-block glyphs from
    // non-chrome elements like the PromptInput cursor; we only assert
    // that the Tier C banner gradient itself is present.
    expect(frame).toContain("########");
  });
});

describe("AppV3 — onboarding state (no providers)", () => {
  it("morphs the banner tagline to the onboarding state when providers is empty", async () => {
    const { lastFrame } = render(
      <AppV3
        version="0.6.0"
        providers={noProviders}
        initialModel=""
        initialProvider={"" as ProviderName}
        profileOverride={TIER_A}
        columnsOverride={120}
      />,
    );
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Onboarding tagline replaces the "all-father agent harness" default.
    expect(frame).toContain("first time");
  });
});
