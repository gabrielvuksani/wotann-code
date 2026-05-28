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
  diagnoseStdin,
  formatStdinDiagnosis,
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

  // Node 25 `_handle` init-defer (added 2026-05-28): empirical user
  // report — under Node v25.x, the probe throws
  //   "Cannot read properties of undefined (reading '_handle')"
  // because libuv's TTY binding isn't initialized at probe time, even
  // though Ink's later setRawMode call at render time succeeds.
  // Treat this specific failure as "passes" so the mount proceeds;
  // mount-interactive-ink's Ink-throw backstop covers the residual
  // case where the same error fires at render time.
  it("treats _handle init-defer probe error as raw-capable (Node 25 workaround)", () => {
    const handleErrorStream = {
      isTTY: true,
      setRawMode(): never {
        throw new Error("Cannot read properties of undefined (reading '_handle')");
      },
    };
    expect(isRawModeCapable(handleErrorStream as never)).toBe(true);
  });

  it("does NOT treat unrelated Error.message as raw-capable", () => {
    const otherErrorStream = {
      isTTY: true,
      setRawMode(): never {
        throw new Error("EIO: i/o error");
      },
    };
    expect(isRawModeCapable(otherErrorStream as never)).toBe(false);
  });
});

describe("resolveInteractiveStdin", () => {
  // Reorder 2026-05-28: /dev/tty is now PRIMARY, stdin is fallback.
  // Rationale: under npx/sudo/etc., stdin can pass the static shape
  // check but still confuse Ink at render time. /dev/tty is unaffected.

  it("prefers /dev/tty over stdin even when both are raw-capable", () => {
    const stdinStream = fakeStream(true, true);
    const ttyStream = fakeStream(true, true);
    const r = resolveInteractiveStdin(stdinStream as never, {
      openControllingTty: () => ttyStream as never,
    });
    expect(r).toBe(ttyStream);
    expect(r).not.toBe(stdinStream);
  });

  it("falls back to stdin when /dev/tty open returns null", () => {
    const stdinStream = fakeStream(true, true);
    const r = resolveInteractiveStdin(stdinStream as never, {
      openControllingTty: () => null,
    });
    expect(r).toBe(stdinStream);
  });

  it("falls back to stdin when /dev/tty open throws (never propagates)", () => {
    const stdinStream = fakeStream(true, true);
    const r = resolveInteractiveStdin(stdinStream as never, {
      openControllingTty: () => {
        throw new Error("ENXIO");
      },
    });
    expect(r).toBe(stdinStream);
  });

  it("falls back to stdin when the opened /dev/tty stream is not raw-capable", () => {
    const stdinStream = fakeStream(true, true);
    const notRaw = fakeStream(true, false);
    const r = resolveInteractiveStdin(stdinStream as never, {
      openControllingTty: () => notRaw as never,
    });
    expect(r).toBe(stdinStream);
  });

  it("returns null when /dev/tty is unreachable AND stdin is also not raw-capable", () => {
    const r = resolveInteractiveStdin(fakeStream(false, false) as never, {
      openControllingTty: () => null,
    });
    expect(r).toBeNull();
  });

  it("returns null when /dev/tty throws AND stdin is not raw-capable", () => {
    const r = resolveInteractiveStdin(fakeStream(false, false) as never, {
      openControllingTty: () => {
        throw new Error("ENXIO");
      },
    });
    expect(r).toBeNull();
  });

  it("uses /dev/tty when stdin is degraded but /dev/tty works (the core npx fix)", () => {
    const ttyStream = fakeStream(true, true);
    const r = resolveInteractiveStdin(fakeStream(false, false) as never, {
      openControllingTty: () => ttyStream as never,
    });
    expect(r).toBe(ttyStream);
  });
});

describe("diagnoseStdin", () => {
  // After the 2026-05-28 reorder + always-walk-both refactor, diagnose
  // always reports both stdin AND /dev/tty state — informative even
  // when one source short-circuits. The format function elides the
  // /dev/tty detail lines when /dev/tty was unreachable.

  it("walks both sources when both succeed (always-walk-both)", () => {
    const d = diagnoseStdin(fakeStream(true, true) as never, {
      openControllingTty: () => fakeStream(true, true) as never,
    });
    expect(d.stdinIsTTY).toBe(true);
    expect(d.stdinHasSetRawMode).toBe(true);
    expect(d.stdinProbeResult).toBe("ok");
    expect(d.ttyOpenResult).toBe("ok");
    expect(d.ttyIsTTY).toBe(true);
    expect(d.ttyHasSetRawMode).toBe(true);
    expect(d.ttyProbeResult).toBe("ok");
  });

  it("captures the probe throw when stdin claims TTY+setRawMode but throws", () => {
    const d = diagnoseStdin(fakeThrowingStream() as never, {
      openControllingTty: () => null,
    });
    expect(d.stdinIsTTY).toBe(true);
    expect(d.stdinHasSetRawMode).toBe(true);
    expect(d.stdinProbeResult).toContain("Raw mode is not supported");
    expect(d.ttyOpenResult).toBe("returned null");
  });

  it("records 'returned null' when /dev/tty open returns null but stdin works", () => {
    const d = diagnoseStdin(fakeStream(true, true) as never, {
      openControllingTty: () => null,
    });
    expect(d.stdinProbeResult).toBe("ok");
    expect(d.ttyOpenResult).toBe("returned null");
    expect(d.ttyIsTTY).toBeUndefined();
    expect(d.ttyProbeResult).toBeUndefined();
  });

  it("walks the full chain when stdin is not raw-capable and /dev/tty works", () => {
    const d = diagnoseStdin(fakeStream(false, false) as never, {
      openControllingTty: () => fakeStream(true, true) as never,
    });
    expect(d.stdinIsTTY).toBe(false);
    expect(d.stdinHasSetRawMode).toBe(false);
    expect(d.stdinProbeResult).toBe("missing");
    expect(d.ttyOpenResult).toBe("ok");
    expect(d.ttyIsTTY).toBe(true);
    expect(d.ttyHasSetRawMode).toBe(true);
    expect(d.ttyProbeResult).toBe("ok");
  });

  it("captures the /dev/tty open error when it throws", () => {
    const d = diagnoseStdin(fakeStream(false, false) as never, {
      openControllingTty: () => {
        throw new Error("ENXIO no controlling tty");
      },
    });
    expect(d.ttyOpenResult).toContain("ENXIO");
    expect(d.ttyProbeResult).toBeUndefined();
  });

  it("never throws on null/garbage stdin", () => {
    const d1 = diagnoseStdin(null as never, { openControllingTty: () => null });
    expect(d1.stdinIsTTY).toBeNull();
    expect(d1.stdinHasSetRawMode).toBe(false);
    expect(d1.stdinProbeResult).toBe("missing");
    const d2 = diagnoseStdin(42 as never, { openControllingTty: () => null });
    expect(d2.stdinHasSetRawMode).toBe(false);
  });
});

describe("formatStdinDiagnosis", () => {
  it("renders the no-tty branch concisely", () => {
    const out = formatStdinDiagnosis({
      stdinIsTTY: true,
      stdinHasSetRawMode: true,
      stdinProbeResult: "ok",
      ttyOpenResult: "not-attempted",
    });
    expect(out).toContain("Diagnostic:");
    expect(out).toContain("stdin: isTTY=true setRawMode=yes probe=ok");
    expect(out).toContain("/dev/tty: open=not-attempted");
    // No tty-line when not attempted
    expect(out).not.toMatch(/^\s*isTTY=/m);
  });

  it("renders the tty-attempted branch with both lines", () => {
    const out = formatStdinDiagnosis({
      stdinIsTTY: false,
      stdinHasSetRawMode: false,
      stdinProbeResult: "missing",
      ttyOpenResult: "ok",
      ttyIsTTY: true,
      ttyHasSetRawMode: true,
      ttyProbeResult: "ok",
    });
    expect(out).toContain("stdin: isTTY=false setRawMode=no probe=missing");
    expect(out).toContain("/dev/tty: open=ok");
    expect(out).toContain("isTTY=true setRawMode=yes probe=ok");
  });

  it("ends with a newline so it concatenates cleanly", () => {
    const out = formatStdinDiagnosis({
      stdinIsTTY: undefined,
      stdinHasSetRawMode: false,
      stdinProbeResult: "missing",
      ttyOpenResult: "returned null",
    });
    expect(out.endsWith("\n")).toBe(true);
  });
});
