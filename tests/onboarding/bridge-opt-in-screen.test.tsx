/**
 * Tests for the bridge opt-in onboarding screen (2026-05-15 addition).
 *
 * Covers:
 *   1. `shouldShowBridgeOptIn` pure helper — only fires for app +
 *      anthropic-claude-cli rung; never for other rungs or strategies.
 *   2. `reduceWizard` — routes through `bridgeOptIn` for the gated path,
 *      skips straight to `firstRun` for every other rung. Bridge action
 *      transitions to firstRun. `back` from bridgeOptIn returns to
 *      confirm with the rung preserved.
 *   3. `BridgeOptInScreen` Ink component — renders the prompt, the two
 *      buttons, persists the user's choice to a tmp file via the
 *      injected path override, and fires the appropriate callbacks.
 *
 * Persistence is verified by reading the JSON the screen writes to the
 * tmp override path — never the real ~/.wotann. QB #13 env-guard.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  reduceWizard,
  shouldShowBridgeOptIn,
  type WizardStep,
} from "../../src/cli/onboarding-screens.js";
import { PROVIDER_LADDER } from "../../src/providers/provider-ladder.js";
import { BridgeOptInScreen } from "../../src/cli/onboarding-screens/bridge-opt-in-screen.js";

// ── Fixtures ──────────────────────────────────────────────────────────────

/** Find the anthropic-via-claude-cli subscription rung in the ladder. */
function anthropicOauthRung() {
  const rung = PROVIDER_LADDER.find(
    (r) => r.id === "anthropic" && r.probe === "claude-cli",
  );
  if (!rung) {
    throw new Error(
      "Expected provider-ladder to contain id=anthropic + probe=claude-cli",
    );
  }
  return rung;
}

/** Find a non-Anthropic subscription rung (Codex CLI). */
function codexSubscriptionRung() {
  const rung = PROVIDER_LADDER.find(
    (r) => r.id === "codex" && r.probe === "codex-cli",
  );
  if (!rung) {
    throw new Error("Expected provider-ladder to contain id=codex + probe=codex-cli");
  }
  return rung;
}

/** Find the Anthropic BYOK rung — same provider id, different probe. */
function anthropicByokRung() {
  const rung = PROVIDER_LADDER.find(
    (r) => r.id === "anthropic" && r.probe === "anthropic-byok",
  );
  if (!rung) {
    throw new Error(
      "Expected provider-ladder to contain id=anthropic + probe=anthropic-byok",
    );
  }
  return rung;
}

// Small async waiter so React state updates from stdin.write land.
const tick = (ms = 20): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Pre-warm: Ink mount + stdin handler. Mirrors the pattern in
// tests/ui/provider-setup-overlay.test.tsx — without this the first
// keypress sometimes lands before useInput attaches under heavy CI load.
async function prewarm(): Promise<void> {
  await tick(40);
}

// ══ shouldShowBridgeOptIn ═════════════════════════════════════════════════

describe("shouldShowBridgeOptIn", () => {
  it("returns true only for app strategy + anthropic-claude-cli rung", () => {
    expect(shouldShowBridgeOptIn("app", anthropicOauthRung())).toBe(true);
  });

  it("returns false for app strategy + codex-cli rung (different provider)", () => {
    expect(shouldShowBridgeOptIn("app", codexSubscriptionRung())).toBe(false);
  });

  it("returns false for app strategy + anthropic-byok rung (same provider, different probe)", () => {
    expect(shouldShowBridgeOptIn("app", anthropicByokRung())).toBe(false);
  });

  it("returns false for null rung even when strategy is app", () => {
    expect(shouldShowBridgeOptIn("app", null)).toBe(false);
  });

  it("returns false for every non-app strategy with the anthropic-cli rung", () => {
    const rung = anthropicOauthRung();
    expect(shouldShowBridgeOptIn("auto", rung)).toBe(false);
    expect(shouldShowBridgeOptIn("byok", rung)).toBe(false);
    expect(shouldShowBridgeOptIn("free", rung)).toBe(false);
    expect(shouldShowBridgeOptIn("local", rung)).toBe(false);
    expect(shouldShowBridgeOptIn("later", rung)).toBe(false);
  });
});

// ══ reduceWizard — bridge routing ═════════════════════════════════════════

describe("reduceWizard — bridge opt-in routing", () => {
  it("confirm + (app, anthropic-cli) routes to bridgeOptIn (not firstRun)", () => {
    const rung = anthropicOauthRung();
    const next = reduceWizard(
      { kind: "confirm", strategy: "app", rung },
      { type: "confirm" },
    );
    expect(next.kind).toBe("bridgeOptIn");
    if (next.kind === "bridgeOptIn") {
      expect(next.strategy).toBe("app");
      expect(next.rung).toEqual(rung);
    }
  });

  it("confirm + (app, codex-cli) skips bridgeOptIn and goes straight to firstRun", () => {
    const rung = codexSubscriptionRung();
    const next = reduceWizard(
      { kind: "confirm", strategy: "app", rung },
      { type: "confirm" },
    );
    expect(next.kind).toBe("firstRun");
  });

  it("confirm + (byok, anthropic-byok) skips bridgeOptIn even with anthropic provider", () => {
    const rung = anthropicByokRung();
    const next = reduceWizard(
      { kind: "confirm", strategy: "byok", rung },
      { type: "confirm" },
    );
    expect(next.kind).toBe("firstRun");
  });

  it("pick-bridge from bridgeOptIn transitions to firstRun with same rung", () => {
    const rung = anthropicOauthRung();
    const state: WizardStep = { kind: "bridgeOptIn", strategy: "app", rung };
    const next = reduceWizard(state, { type: "pick-bridge", choice: "enable" });
    expect(next.kind).toBe("firstRun");
    if (next.kind === "firstRun") {
      expect(next.rung).toEqual(rung);
      expect(next.strategy).toBe("app");
    }
  });

  it("pick-bridge from bridgeOptIn transitions to firstRun for skip choice too", () => {
    const rung = anthropicOauthRung();
    const state: WizardStep = { kind: "bridgeOptIn", strategy: "app", rung };
    const next = reduceWizard(state, { type: "pick-bridge", choice: "skip" });
    expect(next.kind).toBe("firstRun");
  });

  it("back from bridgeOptIn returns to confirm with the same rung", () => {
    const rung = anthropicOauthRung();
    const next = reduceWizard(
      { kind: "bridgeOptIn", strategy: "app", rung },
      { type: "back" },
    );
    expect(next).toEqual({ kind: "confirm", strategy: "app", rung });
  });

  it("pick-bridge is a no-op when not currently on bridgeOptIn", () => {
    const rung = anthropicOauthRung();
    const state: WizardStep = { kind: "confirm", strategy: "app", rung };
    const next = reduceWizard(state, { type: "pick-bridge", choice: "enable" });
    expect(next).toEqual(state);
  });
});

// ══ BridgeOptInScreen — rendering + interaction ═══════════════════════════

describe("BridgeOptInScreen", () => {
  let tmpDir = "";
  let persistPath = "";

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "wotann-bridge-optin-"));
    persistPath = join(tmpDir, "bridge-opt-in.json");
  });

  afterEach(() => {
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders the prompt copy + Enable / Skip buttons", () => {
    const { lastFrame } = render(
      <BridgeOptInScreen
        onPick={() => {}}
        onBack={() => {}}
        persistPathOverride={persistPath}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Enable Claude SDK bridge?");
    expect(frame).toContain("in-process Claude binary integration");
    expect(frame).toContain("Enable");
    expect(frame).toContain("Skip");
  });

  it("Enter on default selection persists `enabled: false` and fires onPick('skip')", async () => {
    const onPick = vi.fn();
    const { stdin } = render(
      <BridgeOptInScreen
        onPick={onPick}
        onBack={() => {}}
        persistPathOverride={persistPath}
      />,
    );
    await prewarm();
    stdin.write("\r");
    for (let i = 0; i < 10; i++) {
      if (onPick.mock.calls.length > 0) break;
      await tick(40);
    }
    expect(onPick).toHaveBeenCalledWith("skip");
    expect(existsSync(persistPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(persistPath, "utf-8")) as {
      enabled: boolean;
    };
    expect(parsed.enabled).toBe(false);
  });

  it("left-arrow then Enter persists `enabled: true` and fires onPick('enable')", async () => {
    const onPick = vi.fn();
    const { stdin } = render(
      <BridgeOptInScreen
        onPick={onPick}
        onBack={() => {}}
        persistPathOverride={persistPath}
      />,
    );
    await prewarm();
    // Move selection from index 1 (Skip default) to index 0 (Enable).
    stdin.write("\u001b[D"); // left-arrow
    await tick(40);
    stdin.write("\r");
    for (let i = 0; i < 10; i++) {
      if (onPick.mock.calls.length > 0) break;
      await tick(40);
    }
    expect(onPick).toHaveBeenCalledWith("enable");
    const parsed = JSON.parse(readFileSync(persistPath, "utf-8")) as {
      enabled: boolean;
    };
    expect(parsed.enabled).toBe(true);
  });

  it("pressing 'E' jumps directly to Enable + persists true", async () => {
    const onPick = vi.fn();
    const { stdin } = render(
      <BridgeOptInScreen
        onPick={onPick}
        onBack={() => {}}
        persistPathOverride={persistPath}
      />,
    );
    await prewarm();
    stdin.write("e");
    for (let i = 0; i < 10; i++) {
      if (onPick.mock.calls.length > 0) break;
      await tick(40);
    }
    expect(onPick).toHaveBeenCalledWith("enable");
    const parsed = JSON.parse(readFileSync(persistPath, "utf-8")) as {
      enabled: boolean;
    };
    expect(parsed.enabled).toBe(true);
  });

  it("pressing 'S' jumps directly to Skip + persists false", async () => {
    const onPick = vi.fn();
    const { stdin } = render(
      <BridgeOptInScreen
        onPick={onPick}
        onBack={() => {}}
        persistPathOverride={persistPath}
      />,
    );
    await prewarm();
    stdin.write("s");
    for (let i = 0; i < 10; i++) {
      if (onPick.mock.calls.length > 0) break;
      await tick(40);
    }
    expect(onPick).toHaveBeenCalledWith("skip");
    const parsed = JSON.parse(readFileSync(persistPath, "utf-8")) as {
      enabled: boolean;
    };
    expect(parsed.enabled).toBe(false);
  });

  it("Esc fires onBack and does NOT write the persist file", async () => {
    const onBack = vi.fn();
    const onPick = vi.fn();
    const { stdin } = render(
      <BridgeOptInScreen
        onPick={onPick}
        onBack={onBack}
        persistPathOverride={persistPath}
      />,
    );
    await prewarm();
    stdin.write("\u001b"); // Esc
    for (let i = 0; i < 10; i++) {
      if (onBack.mock.calls.length > 0) break;
      await tick(40);
    }
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
    expect(existsSync(persistPath)).toBe(false);
  });
});
