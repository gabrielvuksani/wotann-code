/**
 * Alt-buffer mode — Claude Code `/tui fullscreen` parity.
 *
 * Switches the terminal into the alternate screen buffer (the same
 * buffer `vim`/`htop`/`less` use) so the TUI gets the entire viewport
 * for itself and the user's scrollback is preserved untouched. When
 * the TUI exits — gracefully OR via crash — the terminal returns to
 * the main buffer with whatever was on screen before WOTANN started.
 *
 * Why ship this:
 *   - Flicker-free streaming. The Ink renderer only repaints the
 *     visible viewport instead of constantly scrolling new content
 *     into the user's terminal history.
 *   - Fixed input pinned at the bottom — the prompt never scrolls
 *     away as the chat grows. Same UX everyone gets used to in
 *     Claude Code's `/tui fullscreen`.
 *   - No accidental scrollback pollution. Long sessions that emit
 *     hundreds of streamed tokens don't drown the user's tmux
 *     scrollback or shell history.
 *
 * Tradeoffs:
 *   - Cmd+F / tmux search inside Ink content stops working because
 *     the content lives in the alt buffer. Users can hit `[` (TODO:
 *     wire) or run `/save` to dump the conversation back to main
 *     buffer when they need to grep.
 *   - Terminal mouse selection still works (we don't enable mouse
 *     capture mode — that's a separate xterm setting).
 *
 * Activation (two layers — both must agree to enter alt buffer):
 *   1. {@link isAltBufferRequested} — the fullscreen opt-in. Off if
 *      `WOTANN_FULLSCREEN=0`/`=false`; otherwise on when the caller
 *      passes the CLI flag (or `true` by default at startup).
 *   2. {@link ./alt-buffer-mode.shouldEnterAltBuffer} — multiplexer
 *      veto. `WOTANN_TUI_ALT_SCREEN=never` and tmux/Zellij detection
 *      (in `auto` mode) skip the alt-buffer entry so the multiplexer's
 *      own scrollback is preserved.
 *
 *   When layer 2 vetoes we emit a single stderr breadcrumb explaining
 *   why scrollback was preserved. Without that, the user is left
 *   wondering why "fullscreen" looks like a plain inline TUI.
 *
 * Crash safety:
 *   register{ExitHandlers} hooks SIGINT, SIGTERM, SIGHUP,
 *   `process.exit`, AND `uncaughtException`/`unhandledRejection` so
 *   a crashed WOTANN never leaves the user staring at an alt-buffer
 *   they can't escape (which forces them to `reset` the terminal).
 */

import { resolveAlternateScreenMode, shouldEnterAltBuffer } from "./alt-buffer-mode.js";

const ENTER_ALT_BUFFER = "[?1049h";
const EXIT_ALT_BUFFER = "[?1049l";
const SHOW_CURSOR = "[?25h";

interface AltBufferState {
  active: boolean;
  installed: boolean;
}

const state: AltBufferState = {
  active: false,
  installed: false,
};

/**
 * Decide whether to enter alt-buffer mode this session.
 *
 * Resolution order (last wins):
 *   1. Default: ON (matches Claude Code `/tui fullscreen`).
 *   2. `WOTANN_FULLSCREEN=0` / `=false` env override → OFF.
 *   3. CLI flag (`--fullscreen` / `--no-fullscreen`) → explicit override.
 *
 * The cliFlag arg is the resolved boolean from Commander after
 * `--fullscreen` / `--no-fullscreen` parsing. Pass `true` when the
 * caller has no flag input (e.g. `wotann resume`) so the env var
 * still gets a chance to opt out.
 */
export function isAltBufferRequested(cliFlag: boolean): boolean {
  const envValue = process.env["WOTANN_FULLSCREEN"];
  if (envValue === "0" || envValue === "false") return false;
  return cliFlag;
}

/**
 * Optional injection seam for {@link enterAltBuffer}. Production code
 * calls `enterAltBuffer()` with no arguments and the defaults wire
 * through `process.env` / `process.stdout` / `process.stderr` exactly
 * as before. Tests pass a fake env + fake streams so the alt-screen
 * decision is observable without an actual TTY.
 *
 * Defaulting all four fields keeps the existing callers in src/index.ts
 * working unchanged (the only public API contract that mattered).
 */
export interface EnterAltBufferOptions {
  /** Env source used to resolve mode + multiplexer detection. */
  env?: Readonly<NodeJS.ProcessEnv>;
  /** TTY guard. Production reads `process.stdout.isTTY`; tests can force-on. */
  isTTY?: boolean;
  /** Where to write the `[?1049h` enter sequence. */
  stdout?: { write: (chunk: string) => void };
  /** Where the multiplexer-veto breadcrumb goes. */
  stderr?: { write: (chunk: string) => void };
}

/**
 * Switch into the alternate screen buffer. Idempotent — calling twice
 * is a no-op (we don't want a stack of escape sequences).
 *
 * Returns false when:
 *   - the terminal is non-TTY (piped output, CI), OR
 *   - {@link shouldEnterAltBuffer} vetoes the swap because we're inside
 *     tmux/Zellij (preserves multiplexer scrollback) or because the user
 *     set `WOTANN_TUI_ALT_SCREEN=never`.
 *
 * In the multiplexer-veto case we still register the exit handlers as
 * a no-op? No — we return early WITHOUT installing handlers, because
 * there is nothing to clean up. Callers that need a graceful-exit hook
 * for non-alt-buffer reasons should wire their own handler.
 */
export function enterAltBuffer(options: EnterAltBufferOptions = {}): boolean {
  const env = options.env ?? process.env;
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  if (state.active) return true;
  if (!isTTY) return false;

  // Layer 2 gate: even when the caller wants fullscreen, we honor the
  // codex-style tri-state + multiplexer detection. This is the wire
  // that prevents tmux/Zellij scrollback loss.
  const mode = resolveAlternateScreenMode(env);
  if (!shouldEnterAltBuffer(mode, env)) {
    // Single breadcrumb so the user understands why fullscreen looks
    // like inline mode. We pick stderr to keep stdout clean for the
    // Ink renderer that will start writing immediately after.
    stderr.write(
      `[wotann] alt-screen disabled (mode=${mode}, multiplexer detected or override); scrollback preserved. Set WOTANN_TUI_ALT_SCREEN=always to force.\n`,
    );
    return false;
  }

  stdout.write(ENTER_ALT_BUFFER);
  state.active = true;
  registerExitHandlers();
  return true;
}

/**
 * Test-only reset of the module-level singleton state. Production code
 * MUST NOT call this — the `installed`/`active` flags exist precisely
 * to be idempotent across the process lifetime. Tests need it because
 * vitest runs cases in a single Node process and the singleton would
 * otherwise leak state between cases (one test enters alt-buffer, the
 * next sees `active=true` and short-circuits).
 *
 * Underscore prefix makes the "do not use" intent obvious at call sites.
 */
export function _resetAltBufferStateForTests(): void {
  state.active = false;
  state.installed = false;
}

/**
 * Switch back to the main screen buffer. Idempotent.
 *
 * Always re-shows the cursor in case some upstream code hid it (Ink
 * does this during certain render passes).
 */
export function exitAltBuffer(): void {
  if (!state.active) return;
  if (!process.stdout.isTTY) {
    state.active = false;
    return;
  }
  process.stdout.write(EXIT_ALT_BUFFER);
  process.stdout.write(SHOW_CURSOR);
  state.active = false;
}

/**
 * Wire signal + crash handlers exactly once per process so a
 * terminated/crashed WOTANN always restores the main buffer. Without
 * this, a `kill -INT` on the daemon leaves the terminal stuck on the
 * alt-buffer Ink frame and the user has to `reset` to recover.
 */
function registerExitHandlers(): void {
  if (state.installed) return;
  state.installed = true;

  const onExit = () => {
    exitAltBuffer();
  };

  // Normal termination paths. We use { once: true } NOT to re-fire
  // exitAltBuffer if the same signal arrives twice during shutdown
  // (which would emit two cursor shows + two main-buffer toggles —
  // mostly harmless but noisy in tmux session logs).
  process.once("exit", onExit);
  process.once("SIGINT", () => {
    onExit();
    // Forward SIGINT to default handler so the process actually dies.
    // Without this, swallowing the signal here would leave WOTANN
    // running with its event loop empty.
    process.kill(process.pid, "SIGINT");
  });
  process.once("SIGTERM", () => {
    onExit();
    process.kill(process.pid, "SIGTERM");
  });
  // HIGH-6 audit fix: SIGHUP is a POSIX signal that Node does NOT emulate
  // on Windows. Registering the handler is a no-op at best, and
  // process.kill(pid, "SIGHUP") inside it would throw "Unknown signal" on
  // some Node versions. Skip the handler entirely on win32 — terminal-
  // detach semantics there go through job objects + Console events, not
  // SIGHUP. POSIX hosts still get the alt-buffer cleanup on hangup.
  if (process.platform !== "win32") {
    process.once("SIGHUP", () => {
      onExit();
      process.kill(process.pid, "SIGHUP");
    });
  }

  // Crash paths. We DON'T re-throw because Ink already prints the
  // error to stderr; our job here is just to make sure the terminal
  // is sane before the user sees it.
  process.once("uncaughtException", (err) => {
    onExit();
    process.stderr.write(`[wotann] uncaught exception: ${String(err)}\n`);
    process.exit(1);
  });
  process.once("unhandledRejection", (reason) => {
    onExit();
    process.stderr.write(`[wotann] unhandled rejection: ${String(reason)}\n`);
    process.exit(1);
  });
}
