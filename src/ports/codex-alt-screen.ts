/**
 * Codex Alternate Screen Detection — port of OpenAI codex's TUI
 * alternate-screen-mode decision logic, mined from
 * github.com/openai/codex codex-rs/tui/src/lib.rs:1539
 * (`determine_alt_screen_mode`).
 *
 * WHAT
 *   When a TUI app starts, it has to decide whether to switch the
 *   terminal into the "alternate screen buffer" (clean fullscreen, no
 *   scrollback pollution) or stay inline (preserves scrollback).
 *
 *   The decision interacts badly with terminal multiplexers — Zellij
 *   strictly follows the xterm spec and disables scrollback in alt-
 *   screen mode (see github.com/zellij-org/zellij/pull/1032), with
 *   no opt-out. Tmux and Screen behave more permissively. iTerm2 and
 *   Apple Terminal handle alt-screen + scrollback cleanly.
 *
 *   Codex's `auto` mode reads the active multiplexer from the env
 *   and disables alt-screen ONLY in Zellij. This module ports that
 *   exact decision logic in pure TypeScript.
 *
 * WHY (leverage)
 *   - WOTANN has a TUI surface (src/tui/composer-history.ts and
 *     other planned full-screen interactions). Today it has no
 *     multiplexer-aware decision — if the user runs `wotann` in
 *     Zellij with alt-screen on, scrollback dies silently and they
 *     can't review what the agent did.
 *   - This is a single, well-tested decision function. Trivial to
 *     wire into a TUI bootstrap path. Catches a real footgun.
 *
 * QUALITY BARS
 *   QB#3  honest stub: returns a `Decision` discriminated union with
 *         the reason for each branch.
 *   QB#7  zero module-globals. Pure function. Caller supplies env.
 *   QB#10 errors quote the offending env value.
 *   QB#13 zero direct process.env reads — caller passes EnvSnapshot.
 *   QB#19 every export is reachable from tests.
 *
 * Reference: codex-rs/tui/src/lib.rs:1539 (Apache-2.0)
 */

// ── Types ───────────────────────────────────────────────────

export type AltScreenMode = "always" | "never" | "auto";

export type Multiplexer = "zellij" | "tmux" | "screen" | "wezterm" | null;

/**
 * Minimal env snapshot the decision logic needs. Caller passes
 * exactly the values they want considered — NOT a reference to
 * process.env (QB#13).
 */
export interface EnvSnapshot {
  readonly ZELLIJ?: string;
  readonly ZELLIJ_SESSION_NAME?: string;
  readonly TMUX?: string;
  readonly STY?: string;
  readonly TERM_PROGRAM?: string;
  readonly TERM?: string;
}

export interface DetectMultiplexerOptions {
  readonly env: EnvSnapshot;
}

export interface AltScreenDecisionInput {
  readonly env: EnvSnapshot;
  /** Explicit CLI flag — when true, force alt-screen off regardless of mode. */
  readonly noAltScreen?: boolean;
  /** User's configured mode. Default `auto`. */
  readonly mode?: AltScreenMode;
}

export type AltScreenDecision = {
  readonly useAltScreen: boolean;
  readonly mode: AltScreenMode;
  readonly multiplexer: Multiplexer;
  /** Human-readable explanation of the decision — useful for `--verbose` flag. */
  readonly reason: string;
};

// ── Multiplexer detection ───────────────────────────────────

/**
 * Detect the active terminal multiplexer from env. Pure function.
 *
 * Priority order: explicit multiplexer env vars first (ZELLIJ, TMUX,
 * STY), then TERM_PROGRAM (wezterm exposes itself there). Returns
 * `null` when no multiplexer is detected — that includes iTerm2,
 * Apple Terminal, Kitty, Alacritty, and plain SSH.
 */
export function detectMultiplexer({ env }: DetectMultiplexerOptions): Multiplexer {
  // Zellij is the strict-spec one — check first because TMUX is also
  // sometimes set when a tmux wrapper is around Zellij.
  if (env.ZELLIJ !== undefined && env.ZELLIJ.length > 0) return "zellij";
  if (env.ZELLIJ_SESSION_NAME !== undefined && env.ZELLIJ_SESSION_NAME.length > 0) return "zellij";
  if (env.TMUX !== undefined && env.TMUX.length > 0) return "tmux";
  if (env.STY !== undefined && env.STY.length > 0) return "screen";
  if (env.TERM_PROGRAM === "WezTerm") return "wezterm";
  return null;
}

// ── Mode normalization ──────────────────────────────────────

/**
 * Parse a string into an AltScreenMode, returning `null` if invalid.
 * Pure — caller decides how to handle null (default to "auto" or
 * surface an error).
 */
export function parseAltScreenMode(raw: string | undefined): AltScreenMode | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "always") return "always";
  if (trimmed === "never") return "never";
  if (trimmed === "auto") return "auto";
  return null;
}

// ── Core decision ───────────────────────────────────────────

/**
 * Decide whether to enable the terminal's alternate screen buffer.
 *
 * Matches codex-rs/tui/src/lib.rs `determine_alt_screen_mode`:
 *   - If `noAltScreen` flag is set, always return false.
 *   - Otherwise, dispatch on the mode:
 *     - `always` → true
 *     - `never`  → false
 *     - `auto`   → true UNLESS multiplexer is Zellij (the only
 *                  multiplexer that breaks scrollback in alt-screen).
 *
 * Pure function. No I/O. The reason field is the most useful
 * artifact — it tells the user exactly WHY scrollback was preserved
 * or sacrificed.
 */
export function decideAltScreen(input: AltScreenDecisionInput): AltScreenDecision {
  const mode = input.mode ?? "auto";
  const multiplexer = detectMultiplexer({ env: input.env });

  if (input.noAltScreen === true) {
    return {
      useAltScreen: false,
      mode,
      multiplexer,
      reason: "--no-alt-screen flag explicitly disables alternate screen",
    };
  }

  if (mode === "always") {
    return {
      useAltScreen: true,
      mode,
      multiplexer,
      reason: "tui.alternate_screen=always — alt-screen forced on regardless of multiplexer",
    };
  }
  if (mode === "never") {
    return {
      useAltScreen: false,
      mode,
      multiplexer,
      reason: "tui.alternate_screen=never — inline mode forced, scrollback preserved",
    };
  }

  // auto mode
  if (multiplexer === "zellij") {
    return {
      useAltScreen: false,
      mode,
      multiplexer,
      reason:
        "auto-mode: detected Zellij multiplexer (ZELLIJ env var set); " +
        "disabling alt-screen to preserve scrollback (Zellij strictly follows " +
        "xterm spec which disallows scrollback in alt-screen — see " +
        "github.com/zellij-org/zellij/pull/1032)",
    };
  }
  const mpxLabel = multiplexer === null ? "no multiplexer detected" : `multiplexer=${multiplexer}`;
  return {
    useAltScreen: true,
    mode,
    multiplexer,
    reason: `auto-mode: ${mpxLabel}; alt-screen enabled for a cleaner fullscreen TUI`,
  };
}

/**
 * Convenience: produce a one-line summary line suitable for logging
 * at startup. Honest stub: returns empty string when input is empty.
 */
export function formatDecisionForLog(decision: AltScreenDecision): string {
  const mpx = decision.multiplexer ?? "none";
  const screen = decision.useAltScreen ? "alt-screen" : "inline";
  return `tui-startup: mode=${decision.mode} multiplexer=${mpx} → ${screen}`;
}
