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
 *
 * Node 25 `_handle` exception (added 2026-05-28 — empirical evidence
 * from user diagnostic): on Node v25.x, the probe call throws
 *   "Cannot read properties of undefined (reading '_handle')"
 * because the libuv TTY binding (`this._handle`) isn't initialized at
 * probe time — Node 25 lazily binds it on first I/O. The same
 * `setRawMode` call AT INK'S RENDER COMMIT succeeds because by then
 * Ink has read from the stream and the binding is live. Treating
 * this specific error as "passes" (optimistic) lets the mount
 * proceed; the `mount-interactive-ink` Ink-throw backstop catches
 * any genuine failure at render time and writes the same actionable
 * guidance. False-positive cost: a runtime error message instead of
 * a guard refusal — same end UX. True-positive value: working TUI
 * under Node 25, which is the user's current default.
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
  } catch (e) {
    return isNode25HandleInitDefer(e);
  }
}

/**
 * Detect the Node 25+ "_handle is undefined at probe time" pattern.
 * Matches both the literal `_handle` reference and the broader libuv
 * binding init-order race that surfaces under the same wording. Kept
 * separate from `isRawModeCapable` so the rationale lives next to
 * the matcher and the same logic can drive `probeStdinDetail`.
 */
function isNode25HandleInitDefer(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.message.includes("_handle");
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
 *   1. controlling terminal (`/dev/tty`) if raw-capable — preferred.
 *   2. else `stdin` if it is raw-capable — fallback for CI / Windows /
 *      detached processes that have no controlling terminal.
 *   3. else `null` — caller MUST NOT mount the interactive Ink app
 *      (it would hang); print guidance + exit instead.
 *
 * Why /dev/tty FIRST (changed 2026-05-28 from stdin-first):
 * Under `npx wotann`, `npm exec`, `sudo`, and other launchers, the
 * subprocess's `process.stdin` can pass the static shape check
 * (`isTTY === true`, `setRawMode` is a function) yet behave oddly
 * when Ink actually drives it — the probe's no-op `setRawMode(false)`
 * succeeds while Ink's `setRawMode(true)` then fails, the stream is in
 * flowing mode because some boot import attached a `data` listener,
 * the launcher transformed the descriptor, etc. The controlling
 * terminal is the canonical "user's keyboard" source and is
 * unaffected by any of that — the same pattern `less`, `vim`, `sudo`,
 * and `git rebase -i` use for stdin-needs-tty scenarios. The fallback
 * to `stdin` covers the no-`/dev/tty` cases (CI containers, Windows
 * without a console, detached processes).
 *
 * Never throws.
 */
export function resolveInteractiveStdin(
  stdin: unknown = process.stdin,
  opts: ResolveStdinOptions = {},
): NodeJS.ReadStream | null {
  const open = opts.openControllingTty ?? defaultOpenControllingTty;
  let tty: NodeJS.ReadStream | null = null;
  try {
    tty = open();
  } catch {
    tty = null;
  }
  if (tty !== null && isRawModeCapable(tty)) return tty;
  if (isRawModeCapable(stdin)) return stdin as NodeJS.ReadStream;
  return null;
}

/**
 * Structured per-step diagnosis of why the resolver did or did not return
 * a raw-capable stream. The shape mirrors the steps of
 * `resolveInteractiveStdin` so a "guard refused under a raw-capable
 * terminal" report carries enough evidence to identify which step failed
 * without shipping a custom diagnostic build.
 */
export interface StdinDiagnosis {
  /** Whatever `stdin.isTTY` returned (true/false/undefined/etc.). */
  readonly stdinIsTTY: unknown;
  /** Whether `stdin.setRawMode` is a function (not whether it works). */
  readonly stdinHasSetRawMode: boolean;
  /** "ok" if the probe call succeeded, "missing" if no setRawMode, else the error message. */
  readonly stdinProbeResult: string;
  /** "ok", "not-attempted", "returned null", or the open error message. */
  readonly ttyOpenResult: string;
  /** Whatever the opened /dev/tty stream's `isTTY` returned, when applicable. */
  readonly ttyIsTTY?: unknown;
  /** Whether the opened /dev/tty stream has a `setRawMode` function. */
  readonly ttyHasSetRawMode?: boolean;
  /** "ok", "missing", or the error message — only set when /dev/tty open succeeded. */
  readonly ttyProbeResult?: string;
}

/**
 * Same observation pattern as `isRawModeCapable` but captures the
 * probe outcome instead of collapsing to true/false. Pure, never throws.
 */
function probeStdinDetail(stream: unknown): {
  readonly isTTY: unknown;
  readonly hasSetRawMode: boolean;
  readonly probeResult: string;
} {
  if (stream === null || typeof stream !== "object") {
    return { isTTY: stream, hasSetRawMode: false, probeResult: "missing" };
  }
  const s = stream as RawModeStream;
  const hasSetRawMode = typeof s.setRawMode === "function";
  if (s.isTTY !== true || !hasSetRawMode) {
    return {
      isTTY: s.isTTY,
      hasSetRawMode,
      probeResult: hasSetRawMode ? "skipped (isTTY!=true)" : "missing",
    };
  }
  try {
    const setRawMode = s.setRawMode as (mode: boolean) => unknown;
    const currentIsRaw = s.isRaw === true;
    setRawMode(currentIsRaw);
    return { isTTY: true, hasSetRawMode: true, probeResult: "ok" };
  } catch (e) {
    return {
      isTTY: true,
      hasSetRawMode: true,
      probeResult: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Records the full state of BOTH potential input sources — /dev/tty
 * (the preferred source after the 2026-05-28 reorder) and `stdin`
 * (the fallback). Always walks both regardless of whether the
 * resolver would have short-circuited, because the diagnostic is most
 * useful when something looks wrong with one source: the user / next
 * agent gets the full picture, not "stdin worked, didn't look at tty".
 *
 * Never throws.
 */
export function diagnoseStdin(
  stdin: unknown = process.stdin,
  opts: ResolveStdinOptions = {},
): StdinDiagnosis {
  const open = opts.openControllingTty ?? defaultOpenControllingTty;
  let tty: NodeJS.ReadStream | null = null;
  let ttyOpenResult: string;
  try {
    tty = open();
    ttyOpenResult = tty === null ? "returned null" : "ok";
  } catch (e) {
    ttyOpenResult = e instanceof Error ? e.message : String(e);
  }
  const stdinProbe = probeStdinDetail(stdin);
  if (tty === null) {
    return {
      stdinIsTTY: stdinProbe.isTTY,
      stdinHasSetRawMode: stdinProbe.hasSetRawMode,
      stdinProbeResult: stdinProbe.probeResult,
      ttyOpenResult,
    };
  }
  const ttyProbe = probeStdinDetail(tty);
  return {
    stdinIsTTY: stdinProbe.isTTY,
    stdinHasSetRawMode: stdinProbe.hasSetRawMode,
    stdinProbeResult: stdinProbe.probeResult,
    ttyOpenResult,
    ttyIsTTY: ttyProbe.isTTY,
    ttyHasSetRawMode: ttyProbe.hasSetRawMode,
    ttyProbeResult: ttyProbe.probeResult,
  };
}

/**
 * Format a `StdinDiagnosis` as a short multi-line human-readable block
 * suitable for stderr. Compact (~4 lines) so it doesn't dominate the
 * refusal output but carries every piece of evidence needed to
 * identify which step failed.
 */
export function formatStdinDiagnosis(d: StdinDiagnosis): string {
  const lines: string[] = [
    "  Diagnostic:",
    `    stdin: isTTY=${String(d.stdinIsTTY)} setRawMode=${d.stdinHasSetRawMode ? "yes" : "no"} probe=${d.stdinProbeResult}`,
    `    /dev/tty: open=${d.ttyOpenResult}`,
  ];
  if (d.ttyProbeResult !== undefined) {
    lines.push(
      `      isTTY=${String(d.ttyIsTTY)} setRawMode=${d.ttyHasSetRawMode ? "yes" : "no"} probe=${d.ttyProbeResult}`,
    );
  }
  return lines.join("\n") + "\n";
}
