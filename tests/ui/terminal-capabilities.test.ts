/**
 * Tests for `terminal-capabilities.ts` — fine-grained capability probe.
 *
 * Coverage matrix:
 *   - Truecolor detection from COLORTERM
 *   - 256-color from TERM
 *   - Kitty Graphics from KITTY_WINDOW_ID / TERM=xterm-kitty / wezterm
 *   - iTerm2 graphics from TERM_PROGRAM
 *   - Sixel from wezterm / mlterm / xterm+XTERM_VERSION
 *   - Bracketed paste honest fallback on apple_terminal / dumb / cygwin
 *   - Focus events same allowlist
 *   - OSC 52 clipboard guarded inside tmux
 *   - Wide unicode requires UTF-8 locale (and never on apple_terminal)
 *   - Image strategy ladder: kitty → iterm2 → sixel → unicode → none
 *   - NO_COLOR / WOTANN_NO_IMAGES kills inline image strategies
 */

import { describe, expect, it } from "vitest";
import {
  detectTerminalCapabilities,
  summarizeTerminalCapabilities,
} from "../../src/ui/terminal-capabilities.js";

describe("detectTerminalCapabilities — truecolor + 256-color", () => {
  it("flags truecolor when COLORTERM=truecolor", () => {
    const caps = detectTerminalCapabilities({ COLORTERM: "truecolor" });
    expect(caps.truecolor).toBe(true);
  });

  it("flags truecolor when COLORTERM=24bit (alias)", () => {
    const caps = detectTerminalCapabilities({ COLORTERM: "24bit" });
    expect(caps.truecolor).toBe(true);
  });

  it("does NOT flag truecolor when COLORTERM is empty or missing", () => {
    const caps = detectTerminalCapabilities({});
    expect(caps.truecolor).toBe(false);
  });

  it("flags 256-color when TERM=xterm-256color", () => {
    const caps = detectTerminalCapabilities({ TERM: "xterm-256color" });
    expect(caps.color256).toBe(true);
  });
});

describe("detectTerminalCapabilities — image strategy ladder", () => {
  it("picks 'kitty' when KITTY_WINDOW_ID is set", () => {
    const caps = detectTerminalCapabilities({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" });
    expect(caps.kittyGraphics).toBe(true);
    expect(caps.imageStrategy).toBe("kitty");
  });

  it("picks 'iterm2' on iTerm.app when kitty is absent", () => {
    const caps = detectTerminalCapabilities({ TERM_PROGRAM: "iTerm.app" });
    expect(caps.iterm2Graphics).toBe(true);
    expect(caps.imageStrategy).toBe("iterm2");
  });

  it("picks 'sixel' on wezterm when iterm2 is absent", () => {
    // wezterm sets TERM_PROGRAM=WezTerm; that triggers kittyGraphics too,
    // so kitty wins. To isolate sixel we set TERM_PROGRAM=mlterm.
    const caps = detectTerminalCapabilities({ TERM_PROGRAM: "mlterm" });
    expect(caps.sixel).toBe(true);
    expect(caps.kittyGraphics).toBe(false);
    expect(caps.imageStrategy).toBe("sixel");
  });

  it("falls back to 'unicode' on a vanilla terminal with no graphics signals", () => {
    const caps = detectTerminalCapabilities({ TERM: "xterm-256color" });
    expect(caps.imageStrategy).toBe("unicode");
  });

  it("falls back to 'none' when WOTANN_NO_IMAGES is set", () => {
    const caps = detectTerminalCapabilities({
      KITTY_WINDOW_ID: "1",
      WOTANN_NO_IMAGES: "1",
    });
    expect(caps.kittyGraphics).toBe(false);
    expect(caps.imageStrategy).toBe("none");
  });

  it("downgrades to 'unicode' when NO_COLOR is set (even with kitty)", () => {
    const caps = detectTerminalCapabilities({
      KITTY_WINDOW_ID: "1",
      NO_COLOR: "1",
    });
    expect(caps.imageStrategy).toBe("unicode");
  });
});

describe("detectTerminalCapabilities — multiplexer guards", () => {
  it("disables kitty graphics inside tmux even when KITTY_WINDOW_ID is set", () => {
    const caps = detectTerminalCapabilities({
      KITTY_WINDOW_ID: "1",
      TMUX: "/tmp/tmux/0,1,0",
    });
    expect(caps.kittyGraphics).toBe(false);
    expect(caps.imageStrategy).not.toBe("kitty");
  });

  it("disables sixel inside zellij", () => {
    const caps = detectTerminalCapabilities({
      TERM_PROGRAM: "wezterm",
      ZELLIJ: "1",
    });
    expect(caps.sixel).toBe(false);
  });
});

describe("detectTerminalCapabilities — input capabilities", () => {
  it("flags bracketed paste on a normal modern terminal", () => {
    const caps = detectTerminalCapabilities({ TERM: "xterm-256color" });
    expect(caps.bracketedPaste).toBe(true);
  });

  it("does NOT flag bracketed paste on apple_terminal (honest fallback)", () => {
    const caps = detectTerminalCapabilities({
      TERM: "xterm-256color",
      TERM_PROGRAM: "apple_terminal",
    });
    expect(caps.bracketedPaste).toBe(false);
  });

  it("does NOT flag focus events on TERM=dumb", () => {
    const caps = detectTerminalCapabilities({ TERM: "dumb" });
    expect(caps.focusEvents).toBe(false);
    expect(caps.bracketedPaste).toBe(false);
  });

  it("guards OSC 52 clipboard inside tmux unless TMUX_ALLOW_OSC52=1", () => {
    const guarded = detectTerminalCapabilities({
      TERM: "xterm-256color",
      TMUX: "/tmp/tmux/0,1,0",
    });
    expect(guarded.osc52Clipboard).toBe(false);

    const allowed = detectTerminalCapabilities({
      TERM: "xterm-256color",
      TMUX: "/tmp/tmux/0,1,0",
      TMUX_ALLOW_OSC52: "1",
    });
    expect(allowed.osc52Clipboard).toBe(true);
  });
});

describe("detectTerminalCapabilities — wide unicode + freezing", () => {
  it("requires UTF-8 locale for unicodeWide", () => {
    const noLocale = detectTerminalCapabilities({ TERM: "xterm-256color" });
    expect(noLocale.unicodeWide).toBe(false);

    const utf8 = detectTerminalCapabilities({
      TERM: "xterm-256color",
      LANG: "en_US.UTF-8",
    });
    expect(utf8.unicodeWide).toBe(true);
  });

  it("returns a frozen object", () => {
    const caps = detectTerminalCapabilities({ TERM: "xterm-256color" });
    expect(Object.isFrozen(caps)).toBe(true);
  });

  it("summarizeTerminalCapabilities returns a non-empty readable list", () => {
    const caps = detectTerminalCapabilities({ TERM: "xterm-256color", COLORTERM: "truecolor" });
    const lines = summarizeTerminalCapabilities(caps);
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.some((l) => l.includes("truecolor"))).toBe(true);
    expect(lines.some((l) => l.startsWith("IMG"))).toBe(true);
  });
});
