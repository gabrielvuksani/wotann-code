/**
 * AppV3 — slim shell integration tests.
 *
 * These verify:
 *   1. With zero messages, the Splash is mounted and the composer
 *      border surrounds the prompt (one bordered surface rule).
 *   2. With a non-empty `initialMessages`, the Splash is dropped and
 *      the Transcript replaces it (the composer is still present).
 *   3. The CapabilityTierIndicator's verbose label appears below the
 *      composer so the user can identify the active tier.
 *   4. The no-providers banner appears when `providers` is empty.
 *
 * Profile is pinned via `profileOverride` so we don't depend on the
 * live host terminal. Columns are pinned via `columnsOverride` so the
 * width-aware layout snaps to a deterministic breakpoint.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../../src/core/types.js";
import { AppV3 } from "../../../../src/ui/components/v3/index.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";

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
  it("renders the Splash band when initialMessages is empty", async () => {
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
    // Ink renders async — give it a frame.
    await new Promise((r) => setTimeout(r, 50));
    const frame = lastFrame() ?? "";
    // Splash carries the version + provider-count line.
    expect(frame).toContain("v0.6.0");
    expect(frame).toContain("1/2 providers");
  });

  it("composer is mounted alongside the splash (one bordered surface)", async () => {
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
    // Tier A on a wide breakpoint paints the rounded-border corner
    // glyph for the composer frame. `╭` is its top-left corner.
    expect(frame).toContain("╭");
  });
});

describe("AppV3 — session with messages", () => {
  it("hides the splash and renders the transcript when initialMessages is non-empty", async () => {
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
    // Splash line is NOT rendered when messages exist.
    expect(frame).not.toContain("1/2 providers");
  });
});

describe("AppV3 — tier indicator", () => {
  it("shows the verbose tier label below the composer (Tier A)", async () => {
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
    expect(frame).toContain("Tier A");
  });

  it("shows the verbose tier label below the composer (Tier C)", async () => {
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
    expect(frame).toContain("Tier C");
  });
});

describe("AppV3 — no-providers banner", () => {
  it("renders the wotann-init banner when providers list is empty", async () => {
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
    expect(frame).toContain("No providers configured");
    expect(frame).toContain("wotann init");
  });
});
