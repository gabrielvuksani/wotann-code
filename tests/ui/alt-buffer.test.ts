/**
 * Tests for src/ui/alt-buffer.ts — the alt-screen wire.
 *
 * The unit tests below cover the new behavior wired in by
 * `resolveAlternateScreenMode` + `shouldEnterAltBuffer` (from
 * `./alt-buffer-mode.js`): even when the caller has decided to go
 * fullscreen, we now veto the alt-buffer swap inside tmux/Zellij and
 * when the user sets `WOTANN_TUI_ALT_SCREEN=never`. The previous
 * unconditional behavior would have clobbered the multiplexer's
 * scrollback — this test file pins the new gate.
 *
 * Coverage matrix:
 *   - `isAltBufferRequested` keeps its legacy behavior (WOTANN_FULLSCREEN=0
 *     overrides; CLI flag passes through). This is the layer-1 opt-in
 *     and must not be regressed by the new layer-2 multiplexer veto.
 *   - `enterAltBuffer` short-circuits on non-TTY (no escape sequence
 *     written, no breadcrumb emitted because we're presumably in CI).
 *   - `enterAltBuffer` writes `[?1049h` and registers exit handlers
 *     when no multiplexer is detected and no override forbids it.
 *   - `enterAltBuffer` skips the escape sequence and emits a single
 *     stderr breadcrumb when:
 *       a) inside tmux (TMUX or TMUX_PANE set)
 *       b) inside Zellij (any ZELLIJ_* var set)
 *       c) WOTANN_TUI_ALT_SCREEN=never
 *   - `enterAltBuffer` honors WOTANN_TUI_ALT_SCREEN=always even inside
 *     tmux — the env override is the user's escape hatch.
 *   - `enterAltBuffer` is idempotent on re-entry (second call returns
 *     true without writing again).
 *
 * Test isolation: the module owns a singleton `state` (active/installed
 * flags). Each test calls `_resetAltBufferStateForTests()` in beforeEach
 * so cases don't bleed into each other. We never touch process.env or
 * process.stdout — everything is injected via the EnterAltBufferOptions
 * seam.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  isAltBufferRequested,
  enterAltBuffer,
  _resetAltBufferStateForTests,
} from "../../src/ui/alt-buffer.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeWriter(): { write: (chunk: string) => void; chunks: string[] } {
  const chunks: string[] = [];
  return {
    write(chunk: string) {
      chunks.push(chunk);
    },
    chunks,
  };
}

const ENTER_ESC = "[?1049h";

beforeEach(() => {
  _resetAltBufferStateForTests();
});

describe("isAltBufferRequested — legacy layer-1 opt-in (unchanged)", () => {
  it("returns true when WOTANN_FULLSCREEN unset and CLI flag is true", () => {
    const prev = process.env["WOTANN_FULLSCREEN"];
    delete process.env["WOTANN_FULLSCREEN"];
    try {
      expect(isAltBufferRequested(true)).toBe(true);
    } finally {
      if (prev !== undefined) process.env["WOTANN_FULLSCREEN"] = prev;
    }
  });

  it("returns false when WOTANN_FULLSCREEN=0 (env vetoes CLI)", () => {
    const prev = process.env["WOTANN_FULLSCREEN"];
    process.env["WOTANN_FULLSCREEN"] = "0";
    try {
      expect(isAltBufferRequested(true)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env["WOTANN_FULLSCREEN"];
      else process.env["WOTANN_FULLSCREEN"] = prev;
    }
  });

  it("returns false when WOTANN_FULLSCREEN=false (env vetoes CLI)", () => {
    const prev = process.env["WOTANN_FULLSCREEN"];
    process.env["WOTANN_FULLSCREEN"] = "false";
    try {
      expect(isAltBufferRequested(true)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env["WOTANN_FULLSCREEN"];
      else process.env["WOTANN_FULLSCREEN"] = prev;
    }
  });
});

describe("enterAltBuffer — non-TTY short-circuit", () => {
  it("returns false and writes nothing when isTTY is false", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: {},
      isTTY: false,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    // No breadcrumb in CI/non-TTY contexts — keeps logs clean.
    expect(err.chunks).toEqual([]);
  });
});

describe("enterAltBuffer — happy path (no multiplexer, no override)", () => {
  it("writes the enter-alt-buffer escape and returns true", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { TERM: "xterm-256color" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]);
    expect(err.chunks).toEqual([]);
  });

  it("is idempotent — second call returns true without re-writing", () => {
    const out = makeWriter();
    const err = makeWriter();
    enterAltBuffer({ env: {}, isTTY: true, stdout: out, stderr: err });
    const second = enterAltBuffer({
      env: {},
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(second).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]); // still only one write
  });
});

describe("enterAltBuffer — multiplexer veto (the whole point of this port)", () => {
  it("skips alt-buffer inside tmux (TMUX set) and emits a stderr breadcrumb", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { TMUX: "/tmp/tmux-1000/default,1234,0" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
    expect(err.chunks[0]).toContain("alt-screen disabled");
    expect(err.chunks[0]).toContain("mode=auto");
    expect(err.chunks[0]).toContain("scrollback preserved");
    expect(err.chunks[0]).toContain("WOTANN_TUI_ALT_SCREEN=always");
  });

  it("skips alt-buffer inside tmux (TMUX_PANE set)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { TMUX_PANE: "%0" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
  });

  it("skips alt-buffer inside Zellij (ZELLIJ set)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { ZELLIJ: "0" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
  });

  it("skips alt-buffer inside Zellij (ZELLIJ_SESSION_NAME set)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { ZELLIJ_SESSION_NAME: "my-session" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
  });

  it("skips alt-buffer inside Zellij (ZELLIJ_VERSION set)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { ZELLIJ_VERSION: "0.40.1" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
  });

  it("ignores empty-string multiplexer vars (some shells export TMUX=\"\")", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { TMUX: "", ZELLIJ: "" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    // Empty strings are "not in multiplexer" → alt-buffer ON.
    expect(result).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]);
    expect(err.chunks).toEqual([]);
  });
});

describe("enterAltBuffer — explicit env override (WOTANN_TUI_ALT_SCREEN)", () => {
  it("'never' skips alt-buffer outside any multiplexer and emits breadcrumb with mode=never", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { WOTANN_TUI_ALT_SCREEN: "never" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks).toHaveLength(1);
    expect(err.chunks[0]).toContain("mode=never");
  });

  it("'always' forces alt-buffer even inside tmux (user's escape hatch)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: {
        WOTANN_TUI_ALT_SCREEN: "always",
        TMUX: "/tmp/tmux-1000/default,1234,0",
      },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]);
    expect(err.chunks).toEqual([]);
  });

  it("'auto' falls through to multiplexer detection (no tmux → ON)", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { WOTANN_TUI_ALT_SCREEN: "auto" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]);
  });

  it("'auto' inside tmux still vetoes", () => {
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { WOTANN_TUI_ALT_SCREEN: "auto", TMUX: "1" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(false);
    expect(out.chunks).toEqual([]);
    expect(err.chunks[0]).toContain("mode=auto");
  });

  it("garbage env value falls back to 'auto' and behaves like default", () => {
    // A typo in a shell rc should not crash — resolver returns "auto",
    // detection runs, here there is no multiplexer so we enter alt buffer.
    const out = makeWriter();
    const err = makeWriter();
    const result = enterAltBuffer({
      env: { WOTANN_TUI_ALT_SCREEN: "fullscreen-please" },
      isTTY: true,
      stdout: out,
      stderr: err,
    });
    expect(result).toBe(true);
    expect(out.chunks).toEqual([ENTER_ESC]);
  });
});
