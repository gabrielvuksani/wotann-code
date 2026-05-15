/**
 * TUI layout configuration — controls high-level layout positioning
 * (currently just the UnifiedStatusBar's vertical position).
 *
 * Why a separate config file:
 *   `~/.wotann/ui-state.json` is per-WORKSPACE (lives under
 *   `workingDir/.wotann/`). The status-bar position is a per-USER
 *   preference — moving it to bottom on one project should affect
 *   every other project too. So this lives at `~/.wotann/tui-layout.json`
 *   (homedir-rooted) alongside `terminal-config.json` from
 *   {@link ./terminal-setup}.
 *
 * Layout rationale (TUI revamp item #4):
 *   - Codex, Claude Code, GitHub Copilot CLI all place the status bar
 *     AT THE BOTTOM, near the composer (the place users actually look
 *     while typing).
 *   - WOTANN historically rendered it at the top (where it was lost
 *     in the visual hierarchy once the chat scrolled).
 *   - Default: `bottom`. Users who prefer the old layout can flip
 *     `statusBarPosition` to `"top"` in `~/.wotann/tui-layout.json`
 *     (we don't ship a UI toggle yet — file edit is the escape hatch).
 *
 * Crash safety:
 *   readLayoutConfig swallows JSON parse errors and falls back to the
 *   default. This prevents a corrupted `tui-layout.json` from making
 *   the TUI unable to start.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type StatusBarPosition = "top" | "bottom";

export interface TuiLayoutConfig {
  /** Where to render UnifiedStatusBar relative to the chat scene + prompt. */
  readonly statusBarPosition: StatusBarPosition;
}

/** Canonical default — Codex/Claude Code parity. */
export const DEFAULT_TUI_LAYOUT: TuiLayoutConfig = {
  statusBarPosition: "bottom",
};

const CONFIG_FILE_NAME = "tui-layout.json";

/**
 * Resolved on-disk path. Honors `WOTANN_HOME` so test rigs and the
 * sandboxed bench harness can redirect the config away from the user's
 * real `~/.wotann/`. Mirrors the path convention used by
 * {@link ./terminal-setup.configPath}.
 */
export function tuiLayoutConfigPath(): string {
  const wotannHome = process.env["WOTANN_HOME"];
  const root = wotannHome ?? join(homedir() || process.cwd(), ".wotann");
  return join(root, CONFIG_FILE_NAME);
}

/**
 * Read the layout config from disk, falling back to defaults on missing
 * file, parse failures, or any malformed field. Always returns a fully
 * populated {@link TuiLayoutConfig} so callers never need to merge.
 *
 * `pathOverride` is the test-injection seam — production calls with no
 * argument.
 */
export function readLayoutConfig(pathOverride?: string): TuiLayoutConfig {
  const path = pathOverride ?? tuiLayoutConfigPath();
  if (!existsSync(path)) return DEFAULT_TUI_LAYOUT;
  try {
    const raw = readFileSync(path, "utf-8").trim();
    if (raw.length === 0) return DEFAULT_TUI_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<TuiLayoutConfig>;
    const position = parsed.statusBarPosition;
    if (position !== "top" && position !== "bottom") return DEFAULT_TUI_LAYOUT;
    return { statusBarPosition: position };
  } catch {
    return DEFAULT_TUI_LAYOUT;
  }
}

/**
 * Persist the layout config to disk, creating the parent directory if
 * needed. Returns the path that was written so callers can echo it back
 * to the user (e.g., `/layout top` slash-command would show "wrote
 * ~/.wotann/tui-layout.json").
 */
export function writeLayoutConfig(next: TuiLayoutConfig, pathOverride?: string): string {
  const path = pathOverride ?? tuiLayoutConfigPath();
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path, JSON.stringify(next, null, 2), { encoding: "utf-8" });
  return path;
}
