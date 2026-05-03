/**
 * Kitty / CSI-u progressive enhancement keyboard protocol.
 *
 * On supported terminals (kitty, alacritty, wezterm, foot, recent
 * iTerm2 with the setting enabled), enabling this protocol makes
 * Ctrl+M, Ctrl+I, Ctrl+H, Ctrl+J distinguishable from Enter/Tab/etc.
 * On unsupported terminals (Apple Terminal.app, classic xterm, most
 * SSH-from-Windows setups), we leave the protocol disabled — sending
 * the enable sequence is harmless (terminals ignore unknown CSI
 * sequences) but adds zero value, and querying for support without
 * a fallback risks corrupting input on hostile environments.
 *
 * Reference: https://sw.kovidgoyal.net/kitty/keyboard-protocol/
 */

export type KeyboardProtocolMode = "kitty" | "default";

export function detectKeyboardProtocolSupport(
  env: NodeJS.ProcessEnv = process.env,
): KeyboardProtocolMode {
  // Explicit env overrides win over auto-detection. Opt-out comes
  // first, so a user whose tmux multiplexer doesn't pass through the
  // protocol can disable it even when running under kitty/wezterm/etc.
  if (env["WOTANN_KITTY_KEYBOARD"] === "0") return "default";
  // Explicit opt-in, for users who know their terminal supports it
  // and want to override the conservative default.
  if (env["WOTANN_KITTY_KEYBOARD"] === "1") return "kitty";

  // Conservative: only enable on terminals KNOWN to support it AND
  // implement the protocol cleanly. Unknown terminals get default.
  const term = env["TERM"] ?? "";
  const termProgram = env["TERM_PROGRAM"] ?? "";
  const lcTerm = env["LC_TERMINAL"] ?? "";

  // Confirmed-good terminals
  if (termProgram === "kitty" || term.includes("kitty")) return "kitty";
  if (termProgram === "WezTerm" || term.includes("wezterm")) return "kitty";
  if (term.startsWith("alacritty")) return "kitty";
  if (term === "foot" || term.includes("foot-")) return "kitty";
  if (lcTerm === "ghostty" || termProgram === "ghostty") return "kitty";

  // iTerm2 supports it from build 3.5+ but only when the user enables
  // "Report modifiers using CSI u" in Profile > Keys. We can't probe
  // that without a roundtrip, so default to "default" — Ctrl+O / Ctrl+X
  // already work on iTerm2 and the cost of NOT enabling here is just
  // muscle-memory loss for power users (they can override via env).

  return "default";
}

/**
 * Send the kitty enable sequence and return a cleanup function. No-op
 * when mode is "default". Safe to call multiple times — the cleanup
 * handle is idempotent.
 */
export function enableKeyboardProtocol(
  mode: KeyboardProtocolMode,
  out: NodeJS.WriteStream = process.stdout,
): () => void {
  if (mode !== "kitty") return () => {};
  if (!out.isTTY) return () => {};

  // Push a new keyboard mode (flag 1 = disambiguate escape codes).
  // The push/pop semantics mean we don't clobber a parent process's
  // mode if WOTANN is invoked from a terminal multiplexer that already
  // uses the protocol.
  out.write("\x1b[>1u");

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    // Pop our mode off the stack.
    out.write("\x1b[<u");
  };
}
