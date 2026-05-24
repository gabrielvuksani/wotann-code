/**
 * raw-mode-guard — guarantee Ink gets a raw-mode-capable input stream.
 *
 * Ink's `useInput()` calls `stdin.setRawMode(true)`. It only works when
 * the input stream is a TTY with a `setRawMode` function. Under
 * `npx wotann`, piped stdin, some shells, and CI, `process.stdin` is
 * NOT raw-capable — Ink throws "Raw mode is not supported on the
 * current process.stdin" and the app error-render-loops forever (the
 * reported "npx wotann just hangs"): the TUI paints once, then spins
 * on the raw-mode error.
 *
 * Fix: if `process.stdin` is raw-capable, use it. Otherwise open the
 * controlling terminal (`/dev/tty`) as the input stream — the keyboard
 * still works even when stdin is piped/degraded (the canonical Node
 * pattern). Only when neither is available do we return `null` so the
 * caller can print actionable guidance and exit cleanly INSTEAD of
 * mounting Ink to a void and hanging.
 */

import { openSync } from "node:fs";
import { ReadStream } from "node:tty";

export interface RawModeStream {
  readonly isTTY?: unknown;
  readonly isRaw?: unknown;
  setRawMode?: unknown;
}

/**
 * True iff `stream` is a TTY that exposes a `setRawMode` function AND
 * that function works when invoked — exactly Ink's runtime precondition
 * for `useInput()`. Never throws.
 *
 * The shape check (`isTTY === true` + `typeof setRawMode === "function"`)
 * caught one silent-failure class — degraded stdin — but missed a
 * second one: some `npx`/terminal combinations expose `setRawMode` as
 * a function that THROWS the moment Ink invokes it during the first
 * `useInput` hook. The property-only check passed, Ink mounted into
 * an alt-buffer, Ink's reconciler error-looped on the rejected raw
 * mode call, and the user saw the reported "pitch-black screen, TUI
 * never paints" symptom. The probe below catches that case: call
 * `setRawMode` with the CURRENT raw-state (idempotent — terminal
 * state is preserved when it works) inside a try/catch. If it throws
 * here, the resolver falls through to `/dev/tty` or refuses cleanly
 * instead of mounting Ink into the silent loop.
 */
export function isRawModeCapable(stream: unknown): boolean {
  if (stream === null || typeof stream !== "object") return false;
  const s = stream as RawModeStream;
  if (s.isTTY !== true || typeof s.setRawMode !== "function") return false;
  try {
    const setRawMode = s.setRawMode as (mode: boolean) => unknown;
    const currentIsRaw = s.isRaw === true;
    setRawMode(currentIsRaw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Open the controlling terminal as a raw-capable input stream, or
 * `null` if there is none (Windows without a console, detached
 * process, CI). Isolated + injectable so the resolver is unit-testable
 * without a real /dev/tty.
 */
function defaultOpenControllingTty(): NodeJS.ReadStream | null {
  if (process.platform === "win32") return null;
  try {
    const fd = openSync("/dev/tty", "r");
    const stream = new ReadStream(fd);
    return stream as unknown as NodeJS.ReadStream;
  } catch {
    return null;
  }
}

export interface ResolveStdinOptions {
  /** Override for tests / platforms — open the controlling terminal. */
  readonly openControllingTty?: () => NodeJS.ReadStream | null;
}

/**
 * Resolve an input stream Ink can drive `useInput()` with:
 *   1. `stdin` itself if it is already raw-capable.
 *   2. else the controlling terminal (`/dev/tty`) if raw-capable.
 *   3. else `null` — caller MUST NOT mount the interactive Ink app
 *      (it would hang); print guidance + exit instead.
 * Never throws.
 */
export function resolveInteractiveStdin(
  stdin: unknown = process.stdin,
  opts: ResolveStdinOptions = {},
): NodeJS.ReadStream | null {
  if (isRawModeCapable(stdin)) return stdin as NodeJS.ReadStream;
  const open = opts.openControllingTty ?? defaultOpenControllingTty;
  let tty: NodeJS.ReadStream | null = null;
  try {
    tty = open();
  } catch {
    return null;
  }
  return isRawModeCapable(tty) ? tty : null;
}
