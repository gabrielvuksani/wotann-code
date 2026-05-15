/**
 * Alt-screen mode auto-detection — codex-style resolver.
 *
 * Today {@link ./alt-buffer.ts} always enters the alternate screen buffer.
 * That's the right default in plain terminals (xterm, kitty, iTerm2), but
 * inside tmux / Zellij the alt-screen swap clobbers the multiplexer's
 * pane scrollback: the user loses their entire prior conversation history
 * the moment WOTANN starts.
 *
 * Codex (openai/codex, codex-rs/tui/src/lib.rs::determine_alt_screen_mode)
 * solved this with an "always | never | auto" tri-state where "auto"
 * detects the multiplexer and disables alt-screen inside Zellij. We port
 * that here and extend it to also disable alt-screen inside tmux — the
 * tmux pane scrollback complaint shows up just as often in user reports
 * as the Zellij one, and tmux's TERM=screen-* hack does not magically
 * fix the [?1049h sequence.
 *
 * Resolution precedence (highest priority first):
 *   1. Explicit env override WOTANN_TUI_ALT_SCREEN ∈ {"always","never","auto"}.
 *      Anything else is ignored (treated as unset) so a typo doesn't
 *      silently change behavior.
 *   2. Default = "auto":
 *      - Inside Zellij (ZELLIJ / ZELLIJ_SESSION_NAME / ZELLIJ_VERSION non-empty)
 *        → "never".
 *      - Inside tmux (TMUX / TMUX_PANE non-empty) → "never".
 *      - Otherwise → "always".
 *
 * This module is intentionally side-effect free: it does not touch
 * stdout, register signal handlers, or read process.env directly. All
 * three functions are pure of (env). Callers (e.g. alt-buffer.ts)
 * compose the result with their own runtime checks (isTTY, etc.).
 *
 * Deviation from codex: codex's auto-detect only excludes Zellij and
 * treats tmux as "alt-screen OK". We exclude tmux too because the
 * `[?1049h` escape leaks alt-buffer corruption into many tmux
 * configurations (notably the popular "set -g default-terminal screen-256color"
 * setting), producing the very scrollback loss this whole port exists
 * to prevent. The override env var gives power users a path back.
 */

export type AltScreenMode = "always" | "never" | "auto";

const ENV_VAR = "WOTANN_TUI_ALT_SCREEN" as const;

/**
 * Inspect the env and return the resolved tri-state preference.
 *
 * - When the WOTANN_TUI_ALT_SCREEN env var is set to one of the three
 *   valid values, return it verbatim (case-insensitive).
 * - When the env var is unset, empty, or holds a value outside the
 *   allowed set, fall back to "auto" so the renderer can run multiplexer
 *   detection.
 *
 * We deliberately do NOT throw on bad values. A typo in a shell rc file
 * should not crash the TUI on startup; "auto" is a sane fallback that
 * still respects multiplexer context.
 */
export function resolveAlternateScreenMode(env: Readonly<NodeJS.ProcessEnv>): AltScreenMode {
  const raw = env[ENV_VAR];
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "always" || normalized === "never" || normalized === "auto") {
      return normalized;
    }
  }
  return "auto";
}

/**
 * Translate a resolved {@link AltScreenMode} into the final boolean a
 * renderer can act on:
 *
 *   - "always" → true (caller will write [?1049h regardless of context).
 *   - "never"  → false (caller stays in main buffer; tmux/Zellij scrollback preserved).
 *   - "auto"   → multiplexer-dependent (see precedence in module docs).
 *
 * Pulling this logic out of resolveAlternateScreenMode keeps the two
 * concerns separable: tests can pin the mode and verify multiplexer
 * detection in isolation.
 */
export function shouldEnterAltBuffer(
  mode: AltScreenMode,
  env: Readonly<NodeJS.ProcessEnv>,
): boolean {
  switch (mode) {
    case "always":
      return true;
    case "never":
      return false;
    case "auto":
      return !isInsideMultiplexer(env);
  }
}

/**
 * True when the current process is running inside a terminal multiplexer
 * that owns its own scrollback (and would therefore lose the user's
 * history if we swapped to the alt buffer).
 *
 * Recognized multiplexers:
 *   - tmux  — TMUX or TMUX_PANE non-empty (tmux always sets TMUX in panes).
 *   - Zellij — any of ZELLIJ / ZELLIJ_SESSION_NAME / ZELLIJ_VERSION.
 *
 * We intentionally do NOT check for screen (the original GNU screen)
 * because its alt-screen semantics differ enough that disabling there
 * would surprise long-time screen users.
 */
function isInsideMultiplexer(env: Readonly<NodeJS.ProcessEnv>): boolean {
  if (hasNonEmpty(env, "TMUX") || hasNonEmpty(env, "TMUX_PANE")) {
    return true;
  }
  if (
    hasNonEmpty(env, "ZELLIJ") ||
    hasNonEmpty(env, "ZELLIJ_SESSION_NAME") ||
    hasNonEmpty(env, "ZELLIJ_VERSION")
  ) {
    return true;
  }
  return false;
}

function hasNonEmpty(env: Readonly<NodeJS.ProcessEnv>, key: string): boolean {
  const value = env[key];
  return typeof value === "string" && value.length > 0;
}
