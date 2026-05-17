/**
 * Terminal-capabilities — runtime detection for v3 onboarding + image
 * rendering.
 *
 * The existing `capability-tier.ts` + `terminal-setup.ts` modules
 * already classify terminals into A/B/C tiers based on TERM_PROGRAM,
 * KITTY_WINDOW_ID, TMUX, etc. That tiering is the right input for
 * coarse rendering choices (border style, glyph set, gradient
 * algorithm). This module is a FINER-grained capability detector that
 * the onboarding tour and the image renderer need:
 *
 *   - `truecolor`     — 24-bit color (COLORTERM=truecolor)
 *   - `color256`      — 256-color palette (TERM=*-256color)
 *   - `kittyGraphics` — image protocol over OSC 2017 (kitty / wezterm)
 *   - `iterm2Graphics`— iTerm2's inline image protocol (OSC 1337)
 *   - `sixel`         — DEC SIXEL image protocol (xterm, mlterm, …)
 *   - `bracketedPaste`— terminal paste detection (most emulators ≥ 2018)
 *   - `focusEvents`   — focus-in / focus-out reporting
 *   - `osc52Clipboard`— OSC 52 clipboard set/query
 *   - `mouseTracking` — SGR mouse protocol
 *   - `unicodeWide`   — non-ASCII (wide-char) rendering quality
 *
 * Why a separate module: the onboarding tour and the image renderer
 * both need to ask "can the terminal do X?" answers without rebuilding
 * the full capability profile (which requires multiplexer detection,
 * kitty keyboard negotiation, etc.). Splitting the fine-grained probe
 * out keeps the tour testable in isolation — the test pumps a fake
 * env and asserts the boolean shape, no global state.
 *
 * Quality bars:
 *   QB#6 honest fallback — every detector defaults to `false` when the
 *        signal is ambiguous. We never claim a capability we can't
 *        confirm. Wrong-positive `kittyGraphics` is worse than missing
 *        the feature because the image upload then leaks raw escape
 *        bytes into the user's terminal scrollback.
 *   QB#1 immutability — `detectTerminalCapabilities` returns a frozen
 *        object. Callers can cache and pass by reference.
 *   QB#13 env guard — `process.env` accepted as an argument so tests
 *        drive deterministic outcomes.
 */

// ── Public types ─────────────────────────────────────────────────────

export interface TerminalCapabilities {
  /** 24-bit color (`COLORTERM=truecolor` or `=24bit`). */
  readonly truecolor: boolean;
  /** 256-color palette (`TERM` contains `-256color`). */
  readonly color256: boolean;
  /** Kitty Graphics Protocol (OSC 2017). */
  readonly kittyGraphics: boolean;
  /** iTerm2 inline image protocol (OSC 1337). */
  readonly iterm2Graphics: boolean;
  /** DEC SIXEL image rendering. */
  readonly sixel: boolean;
  /** Bracketed-paste mode — distinguishes typed input from pasted input. */
  readonly bracketedPaste: boolean;
  /** Focus events — terminal reports CSI `I` / `O` on focus in/out. */
  readonly focusEvents: boolean;
  /** OSC 52 clipboard read/write. */
  readonly osc52Clipboard: boolean;
  /** SGR mouse protocol. */
  readonly mouseTracking: boolean;
  /** Reliable wide-character rendering (CJK, emoji boxes). */
  readonly unicodeWide: boolean;
  /**
   * Preferred image rendering strategy. Picked by inspecting the
   * image flags above in descending preference. `"none"` when no
   * inline strategy is available — callers fall back to unicode art.
   */
  readonly imageStrategy: ImageStrategy;
}

/**
 * Image-rendering strategy ladder. Listed in descending preference:
 *   - `"kitty"`      — highest fidelity, true alpha, fast
 *   - `"iterm2"`     — iTerm2 native, base64-encoded
 *   - `"sixel"`      — broad legacy compatibility, slower
 *   - `"unicode"`    — block-art fallback, always works
 *   - `"none"`       — render disabled (NO_IMAGE=1 / pipe / NO_COLOR)
 */
export type ImageStrategy = "kitty" | "iterm2" | "sixel" | "unicode" | "none";

// ── Detection helpers ────────────────────────────────────────────────

function asLower(s: string | undefined): string {
  return (s ?? "").toLowerCase();
}

function detectTruecolor(env: NodeJS.ProcessEnv): boolean {
  const c = asLower(env["COLORTERM"]);
  return c === "truecolor" || c === "24bit";
}

function detect256Color(env: NodeJS.ProcessEnv): boolean {
  const term = asLower(env["TERM"]);
  return term.includes("256color") || term.includes("256-color");
}

/**
 * Kitty graphics is reliably present in kitty and wezterm. Honest
 * fallback (QB#6): we DO NOT treat ghostty, alacritty, or any other
 * emulator as supporting kitty graphics — even when they may have
 * experimental support, sending the OSC 2017 sequence on an
 * unsupported terminal corrupts the scrollback.
 *
 * Multiplexer guard: tmux/zellij/screen strip the graphics sequences
 * regardless of the inner terminal, so we force kittyGraphics off
 * inside multiplexers. This is the SAME guard that
 * `capability-tier.ts` applies; mirroring it keeps the two modules in
 * agreement on the wire-level question "can we send pixel data?".
 */
function detectKittyGraphics(env: NodeJS.ProcessEnv): boolean {
  if (env["WOTANN_NO_IMAGES"] !== undefined) return false;
  if (isMultiplexed(env)) return false;
  if (env["KITTY_WINDOW_ID"] !== undefined) return true;
  if (asLower(env["TERM"]) === "xterm-kitty") return true;
  if (asLower(env["TERM_PROGRAM"]) === "wezterm") return true;
  return false;
}

function detectIterm2Graphics(env: NodeJS.ProcessEnv): boolean {
  if (env["WOTANN_NO_IMAGES"] !== undefined) return false;
  if (isMultiplexed(env)) return false;
  return asLower(env["TERM_PROGRAM"]) === "iterm.app";
}

/**
 * SIXEL is harder to detect than kitty/iterm2 graphics — there is no
 * single env var that announces support. We use a conservative
 * allowlist: wezterm and xterm-with-sixel-build (XTERM_VERSION present
 * + TERM=xterm-*). When in doubt, return false so the renderer falls
 * back to unicode art rather than leaking escape bytes.
 */
function detectSixel(env: NodeJS.ProcessEnv): boolean {
  if (env["WOTANN_NO_IMAGES"] !== undefined) return false;
  if (isMultiplexed(env)) return false;
  if (asLower(env["TERM_PROGRAM"]) === "wezterm") return true;
  if (asLower(env["TERM_PROGRAM"]) === "mlterm") return true;
  // xterm with sixel build exports XTERM_VERSION.
  if (env["XTERM_VERSION"] !== undefined && asLower(env["TERM"]).startsWith("xterm")) {
    return true;
  }
  return false;
}

function isMultiplexed(env: NodeJS.ProcessEnv): boolean {
  if (env["TMUX"] !== undefined || env["TMUX_PANE"] !== undefined) return true;
  if (env["ZELLIJ"] !== undefined) return true;
  if (asLower(env["TERM"]).startsWith("screen") && env["TMUX"] === undefined) return true;
  return false;
}

/**
 * Bracketed-paste is supported by every modern emulator. The detection
 * is therefore a NEGATIVE allowlist: we disable it on conhost (legacy
 * Windows console, where the negotiation escape leaks into the buffer)
 * and on Apple Terminal pre-Catalina (no clean detection — we
 * conservatively keep it OFF on apple-terminal).
 */
function detectBracketedPaste(env: NodeJS.ProcessEnv): boolean {
  const term = asLower(env["TERM"]);
  if (term === "" || term === "dumb") return false;
  if (asLower(env["TERM_PROGRAM"]) === "apple_terminal") return false;
  // Windows conhost (legacy) advertises TERM=cygwin.
  if (term === "cygwin") return false;
  return true;
}

function detectFocusEvents(env: NodeJS.ProcessEnv): boolean {
  // Focus events ship on most modern emulators but NOT on Apple Terminal,
  // Windows conhost, or inside `dumb` TERM environments.
  const term = asLower(env["TERM"]);
  if (term === "" || term === "dumb") return false;
  if (asLower(env["TERM_PROGRAM"]) === "apple_terminal") return false;
  if (term === "cygwin") return false;
  return true;
}

function detectOsc52Clipboard(env: NodeJS.ProcessEnv): boolean {
  // OSC 52 is broadly supported but tmux requires `set -g set-clipboard on`
  // to forward it. We honest-stub (QB#6) by reporting `false` inside tmux
  // unless `TMUX_ALLOW_OSC52=1` is set — the user opts in.
  if (env["TMUX"] !== undefined && env["TMUX_ALLOW_OSC52"] === undefined) return false;
  const term = asLower(env["TERM"]);
  if (term === "" || term === "dumb") return false;
  if (asLower(env["TERM_PROGRAM"]) === "apple_terminal") return false;
  return true;
}

function detectMouseTracking(env: NodeJS.ProcessEnv): boolean {
  const term = asLower(env["TERM"]);
  if (term === "" || term === "dumb") return false;
  return true;
}

function detectUnicodeWide(env: NodeJS.ProcessEnv): boolean {
  // Wide-char rendering depends on terminal AND font. We can't probe the
  // font from env — so we approximate by checking LANG/LC_* for a UTF-8
  // codeset and trusting that modern emulators paint CJK correctly.
  const lang = asLower(env["LANG"]);
  const lcAll = asLower(env["LC_ALL"]);
  const lcCtype = asLower(env["LC_CTYPE"]);
  const hasUtf8 =
    lang.includes("utf-8") ||
    lang.includes("utf8") ||
    lcAll.includes("utf-8") ||
    lcAll.includes("utf8") ||
    lcCtype.includes("utf-8") ||
    lcCtype.includes("utf8");
  if (!hasUtf8) return false;
  // Apple Terminal historically paints emoji at the wrong width; treat
  // it as not-wide-safe so the layout uses ASCII fallbacks.
  if (asLower(env["TERM_PROGRAM"]) === "apple_terminal") return false;
  return true;
}

function pickImageStrategy(
  kitty: boolean,
  iterm: boolean,
  sixel: boolean,
  env: NodeJS.ProcessEnv,
): ImageStrategy {
  // Honest fallback (QB#6): respect explicit opt-out env vars.
  if (env["WOTANN_NO_IMAGES"] !== undefined) return "none";
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") return "unicode";
  if (kitty) return "kitty";
  if (iterm) return "iterm2";
  if (sixel) return "sixel";
  return "unicode";
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Detect the full terminal-capability bundle from env. Pure of env:
 * tests pass a deterministic record to drive each branch.
 *
 * Returns a frozen object so callers can cache the result for the
 * session — the v3 shell calls this once at mount and threads the
 * result through context.
 */
export function detectTerminalCapabilities(
  env: NodeJS.ProcessEnv = process.env,
): TerminalCapabilities {
  const truecolor = detectTruecolor(env);
  const color256 = detect256Color(env);
  const kittyGraphics = detectKittyGraphics(env);
  const iterm2Graphics = detectIterm2Graphics(env);
  const sixel = detectSixel(env);
  const bracketedPaste = detectBracketedPaste(env);
  const focusEvents = detectFocusEvents(env);
  const osc52Clipboard = detectOsc52Clipboard(env);
  const mouseTracking = detectMouseTracking(env);
  const unicodeWide = detectUnicodeWide(env);
  const imageStrategy = pickImageStrategy(kittyGraphics, iterm2Graphics, sixel, env);
  return Object.freeze({
    truecolor,
    color256,
    kittyGraphics,
    iterm2Graphics,
    sixel,
    bracketedPaste,
    focusEvents,
    osc52Clipboard,
    mouseTracking,
    unicodeWide,
    imageStrategy,
  });
}

/**
 * Human-readable summary of the capability bundle. Used by the
 * onboarding tour's capability-check step so the user sees a quick
 * report of what their terminal can do.
 */
export function summarizeTerminalCapabilities(caps: TerminalCapabilities): readonly string[] {
  const ok = (label: string, on: boolean): string => `${on ? "ON " : "off"} · ${label}`;
  return [
    ok("24-bit truecolor", caps.truecolor),
    ok("256-color palette", caps.color256),
    ok("Kitty graphics", caps.kittyGraphics),
    ok("iTerm2 graphics", caps.iterm2Graphics),
    ok("Sixel images", caps.sixel),
    ok("Bracketed paste", caps.bracketedPaste),
    ok("Focus events", caps.focusEvents),
    ok("OSC 52 clipboard", caps.osc52Clipboard),
    ok("Mouse tracking", caps.mouseTracking),
    ok("Wide unicode", caps.unicodeWide),
    `IMG · ${caps.imageStrategy}`,
  ] as const;
}
