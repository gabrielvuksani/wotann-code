/**
 * raw-mode-guard — P0 fix for "npx wotann just hangs".
 *
 * Ink's `useInput()` requires `process.stdin` to support raw mode
 * (`stdin.isTTY === true` AND `typeof stdin.setRawMode === "function"`).
 * Under `npx wotann`, certain shells/pipes, and CI, stdin is NOT
 * raw-capable → Ink throws "Raw mode is not supported on the current
 * process.stdin" and the app error-render-loops forever (reproduced:
 * the full TUI paints, then loops on the raw-mode error). index.ts
 * mounted AppV3 unconditionally, so this was unguarded.
 *
 * The guard: if process.stdin is raw-capable, use it. Else try to open
 * the controlling terminal /dev/tty as the input stream (the canonical
 * Node fix — keyboard still works even when stdin is piped). Only if
 * neither is available do we refuse (caller prints guidance + exits
 * instead of hanging).
 */

import { describe, expect, it } from "vitest";
import {
  isRawModeCapable,
  resolveInteractiveStdin,
} from "../../src/ui/raw-mode-guard.js";

function fakeStream(isTTY: unknown, hasSetRawMode: boolean): unknown {
  const s: Record<string, unknown> = { isTTY };
  if (hasSetRawMode) s["setRawMode"] = () => undefined;
  return s;
}

/**
 * Stream whose `setRawMode` throws on invocation — models the "pitch-
 * black screen" failure on certain npx/terminal combinations where
 * `setRawMode` exists as a function but throws when actually called.
 * The 2026-05-23 P0 hardening added a probe so this case is detected
 * BEFORE Ink mounts into an alt-buffer it can never paint.
 */
function fakeThrowingStream(isTTY: unknown = true): unknown {
  return {
    isTTY,
    setRawMode(): never {
      throw new Error("Raw mode is not supported on the current process.stdin");
    },
  };
}

describe("isRawModeCapable", () => {
  it("true only for a TTY stream with a setRawMode function", () => {
    expect(isRawModeCapable(fakeStream(true, true) as never)).toBe(true);
  });
  it("false when isTTY is not true", () => {
    expect(isRawModeCapable(fakeStream(false, true) as never)).toBe(false);
    expect(isRawModeCapable(fakeStream(undefined, true) as never)).toBe(false);
  });
  it("false when setRawMode is missing", () => {
    expect(isRawModeCapable(fakeStream(true, false) as never)).toBe(false);
  });
  it("never throws on null/garbage", () => {
    expect(isRawModeCapable(null as never)).toBe(false);
    expect(isRawModeCapable(undefined as never)).toBe(false);
    expect(isRawModeCapable(42 as never)).toBe(false);
  });
  it("false when setRawMode exists but throws on invocation (P0 pitch-black probe)", () => {
    expect(isRawModeCapable(fakeThrowingStream() as never)).toBe(false);
  });
  it("probe preserves current raw state on streams that work", () => {
    const calls: boolean[] = [];
    const s = {
      isTTY: true,
      isRaw: true,
      setRawMode(mode: boolean) {
        calls.push(mode);
        return s;
      },
    };
    expect(isRawModeCapable(s as never)).toBe(true);
    expect(calls).toEqual([true]); // probe called with current isRaw=true
  });
  it("probe defaults to setRawMode(false) when isRaw is unset", () => {
    const calls: boolean[] = [];
    const s = {
      isTTY: true,
      setRawMode(mode: boolean) {
        calls.push(mode);
        return s;
      },
    };
    expect(isRawModeCapable(s as never)).toBe(true);
    expect(calls).toEqual([false]); // probe called with default false
  });
});

describe("resolveInteractiveStdin", () => {
  it("returns the given stdin unchanged when it is already raw-capable", () => {
    const good = fakeStream(true, true);
    expect(resolveInteractiveStdin(good as never)).toBe(good);
  });

  it("returns null (no hang) when stdin is not raw-capable AND /dev/tty open is forced to fail", () => {
    const bad = fakeStream(false, false);
    const r = resolveInteractiveStdin(bad as never, {
      openControllingTty: () => null,
    });
    expect(r).toBeNull();
  });

  it("falls back to a raw-capable /dev/tty stream when stdin is degraded", () => {
    const bad = fakeStream(false, false);
    const tty = fakeStream(true, true);
    const r = resolveInteractiveStdin(bad as never, {
      openControllingTty: () => tty as never,
    });
    expect(r).toBe(tty);
  });

  it("returns null if the /dev/tty opener throws (never propagates)", () => {
    const bad = fakeStream(false, false);
    const r = resolveInteractiveStdin(bad as never, {
      openControllingTty: () => {
        throw new Error("ENXIO");
      },
    });
    expect(r).toBeNull();
  });

  it("ignores a /dev/tty stream that is itself not raw-capable", () => {
    const bad = fakeStream(false, false);
    const notRaw = fakeStream(true, false);
    const r = resolveInteractiveStdin(bad as never, {
      openControllingTty: () => notRaw as never,
    });
    expect(r).toBeNull();
  });
});
