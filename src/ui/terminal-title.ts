/**
 * Terminal title — OSC 0 / OSC 2 sequences for working-spinner glyphs.
 *
 * What this does:
 *   Push a string into the terminal's tab/title bar so users see "what
 *   WOTANN is doing" even when their terminal window is in the
 *   background. While a turn is running, prefix the title with a
 *   Braille spinner glyph that cycles 10 frames/sec — same UX Codex
 *   ships and the same pattern competitive CLI agents converged on.
 *
 * Escape-sequence reference:
 *   OSC 0  — `\x1b]0;<text>\x07`  — Sets BOTH window title AND icon name
 *   OSC 1  — `\x1b]1;<text>\x07`  — Icon name only
 *   OSC 2  — `\x1b]2;<text>\x07`  — Window title only
 *
 *   We use OSC 0 (the union form) because tmux/screen/iTerm/Kitty all
 *   honor it; OSC 2 is supported almost everywhere too but a handful of
 *   embedded terminals only listen to OSC 0. The `\x07` (BEL) terminator
 *   is the legacy form — `\x1b\\` (ST) is the modern equivalent but
 *   BEL has wider terminal support.
 *
 * Non-TTY safety:
 *   Every public function early-returns when `process.stdout.isTTY` is
 *   false (piped output, CI captures, child-process spawn). Writing
 *   escape sequences to a pipe would leak `\x1b]0;...` literal bytes
 *   into the captured stream — exactly the bug that makes CI test logs
 *   unreadable.
 *
 * Cleanup contract:
 *   `TerminalTitleSpinner.stop()` clears the title back to empty (an
 *   OSC 0 with no text). The terminal emulator then either falls back
 *   to its default ("zsh", "bash", "tmux 0:wotann*") or keeps the empty
 *   title — both are acceptable. We deliberately do NOT try to remember
 *   and restore the title that was set before WOTANN started, because
 *   there's no portable way to read the current title back out of the
 *   terminal across emulators.
 *
 * Why a class (not just functions):
 *   The spinner needs to own a setInterval handle + a frame counter,
 *   and start/stop need to be idempotent. A small class makes the
 *   lifecycle obvious and keeps the module free of singleton state
 *   (per QB#7 — per-session state, not module-global).
 */

/** OSC 0 sequence builder — internal to this module. */
const OSC_TITLE_PREFIX = "\x1b]0;";
const OSC_TITLE_TERMINATOR = "\x07";

/** Default Braille spinner — 10 frames at 10 fps gives a full cycle/sec. */
export const DEFAULT_SPINNER_FRAMES: readonly string[] = [
  "⠋", // ⠋
  "⠙", // ⠙
  "⠹", // ⠹
  "⠸", // ⠸
  "⠼", // ⠼
  "⠴", // ⠴
  "⠦", // ⠦
  "⠧", // ⠧
  "⠇", // ⠇
  "⠏", // ⠏
] as const;

/** Default cycling speed — 10 fps. Codex uses ~12; 10 reads as "calm". */
export const DEFAULT_SPINNER_FPS = 10;

/**
 * Optional injection seam — production callers leave these unset and
 * the module reads `process.stdout` / `process.stdout.isTTY`. Tests
 * inject a fake writer + force-on isTTY so the escape sequences are
 * observable without an actual TTY.
 */
export interface TerminalTitleOptions {
  readonly stdout?: { write: (chunk: string) => void };
  readonly isTTY?: boolean;
}

function resolveStdout(opts: TerminalTitleOptions | undefined): { write: (chunk: string) => void } {
  return opts?.stdout ?? process.stdout;
}

function resolveIsTTY(opts: TerminalTitleOptions | undefined): boolean {
  if (opts?.isTTY !== undefined) return opts.isTTY;
  return Boolean(process.stdout.isTTY);
}

/**
 * Set the terminal window/tab title. No-op in non-TTY environments
 * (CI, piped output) so escape bytes never leak into captured streams.
 *
 * Empty strings are valid — they clear the title to whatever default
 * the terminal emulator uses. {@link clearTerminalTitle} is just a
 * convenience wrapper around this with `""`.
 */
export function setTerminalTitle(text: string, options?: TerminalTitleOptions): void {
  if (!resolveIsTTY(options)) return;
  const stdout = resolveStdout(options);
  stdout.write(`${OSC_TITLE_PREFIX}${text}${OSC_TITLE_TERMINATOR}`);
}

/**
 * Clear the terminal title (OSC 0 with empty payload). Called on
 * spinner.stop() and on process exit to leave the terminal in a clean
 * state.
 */
export function clearTerminalTitle(options?: TerminalTitleOptions): void {
  setTerminalTitle("", options);
}

/**
 * Constructor args for {@link TerminalTitleSpinner}. `getTitle` is a
 * callback (not a string) so the spinner can render dynamic titles
 * like `WOTANN — <currentProject> — <currentModel>` where any of those
 * fields might change between ticks.
 */
export interface TerminalTitleSpinnerOptions {
  /** Returns the base title for THIS tick — spinner prepends a frame. */
  readonly getTitle: () => string;
  /** How many frames per second. Default {@link DEFAULT_SPINNER_FPS}. */
  readonly framesPerSecond?: number;
  /** Spinner frames. Default {@link DEFAULT_SPINNER_FRAMES} (Braille). */
  readonly frames?: readonly string[];
  /** Test-injection: stdout writer + TTY override. */
  readonly stdout?: { write: (chunk: string) => void };
  readonly isTTY?: boolean;
  /**
   * Test-injection: factory for the periodic ticker. Production uses
   * `setInterval`. Returning a `() => void` lets tests use a fake-timer
   * mechanism that doesn't actually schedule anything on the event loop.
   */
  readonly setInterval?: (callback: () => void, ms: number) => unknown;
  readonly clearInterval?: (handle: unknown) => void;
}

/**
 * Working-spinner cycle for the terminal title. Owns a setInterval
 * handle while running; start() + stop() are idempotent so callers
 * don't need to track "is it already running?" themselves.
 *
 * Typical wire (from App.tsx):
 *
 *   const spinner = new TerminalTitleSpinner({
 *     getTitle: () => `WOTANN — ${project} — ${model}`,
 *   });
 *   useEffect(() => {
 *     if (isStreaming) spinner.start();
 *     else spinner.stop();
 *   }, [isStreaming]);
 *   useEffect(() => () => spinner.stop(), []);  // unmount cleanup
 */
export class TerminalTitleSpinner {
  private readonly getTitle: () => string;
  private readonly frames: readonly string[];
  private readonly intervalMs: number;
  private readonly stdout: { write: (chunk: string) => void };
  private readonly isTTY: boolean;
  private readonly setIntervalFn: (callback: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;

  private frameIndex = 0;
  private handle: unknown = null;

  constructor(opts: TerminalTitleSpinnerOptions) {
    this.getTitle = opts.getTitle;
    this.frames = opts.frames && opts.frames.length > 0 ? opts.frames : DEFAULT_SPINNER_FRAMES;
    const fps =
      opts.framesPerSecond && opts.framesPerSecond > 0 ? opts.framesPerSecond : DEFAULT_SPINNER_FPS;
    this.intervalMs = Math.max(1, Math.round(1000 / fps));
    this.stdout = opts.stdout ?? process.stdout;
    this.isTTY = opts.isTTY ?? Boolean(process.stdout.isTTY);
    // Bind globalThis fallbacks so we keep working when the caller didn't
    // pass injection arguments. We don't pre-bind `setInterval` to a
    // ref-captured globalThis because Node returns Timer objects that
    // satisfy `unknown` cleanly.
    this.setIntervalFn =
      opts.setInterval ?? ((cb: () => void, ms: number) => setInterval(cb, ms) as unknown);
    this.clearIntervalFn =
      opts.clearInterval ??
      ((h: unknown) => {
        clearInterval(h as Parameters<typeof clearInterval>[0]);
      });
  }

  /**
   * Begin the spinner. Idempotent — calling twice is a no-op. The
   * first frame is written synchronously so callers see the title
   * change immediately (without waiting `intervalMs` for the first
   * tick).
   */
  start(): void {
    if (this.handle !== null) return;
    if (!this.isTTY) return;

    // Tick once synchronously so the title updates without the
    // initial intervalMs delay.
    this.tick();

    this.handle = this.setIntervalFn(() => {
      this.tick();
    }, this.intervalMs);
  }

  /**
   * Stop the spinner and clear the title. Idempotent — calling on a
   * non-started spinner is a no-op. We always clear the title (not just
   * tear down the interval) so a spinner that ran briefly doesn't leave
   * a stale frame in the tab bar.
   */
  stop(): void {
    if (this.handle !== null) {
      this.clearIntervalFn(this.handle);
      this.handle = null;
    }
    if (!this.isTTY) return;
    clearTerminalTitle({ stdout: this.stdout, isTTY: this.isTTY });
    this.frameIndex = 0;
  }

  /** True when the spinner is currently running. Exposed for tests. */
  isRunning(): boolean {
    return this.handle !== null;
  }

  private tick(): void {
    if (!this.isTTY) return;
    const frame = this.frames[this.frameIndex % this.frames.length] ?? "";
    this.frameIndex = (this.frameIndex + 1) % this.frames.length;
    const base = this.getTitle();
    const composed = base.length > 0 ? `${frame} ${base}` : frame;
    setTerminalTitle(composed, { stdout: this.stdout, isTTY: this.isTTY });
  }
}
