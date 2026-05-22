/**
 * AppV3 ↔ OnboardingTour wiring (user chose "wire the real in-TUI
 * tour", 2026-05-18). The 551-LOC OnboardingTour was a zombie; the
 * GradientBanner promised "first time? let's get you set up / ESC
 * skip" but no tour ever mounted. This proves the promise is now real:
 *   - first run (no providers) → the REAL tour mounts (step 1 "Trust
 *     this directory?", "step 1/4").
 *   - ESC → tour dismissed, falls back to the prompt + a standardized
 *     auth hint (NOT the old orphaned empty "providers" label).
 *   - providers configured → no tour (first-run only).
 */

import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderName, ProviderStatus } from "../../../../src/core/types.js";
import { AppV3 } from "../../../../src/ui/components/v3/index.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";

const TIER_A = detectCapabilityProfile({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" });
const tick = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tempUiStatePath = (): { root: string; path: string } => {
  const root = mkdtempSync(join(tmpdir(), "wotann-appv3-onboarding-"));
  return { root, path: join(root, "ui-state.json") };
};

const withProvider: readonly ProviderStatus[] = [
  {
    provider: "anthropic" as ProviderName,
    available: true,
    authMethod: "api-key",
    billing: "api-key",
    models: ["claude"],
    label: "Anthropic",
  },
];

describe("AppV3 first-run → real OnboardingTour", () => {
  it("mounts the REAL tour on first run (no providers): step 1 trust + step counter", async () => {
    const state = tempUiStatePath();
    const { lastFrame } = render(
      <AppV3
        version="0.5.67"
        providers={[]}
        profileOverride={TIER_A}
        columnsOverride={120}
        uiStatePathOverride={state.path}
      />,
    );
    try {
      await tick();
      const frame = lastFrame() ?? "";
      expect(frame).toContain("Trust this directory?");
      expect(frame).toContain("step 1/4");
      // The auth step's choices are provider-agnostic; the tour itself
      // is the affordance, not the old empty ProviderStrip stub.
    } finally {
      rmSync(state.root, { recursive: true, force: true });
    }
  });

  it("ESC dismisses the tour and falls back to the prompt + standardized auth hint", async () => {
    const state = tempUiStatePath();
    const { lastFrame, stdin } = render(
      <AppV3
        version="0.5.67"
        providers={[]}
        profileOverride={TIER_A}
        columnsOverride={120}
        uiStatePathOverride={state.path}
      />,
    );
    try {
      await tick();
      expect(lastFrame() ?? "").toContain("Trust this directory?");
      stdin.write(""); // ESC
      await tick();
      const frame = lastFrame() ?? "";
      expect(frame).not.toContain("Trust this directory?");
      // Honest competitor-standard handoff replaces the orphaned label.
      expect(frame).toMatch(/wotann login|API_KEY|No provider/i);
    } finally {
      rmSync(state.root, { recursive: true, force: true });
    }
  });

  it("does NOT show the tour once a provider is configured (first-run only)", async () => {
    const state = tempUiStatePath();
    const { lastFrame } = render(
      <AppV3
        version="0.5.67"
        providers={withProvider}
        profileOverride={TIER_A}
        columnsOverride={120}
        uiStatePathOverride={state.path}
      />,
    );
    try {
      await tick();
      const frame = lastFrame() ?? "";
      expect(frame).not.toContain("Trust this directory?");
      expect(frame).not.toContain("step 1/4");
    } finally {
      rmSync(state.root, { recursive: true, force: true });
    }
  });

  it("persists ESC skip so the tour does not nag on the next launch", async () => {
    const state = tempUiStatePath();
    const first = render(
      <AppV3
        version="0.5.67"
        providers={[]}
        profileOverride={TIER_A}
        columnsOverride={120}
        uiStatePathOverride={state.path}
      />,
    );
    try {
      await tick();
      expect(first.lastFrame() ?? "").toContain("Trust this directory?");
      first.stdin.write("");
      await tick();
      first.unmount();

      const persisted = JSON.parse(readFileSync(state.path, "utf8")) as { onboarded?: boolean };
      expect(persisted.onboarded).toBe(true);

      const second = render(
        <AppV3
          version="0.5.67"
          providers={[]}
          profileOverride={TIER_A}
          columnsOverride={120}
          uiStatePathOverride={state.path}
        />,
      );
      await tick();
      expect(second.lastFrame() ?? "").not.toContain("Trust this directory?");
      second.unmount();
    } finally {
      first.unmount();
      rmSync(state.root, { recursive: true, force: true });
    }
  });
});
