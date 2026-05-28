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
 * Walks the same `resolveInteractiveStdin` steps and records what each
 * one saw. Use this when the resolver returns `null` to print a
 * self-explanatory refusal — future bug reports will include the
 * diagnosis automatically instead of just "guard refused, why?".
 */
export function diagnoseStdin(
  stdin: unknown = process.stdin,
  opts: ResolveStdinOptions = {},
): StdinDiagnosis {
  const stdinProbe = probeStdinDetail(stdin);
  if (stdinProbe.probeResult === "ok") {
    return {
      stdinIsTTY: stdinProbe.isTTY,
      stdinHasSetRawMode: stdinProbe.hasSetRawMode,
      stdinProbeResult: stdinProbe.probeResult,
      ttyOpenResult: "not-attempted",
    };
  }
  const open = opts.openControllingTty ?? defaultOpenControllingTty;
  let tty: NodeJS.ReadStream | null = null;
  let ttyOpenResult: string;
  try {
    tty = open();
    ttyOpenResult = tty === null ? "returned null" : "ok";
  } catch (e) {
    ttyOpenResult = e instanceof Error ? e.message : String(e);
  }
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
