/**
 * Tests for src/ui/terminal-title.ts — OSC 0 title sequences + working
 * spinner cycle that ships with TUI revamp item #4.
 *
 * Coverage matrix:
 *   - setTerminalTitle writes a correctly-framed OSC 0 sequence to the
 *     injected writer (BEL-terminated, prefix `\x1b]0;`).
 *   - clearTerminalTitle emits an empty-payload OSC 0 sequence.
 *   - Non-TTY environment is a hard no-op — NO escape bytes leak to the
 *     writer regardless of the call's payload.
 *   - TerminalTitleSpinner cycles through its frames on each tick: the
 *     first frame appears synchronously on start(), then each scheduled
 *     callback advances the index.
 *   - start() is idempotent — calling twice does not double-schedule.
 *   - stop() clears the interval AND writes an empty title (so a stale
 *     frame doesn't linger in the user's tab bar).
 *   - framesPerSecond is honored — we read back the ms value the spinner
 *     passes to its setInterval and confirm 1000 / fps rounding.
 *   - Custom frames replace the Braille default — the test passes a
 *     two-frame array and confirms only those frames cycle.
 *   - getTitle callback is invoked on every tick (not just once at
 *     start) so the title can change mid-stream when e.g. the model
 *     switches or the project name updates.
 *
 * Test isolation: we never touch real process.stdout / process.env. The
 * spinner takes an injected `setInterval` factory so the tests can run
 * the tick callback synchronously without leaking real timers into the
 * vitest pool.
 */

import { describe, it, expect } from "vitest";
import {
  setTerminalTitle,
  clearTerminalTitle,
  TerminalTitleSpinner,
  DEFAULT_SPINNER_FRAMES,
  DEFAULT_SPINNER_FPS,
} from "../../src/ui/terminal-title.js";

const OSC_PREFIX = "\x1b]0;";
const OSC_TERMINATOR = "\x07";

interface FakeWriter {
  readonly write: (chunk: string) => void;
  readonly chunks: string[];
}

function makeWriter(): FakeWriter {
  const chunks: string[] = [];
  return {
    write(chunk: string) {
      chunks.push(chunk);
    },
    chunks,
  };
}

/**
 * Build a fake `setInterval` factory that returns the callback so tests
 * can advance the spinner one tick at a time. Returns a tuple of:
 *   - factory function suitable for `setInterval` injection
 *   - captured ms value from the latest call (number | null)
 *   - manual trigger that invokes the captured callback once
 */
interface FakeInterval {
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
  readonly tick: () => void;
  readonly callCount: () => number;
  readonly lastMs: () => number | null;
  readonly cleared: () => boolean;
}

function makeFakeInterval(): FakeInterval {
  let captured: { cb: () => void; ms: number } | null = null;
  let cleared = false;
  let calls = 0;
  return {
    setInterval(cb: () => void, ms: number) {
      calls += 1;
      captured = { cb, ms };
      cleared = false;
      return { fake: true } as unknown;
    },
    clearInterval(_handle: unknown) {
      cleared = true;
    },
    tick() {
      captured?.cb();
    },
    callCount() {
      return calls;
    },
    lastMs() {
      return captured?.ms ?? null;
    },
    cleared() {
      return cleared;
    },
  };
}

describe("setTerminalTitle", () => {
  it("writes a correctly framed OSC 0 sequence to the injected writer", () => {
    const writer = makeWriter();
    setTerminalTitle("WOTANN — myproject — sonnet-4.5", {
      stdout: writer,
      isTTY: true,
    });
    expect(writer.chunks).toHaveLength(1);
    expect(writer.chunks[0]).toBe(
      `${OSC_PREFIX}WOTANN — myproject — sonnet-4.5${OSC_TERMINATOR}`,
    );
  });

  it("is a no-op when the environment is non-TTY", () => {
    const writer = makeWriter();
    setTerminalTitle("anything", { stdout: writer, isTTY: false });
    expect(writer.chunks).toHaveLength(0);
  });
});

describe("clearTerminalTitle", () => {
  it("emits an empty-payload OSC 0 sequence", () => {
    const writer = makeWriter();
    clearTerminalTitle({ stdout: writer, isTTY: true });
    expect(writer.chunks).toHaveLength(1);
    expect(writer.chunks[0]).toBe(`${OSC_PREFIX}${OSC_TERMINATOR}`);
  });

  it("is a no-op in non-TTY environments", () => {
    const writer = makeWriter();
    clearTerminalTitle({ stdout: writer, isTTY: false });
    expect(writer.chunks).toHaveLength(0);
  });
});

describe("TerminalTitleSpinner", () => {
  it("cycles through frames on start() + subsequent ticks", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const spinner = new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });

    spinner.start();
    // First frame is written synchronously on start().
    expect(writer.chunks).toHaveLength(1);
    expect(writer.chunks[0]).toBe(
      `${OSC_PREFIX}${DEFAULT_SPINNER_FRAMES[0]} WOTANN${OSC_TERMINATOR}`,
    );

    timers.tick(); // advance to frame 1
    expect(writer.chunks).toHaveLength(2);
    expect(writer.chunks[1]).toBe(
      `${OSC_PREFIX}${DEFAULT_SPINNER_FRAMES[1]} WOTANN${OSC_TERMINATOR}`,
    );

    timers.tick(); // advance to frame 2
    expect(writer.chunks[2]).toBe(
      `${OSC_PREFIX}${DEFAULT_SPINNER_FRAMES[2]} WOTANN${OSC_TERMINATOR}`,
    );

    spinner.stop();
  });

  it("stops cleanly — clears interval AND emits an empty title", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const spinner = new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });

    spinner.start();
    expect(spinner.isRunning()).toBe(true);
    expect(timers.cleared()).toBe(false);

    spinner.stop();
    expect(spinner.isRunning()).toBe(false);
    expect(timers.cleared()).toBe(true);
    // Last write must be the empty-title clear.
    const last = writer.chunks[writer.chunks.length - 1]!;
    expect(last).toBe(`${OSC_PREFIX}${OSC_TERMINATOR}`);
  });

  it("honors framesPerSecond — passes 1000/fps to setInterval", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      framesPerSecond: 5,
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    }).start();
    expect(timers.lastMs()).toBe(200); // 1000 / 5

    // Default fps falls back to DEFAULT_SPINNER_FPS.
    const timers2 = makeFakeInterval();
    new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      stdout: writer,
      isTTY: true,
      setInterval: timers2.setInterval,
      clearInterval: timers2.clearInterval,
    }).start();
    expect(timers2.lastMs()).toBe(Math.round(1000 / DEFAULT_SPINNER_FPS));
  });

  it("is a no-op in non-TTY environments (no scheduled interval)", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const spinner = new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      stdout: writer,
      isTTY: false,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });
    spinner.start();
    expect(timers.callCount()).toBe(0);
    expect(writer.chunks).toHaveLength(0);
    expect(spinner.isRunning()).toBe(false);
  });

  it("respects custom frames passed via constructor", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const spinner = new TerminalTitleSpinner({
      getTitle: () => "X",
      frames: ["◐", "◓"],
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });

    spinner.start(); // frame 0 = ◐
    timers.tick(); // frame 1 = ◓
    timers.tick(); // wraps to frame 0 = ◐

    expect(writer.chunks[0]).toBe(`${OSC_PREFIX}◐ X${OSC_TERMINATOR}`);
    expect(writer.chunks[1]).toBe(`${OSC_PREFIX}◓ X${OSC_TERMINATOR}`);
    expect(writer.chunks[2]).toBe(`${OSC_PREFIX}◐ X${OSC_TERMINATOR}`);

    spinner.stop();
  });

  it("invokes getTitle on every tick (so titles can change mid-stream)", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const titles = ["one", "two", "three"];
    let i = 0;
    const spinner = new TerminalTitleSpinner({
      getTitle: () => titles[i++ % titles.length]!,
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });

    spinner.start(); // tick 0 - "one"
    timers.tick(); // tick 1 - "two"
    timers.tick(); // tick 2 - "three"

    expect(writer.chunks[0]).toContain("one");
    expect(writer.chunks[1]).toContain("two");
    expect(writer.chunks[2]).toContain("three");

    spinner.stop();
  });

  it("start() is idempotent — second call does not double-schedule", () => {
    const writer = makeWriter();
    const timers = makeFakeInterval();
    const spinner = new TerminalTitleSpinner({
      getTitle: () => "WOTANN",
      stdout: writer,
      isTTY: true,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });

    spinner.start();
    spinner.start();
    expect(timers.callCount()).toBe(1);

    spinner.stop();
  });
});
