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
import { render } from "ink";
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
 * Default first-run runner — Round 9 wire.
 *
 * Previously: short-circuited with a stub message that lied to the
 * user ("Wizard runner not yet wired to live provider"). The wizard's
 * whole point is to confirm the user's first message works end-to-end;
 * a stub runner makes the success screen meaningless.
 *
 * Now: attempt a real WotannRuntime query against whichever provider
 * the wizard's discovery turned up. If discovery found nothing
 * (truly unconfigured environment), surface the underlying error
 * verbatim so the user knows what to fix.
 */
const defaultFirstRunRunner: FirstRunQueryRunner = async function* (
  prompt: string,
): AsyncGenerator<{ readonly text?: string; readonly tokensUsed?: number }, void, unknown> {
  let runtime: import("../core/runtime.js").WotannRuntime | null = null;
  try {
    const { WotannRuntime } = await import("../core/runtime.js");
    const { loadConfig } = await import("../core/config.js");
    const config = loadConfig(process.cwd());
    runtime = new WotannRuntime({ ...config, workingDir: process.cwd() });
    let totalTokens = 0;
    for await (const chunk of runtime.query({ prompt })) {
      if (chunk.type === "text" && chunk.content) {
        yield { text: chunk.content };
      }
      const tokensUsed =
        (chunk as { tokensUsed?: number }).tokensUsed ??
        (chunk as { usage?: { total?: number } }).usage?.total;
      if (typeof tokensUsed === "number") {
        totalTokens = tokensUsed;
      }
    }
    if (totalTokens > 0) {
      yield { text: "", tokensUsed: totalTokens };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    yield {
      text: `[wizard] First-run query failed: ${message}\nConfigure a provider (e.g. set ANTHROPIC_API_KEY) and retry.\n`,
      tokensUsed: 0,
    };
  } finally {
    runtime?.close();
  }
};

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
  const runner = opts.firstRunRunner ?? defaultFirstRunRunner;
  const modelLabel = opts.modelLabel ?? "(provider not yet selected)";

  await new Promise<void>((resolve) => {
    const instance = render(
      React.createElement(OnboardingApp, {
        hardware,
        availability,
        runner,
        modelLabel,
        migration,
        onComplete: () => {
          // Defer resolve until Ink finishes its exit cycle.
          setImmediate(() => {
            instance.unmount();
            resolve();
          });
        },
      }),
    );
    instance.waitUntilExit().then(() => resolve());
  });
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
