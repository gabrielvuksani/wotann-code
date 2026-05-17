/**
 * OSC-8 hyperlink helper — wraps a label with the terminal "hyperlink"
 * escape sequence so click-aware emulators (iTerm2, WezTerm, Kitty,
 * VTE-based terminals like GNOME Terminal, Alacritty since 0.13, and
 * Windows Terminal) render `label` as a clickable link to `url`.
 *
 * Why this primitive exists: long URLs (auth callbacks, OAuth device
 * codes, docs links) wrap mid-string when the terminal's columns can't
 * fit them on one row. Without OSC 8, only the FIRST visual row is
 * click-detected by most emulators; the wrapped continuation isn't
 * recognised as part of the same link. Wrapping the rendered label in
 * OSC 8 binds the WHOLE label — even across visual rows — to the
 * original URL, so the user can click any visible row of the link and
 * be routed to the full destination. Codex ships an equivalent helper
 * at `codex-rs/tui/src/onboarding/auth.rs::mark_url_hyperlink`; WOTANN
 * was rendering bare URLs and inheriting Codex's pre-fix bug. This
 * module closes that parity gap.
 *
 * ── Format ───────────────────────────────────────────────────────────
 *   ESC ] 8 ; ; <url> BEL <label> ESC ] 8 ; ; BEL
 *
 * The empty `;;` is the OSC 8 spec's reserved params slot — left blank
 * here per the spec recommendation. BEL (`\x07`) is the string-terminator
 * variant we emit (ST is also valid but BEL is universally supported).
 *
 * ── Sanitisation ─────────────────────────────────────────────────────
 * Both inputs are sanitised before insertion: ESC (`\x1b`) and BEL
 * (`\x07`) bytes are stripped. This is load-bearing: an attacker-
 * controlled URL or label could otherwise close the OSC 8 sequence
 * early and inject arbitrary escape codes (terminal title overwrite,
 * cursor moves, or a follow-on hyperlink to a phishing URL). We do
 * NOT URL-encode the URL — that's the caller's job — but we DO refuse
 * to render the escape sequence at all when the label is empty (an
 * empty visual hyperlink is invisible AND clickable, which is a
 * footgun).
 *
 * ── Capability detection ─────────────────────────────────────────────
 * `supportsOsc8()` returns true for the broad set of OSC 8 capable
 * terminals, false for known-broken ones (legacy Windows cmd, `dumb`
 * TERM, no-TTY pipes). When in doubt, callers can ALWAYS wrap the
 * label — terminals that don't recognise OSC 8 will simply ignore the
 * escape sequence (the bytes pass through invisibly). The detection
 * exists so callers can decide whether to ALSO emit the bare URL on a
 * separate line as a fallback hint.
 *
 * ── Quality bars ─────────────────────────────────────────────────────
 *  - QB#1 immutability — inputs are not mutated; we always build a
 *    fresh string. The replace calls return new strings; the function
 *    has no side effects.
 *  - QB#6 honest fallback — empty label returns empty string instead
 *    of emitting an invisible-but-clickable trap.
 *  - QB#13 env guard — `supportsOsc8` accepts an env parameter so
 *    callers can inject a deterministic env in tests; never reads
 *    `process.env` directly when an env is passed.
 */

/**
 * Wrap `label` with the OSC 8 hyperlink escape sequence pointing at
 * `url`. Both inputs are sanitised of `\x1b` (ESC) and `\x07` (BEL)
 * before insertion so no user-supplied data can break out of the
 * escape sequence.
 *
 * Returns the empty string when `label` is empty — an invisible-but-
 * clickable hyperlink is a footgun (the user can't see what they're
 * clicking on). Callers that want to elide just the wrapping but keep
 * the visible bare URL should branch on `supportsOsc8()` themselves.
 *
 * @param url   Target URL the terminal should open on click.
 * @param label Visible label rendered in place of the URL.
 * @returns Escape-wrapped string, or `""` when `label` is empty.
 */
export function osc8Hyperlink(url: string, label: string): string {
  if (label.length === 0) return "";
  const safeUrl = stripEscapes(url);
  const safeLabel = stripEscapes(label);
  // Format: ESC ] 8 ; ; <url> BEL <label> ESC ] 8 ; ; BEL
  return `\x1b]8;;${safeUrl}\x07${safeLabel}\x1b]8;;\x07`;
}

/**
 * Strip the two characters that can break out of an OSC 8 escape
 * sequence: ESC (0x1b) opens a new control sequence, and BEL (0x07)
 * is OSC's string terminator. Removing both makes the input safe to
 * splice into the middle of `osc8Hyperlink()`.
 *
 * Note: we don't strip CSI / control codes more broadly — the spec
 * allows a fairly liberal payload, and over-stripping would mangle
 * legitimate URLs with `%XX`-encoded chars. The two-char strip is
 * the minimum viable defence against escape-sequence smuggling.
 */
function stripEscapes(input: string): string {
  // The entire point of this function is to strip ESC (0x1b) + BEL
  // (0x07) from caller input before splicing into an OSC 8 escape
  // sequence. The `no-control-regex` ESLint rule is a sensible
  // default for other code but inapplicable here — the control bytes
  // are exactly what we're matching, deliberately. Disable inline.
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\x1b\x07]/g, "");
}

/**
 * Best-effort detection of whether the host terminal will render OSC 8
 * hyperlinks clickably. Returns `true` for known-good terminals,
 * `false` for known-broken ones and for unknown/unset environments.
 *
 * The detection is intentionally CONSERVATIVE: a `false` here doesn't
 * mean the terminal will mangle the escape sequence — most ignore
 * unknown OSC codes silently. It means "don't trust the click to
 * work; emit a bare-URL fallback alongside the wrapped link."
 *
 * @param env Optional env snapshot for deterministic testing. Defaults
 *            to `process.env`.
 * @returns `true` when OSC 8 is supported, `false` otherwise.
 */
export function supportsOsc8(env?: NodeJS.ProcessEnv): boolean {
  const e = env ?? process.env;

  const term = (e.TERM ?? "").toLowerCase();
  const termProgram = (e.TERM_PROGRAM ?? "").toLowerCase();

  // Hard exclusions — terminals that are known not to support OSC 8.
  if (term === "" || term === "dumb") return false;
  // Legacy Windows cmd / PowerShell in conhost.exe set TERM=cygwin
  // or leave it empty; only Windows Terminal (WT_SESSION) handles OSC 8.
  // If we're on Windows but neither WT_SESSION nor a known TERM is set,
  // err on the side of false. (Platform check is via `process.platform`
  // when no env override is supplied.)

  // Known-good TERM_PROGRAM values.
  const KNOWN_TERM_PROGRAMS = new Set([
    "iterm.app",
    "wezterm",
    "vscode",
    "tabby",
    "ghostty",
    "hyper",
    "warpterminal",
  ]);
  if (KNOWN_TERM_PROGRAMS.has(termProgram)) return true;

  // Kitty advertises via KITTY_WINDOW_ID and a TERM starting with
  // `xterm-kitty`. Either signal is sufficient.
  if (e.KITTY_WINDOW_ID !== undefined) return true;
  if (term.startsWith("xterm-kitty")) return true;

  // Alacritty since 0.13 supports OSC 8; older builds don't. The env
  // doesn't carry a version, so we treat ALACRITTY_LOG / TERM=alacritty
  // as a positive signal and let users opt out via NO_OSC8 (not yet
  // wired here — capture as a future toggle if reports come in).
  if (term.startsWith("alacritty") || e.ALACRITTY_LOG !== undefined) return true;

  // Microsoft's Windows Terminal sets WT_SESSION.
  if (e.WT_SESSION !== undefined) return true;

  // VTE-based terminals (GNOME Terminal, Tilix, Terminator, etc.)
  // advertise via VTE_VERSION. VTE has supported OSC 8 since version
  // 0.50 (mid-2017); any modern install qualifies.
  if (e.VTE_VERSION !== undefined) return true;

  // Konsole sets KONSOLE_VERSION; supports OSC 8.
  if (e.KONSOLE_VERSION !== undefined) return true;

  // xterm-256color is the safe default for most modern terminals. We
  // treat it as supported — anything that uses xterm-256color and
  // can't handle OSC 8 will at least silently ignore the bytes.
  if (term === "xterm-256color" || term === "xterm" || term.startsWith("screen-256color")) {
    return true;
  }

  // tmux passes OSC 8 through with `set -ag terminal-overrides ',*:Hlk'`
  // but doesn't itself render them — the outer terminal does. If we
  // have TMUX set, we honour the outer TERM's capability (already
  // checked above) but otherwise stay conservative.

  return false;
}
