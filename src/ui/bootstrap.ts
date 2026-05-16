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

// ── v3 TUI shell flag ──────────────────────────────────────────────────────
//
// The "capability-tier" redesign (v3 — see docs/audit-2026-05-15/
// tui-revamp-design.md) ships as a SECOND opt-in shell alongside v2.
// v3 is a superset of v2 (composer frame + tier-aware glyphs/borders)
// but the two shells coexist during the soak period so users can A/B
// without losing the v2 surface. Resolution is intentionally symmetric
// with `resolveTuiV2Variant` — same env + CLI shape, different name —
// so a future v4 flag follows the established pattern.
//
// Opt-in signals:
//   1. `WOTANN_TUI_V3=composer-frame` — env-var first so launch scripts
//      can pin the shell for a whole shell session.
//   2. `--tui-v3` — CLI flag fallback so users can A/B from the prompt
//      without exporting an env var.
//
// Anything else (unset, "0", "off") returns `null`. When BOTH v2 and
// v3 are opted in simultaneously, v3 wins at the call site in
// `src/index.ts` — v3 is the newer surface and the user explicitly
// opted into it.

/** Resolution kind for the v3 opt-in flag — `composer-frame` is the only v3 shell today. */
export type TuiV3Variant = "composer-frame";

/**
 * Decide whether the v3 ("capability-tier") shell should mount. Returns
 * `"composer-frame"` when opted in, otherwise `null`. The caller (CLI
 * entry point in `src/index.ts`) chooses `AppV3` when this is non-null;
 * if `null`, control falls through to `resolveTuiV2Variant` and then
 * the legacy `<WotannApp />`.
 *
 * @param argv      — optional argv override (defaults to `process.argv`)
 * @param envValue  — optional env override (defaults to `process.env.WOTANN_TUI_V3`)
 */
export function resolveTuiV3Variant(
  argv: readonly string[] = process.argv,
  envValue: string | undefined = process.env["WOTANN_TUI_V3"],
): TuiV3Variant | null {
  // Env-var first — `WOTANN_TUI_V3=composer-frame` (case-insensitive).
  // Match the v2 shape so the same value-space conventions apply.
  const env = envValue?.trim().toLowerCase();
  if (env === "composer-frame") return "composer-frame";

  // CLI fallback — `--tui-v3` (bare) or `--tui-v3=composer-frame`.
  // Both forms accepted so users typing the flag without the variant
  // name still opt into the default v3 shell.
  for (const arg of argv) {
    if (arg === "--tui-v3" || arg === "--tui-v3=composer-frame") return "composer-frame";
  }
  return null;
}
