/**
 * Explicit Claude-subscription login enables the sanctioned Agent SDK
 * bridge — symmetric with the Codex opt-in marker.
 *
 * Research (2026-05): Anthropic re-allows third-party harnesses on
 * Claude subscriptions via the official Claude Agent SDK (effective
 * 2026-06-15 the usage draws a separate Agent SDK credit; before then
 * it still works on the regular subscription pool). The sanctioned
 * path is the in-process Agent SDK bridge, which is OFF by default
 * (honest default — no silent sub-process activation). An EXPLICIT
 * `wotann login anthropic` → `claude login` is explicit user consent,
 * so it must persist the bridge opt-in (the anthropic analog of
 * ~/.wotann/codex.optin.json). Without that wire the user logs into
 * Claude Code but WOTANN never actually uses the subscription.
 *
 * Two guards:
 *  1. The load-bearing contract: persisting the opt-in flips
 *     decideSubscriptionFlag to enabled (persist-opt-in).
 *  2. The wire itself: loginAnthropic's subscription-success path
 *     calls persistSubscriptionOptIn(true) (source-inspection — the
 *     function shells out to the `claude` binary so it is not unit-
 *     injectable; this matches the npx-wotann-tty-guard precedent).
 */

import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  persistSubscriptionOptIn,
  decideSubscriptionFlag,
} from "../../src/claude/hardening/feature-flag.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOGIN_SRC = readFileSync(
  join(__dirname, "..", "..", "src/auth/login.ts"),
  "utf-8",
);

describe("explicit Claude-subscription opt-in → Agent SDK bridge", () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it("persisting the opt-in flips decideSubscriptionFlag to enabled", () => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-anthropic-optin-"));
    const persistPath = join(tmp, "bridge-opt-in.json");

    // Default (no marker): bridge OFF — the honest default.
    expect(decideSubscriptionFlag({ env: {}, persistPath })).toEqual({
      enabled: false,
      reason: "default-off",
    });

    const res = persistSubscriptionOptIn(true, persistPath);
    expect(res.enabled).toBe(true);

    // After explicit opt-in: bridge ON (sanctioned subscription path).
    expect(decideSubscriptionFlag({ env: {}, persistPath })).toEqual({
      enabled: true,
      reason: "persist-opt-in",
    });
  });

  it("an explicit WOTANN_SUBSCRIPTION_SDK_ENABLED=0 still wins over the opt-in (no forced-on)", () => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-anthropic-optin-"));
    const persistPath = join(tmp, "bridge-opt-in.json");
    persistSubscriptionOptIn(true, persistPath);
    // User can still hard-disable via env even after opting in.
    expect(
      decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "0" }, persistPath }),
    ).toEqual({ enabled: false, reason: "env-falsy" });
  });

  it("loginAnthropic's subscription-success path persists the bridge opt-in", () => {
    // The success branch (after `claude login` returns) must enable the
    // sanctioned bridge, else the subscription is never actually used.
    expect(LOGIN_SRC).toMatch(/persistSubscriptionOptIn\s*\(\s*true/);
    // And it must be imported from the feature-flag module.
    expect(LOGIN_SRC).toMatch(
      /import\s*\{[^}]*persistSubscriptionOptIn[^}]*\}\s*from\s*["'][^"']*claude\/hardening\/feature-flag\.js["']/,
    );
  });

  it("the bridge default stays OFF — opt-in is EXPLICIT only (no silent activation)", () => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-anthropic-optin-"));
    const persistPath = join(tmp, "bridge-opt-in.json");
    // No env, no marker → OFF. This is the anti-silent-activation
    // invariant; explicit `wotann login anthropic` is what flips it.
    expect(decideSubscriptionFlag({ env: {}, persistPath }).enabled).toBe(false);
  });
});
