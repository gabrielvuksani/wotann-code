import type { ProviderAuth, ProviderName, ProviderStatus } from "../core/types.js";
import type { WotannRuntime } from "../core/runtime.js";
import type { WotannMode } from "../core/mode-cycling.js";
import { createRuntime } from "../core/runtime.js";
import { discoverProviders, formatFullStatus } from "../providers/discovery.js";

export interface InteractiveBootstrapOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly mode?: string;
}

export interface InteractiveBootstrapDependencies {
  readonly discoverProvidersFn?: () => Promise<readonly ProviderAuth[]>;
  readonly createRuntimeFn?: (
    workingDir: string,
    initialMode?: WotannMode,
  ) => Promise<WotannRuntime>;
}

export interface InteractiveBootstrapResult {
  readonly providers: readonly ProviderStatus[];
  readonly initialModel: string;
  readonly initialProvider: ProviderName;
  readonly runtime: WotannRuntime;
}

/**
 * Build the interactive TUI state around a fully initialized WotannRuntime.
 * If runtime initialization fails, callers must surface that failure instead
 * of silently degrading into a direct-provider or no-runtime code path.
 */
export async function bootstrapInteractiveSession(
  workingDir: string,
  options: InteractiveBootstrapOptions = {},
  dependencies: InteractiveBootstrapDependencies = {},
): Promise<InteractiveBootstrapResult> {
  const discover = dependencies.discoverProvidersFn ?? discoverProviders;
  const create = dependencies.createRuntimeFn ?? createRuntime;

  const detectedProviders = await discover();
  const providers = formatFullStatus(detectedProviders);
  const activeProvider = detectedProviders[0];
  const runtime = await create(workingDir, normalizeMode(options.mode));

  // Resolution order: explicit option → first detected provider's first
  // model → empty sentinel. The previous fallback ("gemma4:e4b" + "ollama")
  // hard-pinned every fresh launch with no env to a model the user might
  // not have pulled (Ollama silently 404s if the model isn't local) AND
  // pretended Ollama was the configured provider when it wasn't. The
  // empty sentinel surfaces the no-provider state to App.tsx so it can
  // route the user into the onboarding wizard rather than firing a
  // phantom request.
  const initialProvider = (options.provider ?? activeProvider?.provider ?? "") as ProviderName | "";
  const initialModel = options.model ?? activeProvider?.models[0] ?? "";

  return {
    providers,
    initialModel,
    initialProvider: initialProvider as ProviderName,
    runtime,
  };
}

function normalizeMode(mode?: string): WotannMode | undefined {
  if (!mode) return undefined;

  const supportedModes: readonly WotannMode[] = [
    "default",
    "plan",
    "acceptEdits",
    "auto",
    "bypass",
    "autonomous",
    "guardrails-off",
    "focus",
    "interview",
    "teach",
    "review",
    "exploit",
  ];

  return supportedModes.includes(mode as WotannMode) ? (mode as WotannMode) : undefined;
}

// ── v2 TUI shell flag ──────────────────────────────────────────────────────
//
// The "composer-frame" redesign (see docs/audit-2026-05-15/tui-revamp-design.md
// §3 Proposal C) ships as an opt-in shell — flipping the default is a
// separate roll-out step once `<AppV2 />` has lived alongside `<WotannApp />`
// for a release. Two opt-in signals are honoured:
//
//   1. `WOTANN_TUI_V2=composer` — env-var first so launch scripts can pin
//      the shell once for a whole shell session.
//   2. `--tui-v2` — CLI flag fallback so users can A/B from the prompt
//      without exporting an env var.
//
// Anything else (unset, "0", "off") returns false so the existing
// `<WotannApp />` continues mounting unchanged. Mirrors the
// `NO_FLICKER_MODE` pattern at App.tsx:242.

/** Resolution kind for the v2 opt-in flag — `composer` is the only v2 shell today. */
export type TuiV2Variant = "composer";

/**
 * Decide whether the v2 ("composer-frame") shell should mount. Returns
 * `"composer"` when opted in, otherwise `null`. The caller (CLI entry
 * point in `src/index.ts`) chooses `AppV2` when this is non-null.
 *
 * @param argv      — optional argv override (defaults to `process.argv`)
 * @param envValue  — optional env override (defaults to `process.env.WOTANN_TUI_V2`)
 */
export function resolveTuiV2Variant(
  argv: readonly string[] = process.argv,
  envValue: string | undefined = process.env["WOTANN_TUI_V2"],
): TuiV2Variant | null {
  // Env-var first — `WOTANN_TUI_V2=composer` (case-insensitive) opts in,
  // any other value or absence does not. Keeping the value space tight
  // means a future "sidebar" or "split" shell variant just adds another
  // literal to the union without needing the parser to grow.
  const env = envValue?.trim().toLowerCase();
  if (env === "composer") return "composer";

  // CLI fallback — accept both `--tui-v2` and `--tui-v2=composer` so
  // users typing the flag without knowing the variant name still opt
  // into the default v2 shell.
  for (const arg of argv) {
    if (arg === "--tui-v2" || arg === "--tui-v2=composer") return "composer";
  }
  return null;
}

// ── v3 TUI shell selection ─────────────────────────────────────────────────
//
// V3 ("capability-tier") is now the DEFAULT TUI surface. Two escape
// hatches keep the legacy <WotannApp /> reachable for users who hit a
// regression or just prefer the older shell:
//
//   • `WOTANN_TUI_LEGACY=1` env var — pins legacy for the whole shell
//     session. Useful in launch scripts on machines where v3 misbehaves.
//   • `--tui-legacy` CLI flag — one-shot legacy mount from the prompt.
//
// Both opt-OUT signals win over the opt-in signals — if the user
// explicitly asks for legacy, we honour that even when they (or a stale
// launch script) also set `WOTANN_TUI_V3=composer-frame`.
//
// The original opt-in signals (`WOTANN_TUI_V3=composer-frame` / `--tui-v3`)
// still parse so launch scripts that pinned v3 during the soak period
// keep working unchanged — they now just match the default.
//
// V2 (`resolveTuiV2Variant`) remains opt-in only — it's strictly inferior
// to v3 today (no capability-tier awareness) and is preserved purely so
// the audit log and migration tests keep working.

/** Resolution kind for the v3 opt-in flag — `composer-frame` is the only v3 shell today. */
export type TuiV3Variant = "composer-frame";

/** Resolution kind for the explicit legacy opt-out. */
export type TuiLegacyOptOut = "legacy";

/**
 * Detect the explicit legacy opt-out. Returns "legacy" when the user
 * has asked for the pre-v3 shell, otherwise null. Decoupled from the
 * v3 resolver so tests can lock the two contracts independently.
 *
 * @param argv      — optional argv override (defaults to `process.argv`)
 * @param envValue  — optional env override (defaults to `process.env.WOTANN_TUI_LEGACY`)
 */
export function resolveTuiLegacyOptOut(
  argv: readonly string[] = process.argv,
  envValue: string | undefined = process.env["WOTANN_TUI_LEGACY"],
): TuiLegacyOptOut | null {
  const env = envValue?.trim().toLowerCase();
  // Honour any truthy value users intuitively type: "1", "true", "on",
  // "yes". An empty string or unset = no opt-out.
  if (
    env !== undefined &&
    env.length > 0 &&
    env !== "0" &&
    env !== "false" &&
    env !== "off" &&
    env !== "no"
  ) {
    return "legacy";
  }
  for (const arg of argv) {
    if (arg === "--tui-legacy" || arg === "--legacy-tui") return "legacy";
  }
  return null;
}

/**
 * Decide whether the v3 ("capability-tier") shell should mount. V3 is
 * the default now, so this resolver returns `"composer-frame"` UNLESS:
 *   1. The user explicitly opted out via `resolveTuiLegacyOptOut`, OR
 *   2. The caller passed an explicit opt-in value matching the prior
 *      contract (kept for launch-script back-compat — null otherwise
 *      would force the default branch).
 *
 * Callers in `src/index.ts` call `resolveTuiLegacyOptOut()` first; only
 * mount AppV3 when this resolver returns non-null AND the legacy opt-out
 * is null.
 *
 * @param argv      — optional argv override (defaults to `process.argv`)
 * @param envValue  — optional env override (defaults to `process.env.WOTANN_TUI_V3`)
 */
export function resolveTuiV3Variant(
  argv: readonly string[] = process.argv,
  envValue: string | undefined = process.env["WOTANN_TUI_V3"],
): TuiV3Variant | null {
  // Env-var explicit-disable: WOTANN_TUI_V3=0 / "off" / "false" pins
  // the resolver to null even when the legacy opt-out hasn't been set.
  // Lets launch scripts pin v2 or the legacy shell without also setting
  // WOTANN_TUI_LEGACY.
  const env = envValue?.trim().toLowerCase();
  if (env === "0" || env === "off" || env === "false" || env === "no") {
    return null;
  }

  // Explicit CLI opt-out for v3 specifically (different from --tui-legacy
  // which opts out of v3 AND v2). Lets users say "no v3, but yes v2".
  for (const arg of argv) {
    if (arg === "--no-tui-v3") return null;
  }

  // Default-on path. Any other state (unset, explicit "composer-frame",
  // legacy-style opt-in flags) all resolve to mounting v3.
  return "composer-frame";
}
