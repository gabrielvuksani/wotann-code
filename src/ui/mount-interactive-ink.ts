/**
 * mount-interactive-ink — the ONE guarded gate every interactive Ink
 * mount must pass through.
 *
 * "npx wotann just hangs" root cause: the raw-mode guard was wired into
 * only ONE of four interactive Ink `render()` sites (bare AppV3 at
 * index.ts:359). A first-run user with no providers reaches
 * `runOnboardingWizard()` FIRST — which mounted Ink with no guard —
 * so Ink's internal ctrl-c `useInput` called `process.stdin.setRawMode`
 * on a degraded `npx`/pipe stdin, threw "Raw mode is not supported on
 * the current process.stdin", and the reconciler re-mounted → threw
 * again → infinite error-render-loop → the process never exits.
 *
 * Centralizing here means: (1) viewport repair (Ink reads
 * `stdout.columns` directly — undefined under npx collapses the root
 * box to width 0), (2) raw-mode-capable stdin resolution (real stdin →
 * `/dev/tty` → none), (3) refuse CLEANLY with actionable guidance
 * instead of mounting Ink into a hang, then (4) Ink render with the
 * resolved stream. Every interactive mount routes through this so the
 * bug class cannot silently regress when a new mount is added.
 */

import type { ReactElement } from "react";
import type { Instance } from "ink";
import { ensureRenderableViewport } from "./viewport-guard.js";
import {
  resolveInteractiveStdin,
  diagnoseStdin,
  formatStdinDiagnosis,
  type StdinDiagnosis,
} from "./raw-mode-guard.js";

/** Actionable guidance when there is no raw-mode-capable terminal. */
export const DEFAULT_REFUSAL_MESSAGE =
  "[wotann] No raw-mode-capable terminal available for the interactive TUI.\n" +
  "  stdin is piped or the launcher degraded the TTY (some `npx`\n" +
  "  wrappers do this). Options:\n" +
  "    • run `wotann` directly in a terminal (not piped)\n" +
  "    • `npm i -g wotann` then run `wotann`\n" +
  '    • non-interactive: `wotann -p "your prompt"`\n';

type InkRender = (el: ReactElement, opts?: { stdin?: NodeJS.ReadStream }) => Instance;

export interface MountInteractiveOptions {
  /** Override stdin resolution (tests / platforms). */
  readonly resolveStdin?: () => NodeJS.ReadStream | null;
  /** Override Ink's `render` (tests). Default: dynamic `import("ink")`. */
  readonly inkRender?: InkRender;
  /** Override the pre-mount viewport repair (tests). */
  readonly ensureViewport?: (stream: unknown) => unknown;
  /** Sink for the refusal guidance. Default: `process.stderr`. */
  readonly stderr?: { write(s: string): unknown };
  /** Replace the default refusal guidance text. */
  readonly refusalMessage?: string;
  /**
   * Fires AFTER stdin resolution succeeds and BEFORE Ink's `render`
   * commits its first frame. Lets the caller enter the alt-buffer
   * ONLY when we're committed to mounting — avoiding the
   * "enter-alt-buffer, write refusal in alt-buffer, exit-alt-buffer,
   * refusal swallowed" bug fixed in v0.5.89 (user-reported regression
   * in v0.5.88 where `npx wotann` exited silently because the
   * diagnostic was lost in the alt-buffer tear-down).
   *
   * When the guard refuses or Ink throws, this callback DOES NOT fire,
   * so any caller-side side effects (alt-buffer entry) are skipped and
   * the stderr diagnostic stays visible in the main buffer.
   */
  readonly onResolved?: () => void;
  /**
   * Override the stdin diagnostic walker (tests). Default: the real
   * `diagnoseStdin` from raw-mode-guard. The diagnosis is appended to
   * the DEFAULT refusal message — when a `refusalMessage` is provided
   * explicitly, the diagnosis is NOT appended (preserve strict-equality
   * test contracts and let callers control the full output).
   */
  readonly diagnoseStdinFn?: () => StdinDiagnosis;
}

export interface MountInteractiveResult {
  /**
   * The live Ink instance, or `null` when we refused to mount because
   * no raw-mode-capable terminal is available. Callers that need the
   * instance (e.g. `waitUntilExit()`) MUST handle `null` by skipping
   * the interactive flow — never mount Ink anyway (that is the hang).
   */
  readonly instance: Instance | null;
  /** True iff we declined to mount (degraded stdin); guidance was written. */
  readonly refused: boolean;
}

/**
 * Guard + mount an interactive Ink element. Never throws for the
 * degraded-terminal case — it returns `{ instance: null, refused: true }`
 * after writing actionable guidance, so the caller exits cleanly
 * instead of hanging.
 *
 * Ink-render-throws backstop (added 2026-05-23, npx pitch-black fix):
 * even with the raw-mode-guard probe in front, Ink's reconciler can
 * still throw during its first `useInput` commit on terminal combos
 * where `setRawMode` exists, passes the probe, then fails on the
 * *specific* `(true)` call Ink makes. Catching here and returning
 * `refused: true` lets the caller exit the alt-buffer + show the
 * user the actual failure instead of a frozen black screen.
 */
export async function mountInteractiveInk(
  element: ReactElement,
  opts: MountInteractiveOptions = {},
): Promise<MountInteractiveResult> {
  const ensureViewport = opts.ensureViewport ?? ensureRenderableViewport;
  // Ink reads geometry off BOTH streams; repair before anything reads them.
  ensureViewport(process.stdout);
  ensureViewport(process.stderr);

  const resolve = opts.resolveStdin ?? resolveInteractiveStdin;
  const inputStdin = resolve();
  if (inputStdin === null) {
    const sink = opts.stderr ?? process.stderr;
    if (opts.refusalMessage !== undefined) {
      // Caller provided a full custom message — write it verbatim, no
      // diagnosis appended (preserves strict-equality test contracts).
      sink.write(opts.refusalMessage);
    } else {
      sink.write(DEFAULT_REFUSAL_MESSAGE);
      // Append a per-step diagnosis so the user sees WHY the guard
      // refused (which step failed and what it observed). Future bug
      // reports include the evidence automatically.
      try {
        const diagnose = opts.diagnoseStdinFn ?? diagnoseStdin;
        sink.write(formatStdinDiagnosis(diagnose()));
      } catch {
        // Diagnostic must never block the refusal — swallow.
      }
    }
    return { instance: null, refused: true };
  }

  const inkRender: InkRender = opts.inkRender ?? (await import("ink")).render;
  // We are committed to mounting — fire the caller's pre-mount hook so
  // it can enter alt-buffer (or any other render-time setup) NOW, after
  // the guard passed and before Ink's first frame paints.
  opts.onResolved?.();
  try {
    const instance = inkRender(element, { stdin: inputStdin });
    return { instance, refused: false };
  } catch (error) {
    const sink = opts.stderr ?? process.stderr;
    const message = error instanceof Error ? error.message : String(error);
    sink.write(
      `[wotann] Interactive TUI failed to mount: ${message}\n` +
        "  This usually means the terminal accepted setRawMode but Ink's\n" +
        "  first input commit threw under this launcher. Options:\n" +
        "    • `npm i -g wotann` then run `wotann` in a fresh terminal\n" +
        '    • non-interactive: `wotann -p "your prompt"`\n',
    );
    return { instance: null, refused: true };
  }
}
