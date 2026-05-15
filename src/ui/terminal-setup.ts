/**
 * Terminal capability detection + configuration helper.
 *
 * Mirrors Claude Code's `/terminal-setup` command and the parts of
 * codex's `/tui` that adjust runtime ergonomics. Detects the active
 * terminal emulator, surfaces a recommended profile (alt-screen,
 * keyboard protocol, OSC 133 prompt marking, kitty graphics), and
 * optionally persists the user's choice to
 * `~/.wotann/terminal-config.json` so subsequent launches skip the
 * detection round-trip.
 *
 * This module is environment-driven (env in, env out). Side effects
 * (writing the config file, applying the resolved profile to stdout)
 * live in tiny adapter functions that are easy to mock in tests.
 *
 * Why a separate module from `alt-buffer-mode.ts`?
 *   `alt-buffer-mode.ts` decides the alt-screen sequence specifically.
 *   This module is the broader capability picker that the slash
 *   commands `/tui` and `/terminal-setup` drive. Both modules read the
 *   same env vars but with different output shapes — keeping them
 *   apart avoids the alt-buffer logic from creeping into the broader
 *   terminal-setup workflow.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// ── Terminal kinds ───────────────────────────────────────────────────

/**
 * Coarse terminal-emulator classification. We surface only kinds the
 * configuration logic actually distinguishes; obscure emulators fall
 * into `"unknown"` and get conservative defaults.
 */
export type TerminalKind =
  | "iterm2"
  | "kitty"
  | "wezterm"
  | "alacritty"
  | "ghostty"
  | "windows-terminal"
  | "vscode"
  | "apple-terminal"
  | "gnome-terminal"
  | "konsole"
  | "tmux"
  | "zellij"
  | "screen"
  | "unknown";

export interface TerminalProfile {
  readonly kind: TerminalKind;
  /**
   * Whether to enter the alt-screen buffer at TUI start. Defaults
   * documented in `alt-buffer-mode.ts`. Inside multiplexers (tmux,
   * zellij, screen) we leave this false so the pane scrollback survives.
   */
  readonly altScreen: boolean;
  /**
   * Whether to negotiate the kitty keyboard protocol. Reliable on kitty,
   * wezterm, alacritty (recent), ghostty. Avoid on vscode, apple-terminal,
   * gnome-terminal — the negotiation often fails and the escape leaks.
   */
  readonly kittyKeyboard: boolean;
  /**
   * Whether to emit OSC 133 prompt markers for shell-integration. Most
   * modern emulators recognize this; multiplexers strip it.
   */
  readonly osc133: boolean;
  /**
   * Whether the terminal renders inline images via the kitty graphics
   * protocol (transmit + display) — used for chart/image artifacts in
   * the agent's output. Only kitty and wezterm currently support this.
   */
  readonly kittyGraphics: boolean;
  /**
   * Whether the terminal supports 24-bit (true) color. Used to skip the
   * 256-color fallback path on capable terminals. Detected via
   * COLORTERM=truecolor or COLORTERM=24bit.
   */
  readonly trueColor: boolean;
}

// ── Detection ────────────────────────────────────────────────────────

/**
 * Detect the terminal kind from environment variables. Pure of (env).
 *
 * Precedence:
 *   1. Multiplexers (tmux / zellij / screen) — they wrap the inner
 *      terminal and force conservative defaults regardless of the
 *      underlying emulator. Detect first.
 *   2. Emulator-specific env (TERM_PROGRAM=iTerm.app, etc.)
 *   3. TERM fallback heuristic (xterm-kitty → kitty, etc.)
 *   4. Unknown.
 */
export function detectTerminalKind(env: NodeJS.ProcessEnv = process.env): TerminalKind {
  // Multiplexers first — they override the underlying emulator's profile.
  if (env["TMUX"] || env["TMUX_PANE"]) return "tmux";
  if (env["ZELLIJ"] || env["ZELLIJ_SESSION_NAME"]) return "zellij";
  // GNU screen sets TERM=screen; only treat as screen if no TMUX (tmux
  // also sometimes sets TERM=screen).
  if ((env["TERM"] ?? "").startsWith("screen") && !env["TMUX"]) return "screen";

  // Emulator-specific env variables. Order from most specific to least.
  const termProgram = (env["TERM_PROGRAM"] ?? "").toLowerCase();
  if (termProgram === "iterm.app") return "iterm2";
  if (termProgram === "wezterm") return "wezterm";
  if (termProgram === "ghostty") return "ghostty";
  if (termProgram === "vscode") return "vscode";
  if (termProgram === "apple_terminal") return "apple-terminal";

  // Kitty exports KITTY_WINDOW_ID + sets TERM=xterm-kitty
  if (env["KITTY_WINDOW_ID"] || (env["TERM"] ?? "") === "xterm-kitty") return "kitty";
  // Alacritty sets ALACRITTY_LOG / ALACRITTY_SOCKET / ALACRITTY_WINDOW_ID
  if (env["ALACRITTY_LOG"] || env["ALACRITTY_SOCKET"] || env["ALACRITTY_WINDOW_ID"])
    return "alacritty";
  // Windows Terminal sets WT_SESSION
  if (env["WT_SESSION"]) return "windows-terminal";
  // GNOME Terminal sets GNOME_TERMINAL_SERVICE
  if (env["GNOME_TERMINAL_SERVICE"]) return "gnome-terminal";
  // KDE konsole sets KONSOLE_VERSION
  if (env["KONSOLE_VERSION"]) return "konsole";

  return "unknown";
}

/**
 * Resolve the recommended profile for a terminal kind. Conservative
 * defaults for unknown/older terminals; richer profiles only when we
 * can confirm support.
 */
export function recommendedProfile(
  kind: TerminalKind,
  env: NodeJS.ProcessEnv = process.env,
): TerminalProfile {
  const trueColor = isTrueColorTerminal(env);

  switch (kind) {
    case "kitty":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: true,
        osc133: true,
        kittyGraphics: true,
        trueColor,
      };
    case "wezterm":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: true,
        osc133: true,
        kittyGraphics: true,
        trueColor,
      };
    case "ghostty":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: true,
        osc133: true,
        kittyGraphics: false, // ghostty plans support, not GA yet
        trueColor,
      };
    case "alacritty":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: true,
        osc133: true,
        kittyGraphics: false,
        trueColor,
      };
    case "iterm2":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: false, // iTerm uses its own CSI-u variant; safer off
        osc133: true,
        kittyGraphics: false,
        trueColor,
      };
    case "windows-terminal":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: false,
        osc133: true,
        kittyGraphics: false,
        trueColor,
      };
    case "vscode":
      // VS Code's integrated terminal handles alt-screen poorly; many
      // users report scrollback loss. Default to never.
      return {
        kind,
        altScreen: false,
        kittyKeyboard: false,
        osc133: true,
        kittyGraphics: false,
        trueColor,
      };
    case "apple-terminal":
      // Terminal.app doesn't support truecolor or kitty keyboard.
      return {
        kind,
        altScreen: true,
        kittyKeyboard: false,
        osc133: false,
        kittyGraphics: false,
        trueColor: false,
      };
    case "gnome-terminal":
    case "konsole":
      return {
        kind,
        altScreen: true,
        kittyKeyboard: false,
        osc133: true,
        kittyGraphics: false,
        trueColor,
      };
    case "tmux":
    case "zellij":
    case "screen":
      // Multiplexers — alt-screen swap destroys pane scrollback. Skip.
      return {
        kind,
        altScreen: false,
        kittyKeyboard: false,
        osc133: false,
        kittyGraphics: false,
        trueColor,
      };
    case "unknown":
    default:
      return {
        kind: "unknown",
        altScreen: true,
        kittyKeyboard: false,
        osc133: false,
        kittyGraphics: false,
        trueColor,
      };
  }
}

function isTrueColorTerminal(env: NodeJS.ProcessEnv): boolean {
  const c = (env["COLORTERM"] ?? "").toLowerCase();
  return c === "truecolor" || c === "24bit";
}

// ── Persistence ──────────────────────────────────────────────────────

const CONFIG_FILE_NAME = "terminal-config.json";

export function configPath(): string {
  return join(homedir() || process.cwd(), ".wotann", CONFIG_FILE_NAME);
}

export function readPersistedProfile(pathOverride?: string): TerminalProfile | null {
  const path = pathOverride ?? configPath();
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf-8").trim();
    if (raw.length === 0) return null;
    const parsed = JSON.parse(raw) as Partial<TerminalProfile>;
    // Be defensive — only return when the shape is fully populated.
    if (typeof parsed.kind !== "string") return null;
    if (typeof parsed.altScreen !== "boolean") return null;
    if (typeof parsed.kittyKeyboard !== "boolean") return null;
    if (typeof parsed.osc133 !== "boolean") return null;
    if (typeof parsed.kittyGraphics !== "boolean") return null;
    if (typeof parsed.trueColor !== "boolean") return null;
    return parsed as TerminalProfile;
  } catch {
    return null;
  }
}

export function persistProfile(profile: TerminalProfile, pathOverride?: string): string {
  const path = pathOverride ?? configPath();
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path, JSON.stringify(profile, null, 2), { encoding: "utf-8" });
  return path;
}

// ── Human-readable summary ───────────────────────────────────────────

/**
 * Render the profile as a compact human-readable summary, useful for the
 * `/terminal-setup` slash command's output panel. Two columns: feature
 * label and ON/OFF status. Caller wraps with whatever chalk colors.
 */
export function renderProfileSummary(profile: TerminalProfile): string {
  const rows: ReadonlyArray<readonly [string, boolean]> = [
    ["Alt-screen buffer", profile.altScreen],
    ["Kitty keyboard protocol", profile.kittyKeyboard],
    ["OSC 133 prompt marking", profile.osc133],
    ["Kitty graphics (images)", profile.kittyGraphics],
    ["24-bit (true) color", profile.trueColor],
  ];
  const labelWidth = Math.max(...rows.map(([label]) => label.length));
  const lines: string[] = [];
  lines.push(`Detected terminal: ${profile.kind}`);
  for (const [label, on] of rows) {
    lines.push(`  ${label.padEnd(labelWidth)}  ${on ? "ON" : "off"}`);
  }
  return lines.join("\n");
}
