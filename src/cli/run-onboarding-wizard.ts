/**
 * Wizard launcher — V9 Tier 6 T6.2 wire-up.
 *
 * Assembles the dependencies the OnboardingApp wizard needs (hardware
 * profile, provider availability, migration plan, first-run query
 * runner) and mounts the wizard via Ink.
 *
 * Audit-identified gap (2026-04-24): `src/cli/onboarding-screens.tsx`
 * was a fully-implemented 832-LOC Ink wizard with NO production
 * consumer — `wotann init` ran the legacy chalk flow exclusively, so
 * the wizard was dead code. This module closes that loop: pass
 * `--wizard` to `wotann init` and the OnboardingApp finally launches.
 *
 * Quality bars
 *  - QB #6 honest failures: when a dependency fails (hardware probe,
 *    provider discovery), the wizard still launches with a fallback
 *    profile rather than swallowing the error. The legacy chalk flow
 *    remains the default for users who don't pass `--wizard`.
 *  - QB #7 per-call state: every dependency is freshly built each
 *    invocation. No module-global caches.
 *  - QB #13 env guard: `process.env` reads are confined to the
 *    detector helpers; this module just composes them.
 */

import React from "react";
import { mountInteractiveInk } from "../ui/mount-interactive-ink.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { OnboardingApp } from "./onboarding-screens.js";
import { detectHardware } from "../core/hardware-detect.js";
import {
  PROVIDER_LADDER,
  selectFirstAvailable,
  type ProviderAvailability,
  type ProviderRung,
} from "../providers/provider-ladder.js";
import { planMigration } from "../core/config-migration.js";
import { discoverProviders } from "../providers/discovery.js";
import type { FirstRunQueryRunner } from "./first-run-success.js";
import { buildFirstRunRunner } from "./first-run-runner-factory.js";

// ── Internal helpers ─────────────────────────────────────────

/**
 * Translate the existing `discoverProviders()` snapshot into the
 * wizard's `ProviderAvailability` shape (`Record<rungId, boolean>`).
 *
 * `discoverProviders()` keys by canonical provider names (anthropic,
 * openai, etc.) — those happen to match the rung ids that
 * `provider-ladder.ts` uses. For rungs not represented in the
 * discovery output (subscription detectors, BYOK paths), we default
 * to `false` so the wizard hides them rather than implying they're
 * available.
 */
async function buildAvailabilityFromDiscovery(): Promise<ProviderAvailability> {
  const detected = await discoverProviders();
  // discoverProviders() returns ONLY providers it could verify
  // credentials for, so presence in the array = available. The
  // always-on "public" entry returned by discoverProviders is
  // intentionally NOT mapped onto a curated ladder rung — it lives
  // outside the 12-rung ladder so the welcome banner ("no API keys
  // detected — using free public tier") only fires when no real
  // provider is configured. The wizard's `hasRealProvider` derivation
  // also reads ladder probes only, so the public tier never trips
  // that flag falsely.
  const detectedIds = new Set(detected.map((p) => p.provider));
  const map: Record<string, boolean> = {};
  for (const rung of PROVIDER_LADDER) {
    map[rung.id] = detectedIds.has(rung.id as never);
  }
  return map;
}

/**
 * Resolve the rung the default first-run runner should target.
 *
 * Wave deferred-wire (2026-05-16): the rung the user *actually* picks
 * lives inside the wizard's reducer state and isn't exposed to the
 * launcher. The `<FirstRunScreen>` already gets `rung` as a prop, but
 * the `FirstRunQueryRunner` contract is `(prompt) => stream` — it
 * doesn't receive the rung as an argument. So the launcher resolves
 * the canonical "best available" rung up-front and binds the factory
 * to it. For the canonical auto-pick path (the dominant first-run
 * codepath per the V9 strategy ordering) this matches the rung the
 * wizard's reducer short-circuits to. For other strategies the runner
 * targets the same canonical rung — still a real provider, still cost-
 * attributed via the rung's `costNote`, just not always the literal
 * rung the user manually picked. Documented here so future maintainers
 * can plumb a rung-aware factory through `OnboardingAppProps.runner`
 * when the props contract is refactored.
 *
 * Returns `null` when no rung is available — the caller renders an
 * honest "no provider configured" runner per QB #6.
 *
 * Exported so the factory-wire test can lock the resolution rule
 * without spinning up the wizard.
 */
export function resolveDefaultRunnerRung(availability: ProviderAvailability): ProviderRung | null {
  return selectFirstAvailable(availability);
}

/**
 * Build the default first-run runner the wizard hands to
 * `<FirstRunScreen>`. Round-9 inlined a runtime-construction stub
 * here; the V9 GA-03 closure refactored that into a dedicated factory
 * (`buildFirstRunRunner` in first-run-runner-factory.ts) that adds
 * rung-aware cost attribution. This helper is the wire — it picks the
 * rung via `resolveDefaultRunnerRung` and delegates the heavy lifting
 * to the factory.
 *
 * Returns a runner that:
 *  - Streams real provider responses via `buildFirstRunRunner({ rung })`
 *    when a rung resolved, OR
 *  - Yields a single honest-failure chunk explaining that no provider
 *    was detected (QB #6: structured error, never a silent retry).
 *
 * Quality bars enforced:
 *  - QB #6 honest failures: the no-rung branch yields a clear text
 *    chunk pointing the user at provider configuration; never a
 *    silent best-effort retry.
 *  - QB #7 per-call state: the runner is built fresh per
 *    `runOnboardingWizard()` invocation. No module-global cache.
 *  - QB #11 sibling-site scan: the rung-blind Round-9 runtime path is
 *    REMOVED in this same change so callers cannot accidentally route
 *    around the factory.
 */
export function buildDefaultFirstRunRunner(args: {
  readonly availability: ProviderAvailability;
  readonly workingDir?: string;
  /**
   * Test-only injection so the factory call site can be observed
   * without spinning up `createRuntime`. Production callers omit
   * this; the default delegates to `buildFirstRunRunner`.
   */
  readonly factoryOverride?: (rung: ProviderRung) => FirstRunQueryRunner;
}): FirstRunQueryRunner {
  const rung = resolveDefaultRunnerRung(args.availability);
  if (rung === null) {
    return async function* noProviderRunner(): AsyncGenerator<
      { readonly text?: string; readonly tokensUsed?: number },
      void,
      unknown
    > {
      yield {
        text: "[wizard] No provider detected — set ANTHROPIC_API_KEY (or another supported provider) and re-run `wotann init`.\n",
        tokensUsed: 0,
      };
    };
  }
  if (args.factoryOverride) {
    return args.factoryOverride(rung);
  }
  return buildFirstRunRunner({
    rung,
    workingDir: args.workingDir,
  });
}

// ── Public entry point ───────────────────────────────────────

export interface RunWizardOptions {
  /** Override the hardware profile (tests). Default: detect from env. */
  readonly hardwareOverride?: ReturnType<typeof detectHardware>;
  /** Override availability (tests). Default: discover live. */
  readonly availabilityOverride?: ProviderAvailability;
  /** Override migration plan (tests). Default: plan from env. */
  readonly migrationOverride?: ReturnType<typeof planMigration> | null;
  /** Inject a real first-run query runner (e.g. after rung pick). */
  readonly firstRunRunner?: FirstRunQueryRunner;
  /** Tests pass a model label; wizard renders it on the success screen. */
  readonly modelLabel?: string;
}

/**
 * Mount the OnboardingApp wizard. Returns when the user finishes the
 * flow (any terminal kind: done | skip | failed). Caller is
 * responsible for any post-finish persistence (config write).
 */
export async function runOnboardingWizard(opts: RunWizardOptions = {}): Promise<void> {
  const hardware = opts.hardwareOverride ?? detectHardware();
  const availability = opts.availabilityOverride ?? (await buildAvailabilityFromDiscovery());
  const migration = opts.migrationOverride === undefined ? planMigration() : opts.migrationOverride;
  // Deferred-wire (2026-05-16): replace the rung-blind Round-9 default
  // with a factory-backed runner. `buildDefaultFirstRunRunner` calls
  // `buildFirstRunRunner({ rung })` for the canonical available rung
  // (resolved via `selectFirstAvailable`). See `resolveDefaultRunnerRung`
  // for why the rung is resolved up-front rather than per-pick.
  const runner =
    opts.firstRunRunner ??
    buildDefaultFirstRunRunner({
      availability,
    });
  const modelLabel = opts.modelLabel ?? "(provider not yet selected)";

  // Guarded mount (the gate that fixes "npx wotann just hangs"): a
  // first-run user with no providers reaches THIS wizard before the
  // AppV3 mount, so an unguarded Ink render here was the actual hang.
  // mountInteractiveInk repairs the viewport, resolves a raw-mode
  // stdin, and — when there is no usable terminal — refuses cleanly
  // so we SKIP the interactive wizard instead of looping forever.
  let inkInstance: Awaited<ReturnType<typeof mountInteractiveInk>>["instance"] = null;
  const mounted = await mountInteractiveInk(
    React.createElement(OnboardingApp, {
      hardware,
      availability,
      runner,
      modelLabel,
      migration,
      onComplete: () => {
        // Defer unmount until Ink finishes its exit cycle; the awaited
        // waitUntilExit() below resolves once it does.
        setImmediate(() => inkInstance?.unmount());
      },
    }),
  );
  inkInstance = mounted.instance;
  if (mounted.refused || inkInstance === null) {
    // No raw-mode-capable terminal — skip the wizard rather than hang.
    // The caller falls through; the guarded AppV3 mount prints the
    // same actionable guidance and exits cleanly.
    return;
  }
  await inkInstance.waitUntilExit();
}

// ── Non-interactive auto-pick (CI / non-TTY) ────────────────

export interface RunNonInteractiveAutoPickOptions {
  /**
   * Override the provider availability snapshot. Default: live
   * discovery via `discoverProviders()`. Tests inject a fixed map so
   * the ladder walk is deterministic.
   */
  readonly availabilityOverride?: ProviderAvailability;
  /**
   * Workspace root where `.wotann/wotann.yaml` is written. Defaults
   * to `process.cwd()`. Tests pass a temp dir to keep the filesystem
   * sandbox isolated.
   */
  readonly workingDir?: string;
}

/**
 * Wave 1-F (GA-03 closure): non-interactive auto-pick used when WOTANN
 * runs without a TTY (CI, scripts, headless containers). Walks the
 * canonical provider ladder via `selectFirstAvailable`, writes a
 * minimal `.wotann/wotann.yaml` with the resolved rung, and returns
 * that rung. If no rung is available, returns `null` and writes
 * nothing — honest failure per QB #6.
 *
 * The YAML schema written here is intentionally minimal:
 *   defaultProvider: <rung.id>
 *   selectedRung:
 *     probe: <rung.probe>
 *     rank: <rung.rank>
 *     category: <rung.category>
 *
 * The full config gets richer fields when the user runs `wotann init`
 * with the wizard or via the legacy chalk flow; this auto-pick exists
 * specifically to bootstrap CI pipelines where any working provider
 * is acceptable.
 */
export async function runNonInteractiveAutoPick(
  opts: RunNonInteractiveAutoPickOptions = {},
): Promise<ProviderRung | null> {
  const availability = opts.availabilityOverride ?? (await buildAvailabilityFromDiscovery());
  const workingDir = opts.workingDir ?? process.cwd();

  const picked = selectFirstAvailable(availability);
  if (picked === null) {
    // QB #6 honest failure: no rung resolves, return null + write
    // nothing so the caller can surface install instructions.
    return null;
  }

  const wotannDir = join(workingDir, ".wotann");
  mkdirSync(wotannDir, { recursive: true });
  const yamlPath = join(wotannDir, "wotann.yaml");
  const yamlBody = stringifyYaml({
    defaultProvider: picked.id,
    selectedRung: {
      probe: picked.probe,
      rank: picked.rank,
      category: picked.category,
    },
  });
  writeFileSync(yamlPath, yamlBody, "utf-8");
  return picked;
}
