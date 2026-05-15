import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectTerminalKind,
  recommendedProfile,
  readPersistedProfile,
  persistProfile,
  renderProfileSummary,
  type TerminalProfile,
} from "../../src/ui/terminal-setup.js";

describe("detectTerminalKind — multiplexers (highest precedence)", () => {
  it("tmux beats every emulator env", () => {
    expect(
      detectTerminalKind({
        TMUX: "/tmp/tmux-1000/default,1,0",
        TERM_PROGRAM: "iTerm.app",
        KITTY_WINDOW_ID: "1",
      }),
    ).toBe("tmux");
  });

  it("zellij beats every emulator env", () => {
    expect(
      detectTerminalKind({
        ZELLIJ: "1",
        TERM_PROGRAM: "WezTerm",
      }),
    ).toBe("zellij");
  });

  it("screen beats emulator env when no TMUX", () => {
    expect(detectTerminalKind({ TERM: "screen-256color" })).toBe("screen");
  });

  it("screen not detected when TMUX is also set (tmux wins)", () => {
    expect(
      detectTerminalKind({ TERM: "screen-256color", TMUX: "/tmp/tmux/" }),
    ).toBe("tmux");
  });
});

describe("detectTerminalKind — emulator-specific", () => {
  it("detects iterm2 via TERM_PROGRAM", () => {
    expect(detectTerminalKind({ TERM_PROGRAM: "iTerm.app" })).toBe("iterm2");
  });

  it("detects wezterm via TERM_PROGRAM", () => {
    expect(detectTerminalKind({ TERM_PROGRAM: "WezTerm" })).toBe("wezterm");
  });

  it("detects ghostty via TERM_PROGRAM", () => {
    expect(detectTerminalKind({ TERM_PROGRAM: "ghostty" })).toBe("ghostty");
  });

  it("detects vscode via TERM_PROGRAM", () => {
    expect(detectTerminalKind({ TERM_PROGRAM: "vscode" })).toBe("vscode");
  });

  it("detects apple-terminal via TERM_PROGRAM=Apple_Terminal", () => {
    expect(detectTerminalKind({ TERM_PROGRAM: "Apple_Terminal" })).toBe("apple-terminal");
  });

  it("detects kitty via KITTY_WINDOW_ID", () => {
    expect(detectTerminalKind({ KITTY_WINDOW_ID: "1" })).toBe("kitty");
  });

  it("detects kitty via TERM=xterm-kitty", () => {
    expect(detectTerminalKind({ TERM: "xterm-kitty" })).toBe("kitty");
  });

  it("detects alacritty via ALACRITTY_LOG", () => {
    expect(detectTerminalKind({ ALACRITTY_LOG: "/tmp/log" })).toBe("alacritty");
  });

  it("detects windows-terminal via WT_SESSION", () => {
    expect(detectTerminalKind({ WT_SESSION: "abcd" })).toBe("windows-terminal");
  });

  it("detects gnome-terminal via GNOME_TERMINAL_SERVICE", () => {
    expect(
      detectTerminalKind({ GNOME_TERMINAL_SERVICE: ":1.42" }),
    ).toBe("gnome-terminal");
  });

  it("detects konsole via KONSOLE_VERSION", () => {
    expect(detectTerminalKind({ KONSOLE_VERSION: "240200" })).toBe("konsole");
  });

  it("unknown for bare env", () => {
    expect(detectTerminalKind({})).toBe("unknown");
  });
});

describe("recommendedProfile", () => {
  it("kitty gets full feature profile", () => {
    const p = recommendedProfile("kitty", { COLORTERM: "truecolor" });
    expect(p.altScreen).toBe(true);
    expect(p.kittyKeyboard).toBe(true);
    expect(p.osc133).toBe(true);
    expect(p.kittyGraphics).toBe(true);
    expect(p.trueColor).toBe(true);
  });

  it("vscode disables alt-screen (known scrollback issue)", () => {
    const p = recommendedProfile("vscode");
    expect(p.altScreen).toBe(false);
  });

  it("tmux disables alt-screen + kitty kbd (multiplexer)", () => {
    const p = recommendedProfile("tmux");
    expect(p.altScreen).toBe(false);
    expect(p.kittyKeyboard).toBe(false);
  });

  it("apple-terminal disables truecolor + kitty kbd", () => {
    const p = recommendedProfile("apple-terminal", { COLORTERM: "truecolor" });
    expect(p.trueColor).toBe(false);
    expect(p.kittyKeyboard).toBe(false);
  });

  it("unknown gets conservative profile", () => {
    const p = recommendedProfile("unknown");
    expect(p.kittyKeyboard).toBe(false);
    expect(p.kittyGraphics).toBe(false);
    expect(p.osc133).toBe(false);
  });

  it("trueColor detected via COLORTERM=24bit", () => {
    const p = recommendedProfile("kitty", { COLORTERM: "24bit" });
    expect(p.trueColor).toBe(true);
  });

  it("trueColor false when COLORTERM unset", () => {
    const p = recommendedProfile("iterm2", {});
    expect(p.trueColor).toBe(false);
  });
});

describe("persistProfile + readPersistedProfile", () => {
  let tmp: string;
  let path: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-term-cfg-"));
    path = join(tmp, ".wotann", "terminal-config.json");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("round-trips a profile", () => {
    const p = recommendedProfile("kitty");
    persistProfile(p, path);
    const read = readPersistedProfile(path);
    expect(read).toEqual(p);
  });

  it("returns null when file missing", () => {
    expect(readPersistedProfile(path)).toBeNull();
  });

  it("returns null on corrupt JSON", () => {
    // First create a valid file (also creates the parent dir).
    persistProfile(recommendedProfile("kitty"), path);
    // Then overwrite with garbage.
    writeFileSync(path, "not json", "utf-8");
    expect(readPersistedProfile(path)).toBeNull();
  });

  it("returns null when JSON is missing required fields", () => {
    persistProfile(recommendedProfile("kitty"), path);
    writeFileSync(path, JSON.stringify({ kind: "kitty" }), "utf-8");
    expect(readPersistedProfile(path)).toBeNull();
  });
});

describe("renderProfileSummary", () => {
  it("includes the terminal kind on the first line", () => {
    const p: TerminalProfile = {
      kind: "iterm2",
      altScreen: true,
      kittyKeyboard: false,
      osc133: true,
      kittyGraphics: false,
      trueColor: true,
    };
    const out = renderProfileSummary(p);
    expect(out.split("\n")[0]).toContain("iterm2");
  });

  it("lists 5 capability rows in ON/off form", () => {
    const p = recommendedProfile("kitty");
    const out = renderProfileSummary(p);
    expect(out).toContain("Alt-screen buffer");
    expect(out).toContain("Kitty keyboard protocol");
    expect(out).toContain("OSC 133");
    expect(out).toContain("Kitty graphics");
    expect(out).toContain("24-bit");
    expect(out).toMatch(/ON|off/);
  });
});
