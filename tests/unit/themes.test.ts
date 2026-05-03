import { describe, it, expect } from "vitest";
import { ThemeManager } from "../../src/ui/themes.js";
import { KeybindingManager } from "../../src/ui/keybindings.js";
import { detectKeyboardProtocolSupport } from "../../src/ui/terminal-keyboard-protocol.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("Rich TUI (Phase 14)", () => {
  describe("ThemeManager", () => {
    it("has 20+ built-in themes", () => {
      const mgr = new ThemeManager();
      expect(mgr.getThemeCount()).toBeGreaterThanOrEqual(20);
    });

    it("defaults to dark theme", () => {
      const mgr = new ThemeManager();
      expect(mgr.getCurrent().variant).toBe("dark");
    });

    it("switches themes", () => {
      const mgr = new ThemeManager();
      const result = mgr.setTheme("dracula");
      expect(result).toBe(true);
      expect(mgr.getCurrent().name).toBe("dracula");
    });

    it("returns false for unknown themes", () => {
      const mgr = new ThemeManager();
      expect(mgr.setTheme("nonexistent")).toBe(false);
    });

    it("filters by variant", () => {
      const mgr = new ThemeManager();
      const dark = mgr.getByVariant("dark");
      const light = mgr.getByVariant("light");

      expect(dark.length).toBeGreaterThan(0);
      expect(light.length).toBeGreaterThan(0);
      expect(dark.every((t) => t.variant === "dark")).toBe(true);
      expect(light.every((t) => t.variant === "light")).toBe(true);
    });

    it("adds custom themes", () => {
      const mgr = new ThemeManager();
      const countBefore = mgr.getThemeCount();

      mgr.addCustomTheme({
        name: "my-theme",
        variant: "dark",
        colors: mgr.getCurrent().colors,
      });

      expect(mgr.getThemeCount()).toBe(countBefore + 1);
      expect(mgr.setTheme("my-theme")).toBe(true);
    });

    it("auto-detects dark/light variant", () => {
      const mgr = new ThemeManager();
      const variant = mgr.autoDetectVariant();
      expect(["dark", "light"]).toContain(variant);
    });

    it("lists all theme names", () => {
      const mgr = new ThemeManager();
      const names = mgr.getThemeNames();
      expect(names).toContain("default");
      expect(names).toContain("dracula");
      expect(names).toContain("nord");
      expect(names).toContain("tokyo-night");
    });

    it("persists selected theme to disk", () => {
      const tempDir = mkdtempSync(join(tmpdir(), "wotann-theme-"));

      try {
        const statePath = join(tempDir, "ui-state.json");
        const mgr = new ThemeManager("default", statePath);
        expect(mgr.setTheme("dracula")).toBe(true);

        const persisted = JSON.parse(readFileSync(statePath, "utf-8")) as { theme: string };
        expect(persisted.theme).toBe("dracula");

        const reloaded = new ThemeManager("default", statePath);
        expect(reloaded.getCurrent().name).toBe("dracula");
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("KeybindingManager", () => {
    it("matches key combinations", () => {
      const mgr = new KeybindingManager();
      // Ctrl+O replaces the old Ctrl+M binding — terminals can't
      // distinguish Ctrl+M from Enter, so it never fired (see
      // src/ui/keybindings.ts header).
      expect(mgr.matchKey("o", { ctrl: true })).toBe("model-switch");
      expect(mgr.matchKey("t", { ctrl: true })).toBe("thinking-depth");
      expect(mgr.matchKey("/", { ctrl: true })).toBe("global-search");
      expect(mgr.matchKey("tab", {})).toBe("cycle-panel");
    });

    it("does not bind to terminal-control-conflicting Ctrl chords", () => {
      const mgr = new KeybindingManager();
      // Ctrl+M = Carriage Return, Ctrl+I = Tab — must NOT be bound, or
      // Enter / Tab handlers stop working as the user expects.
      expect(mgr.matchKey("m", { ctrl: true })).toBeNull();
      expect(mgr.matchKey("i", { ctrl: true })).toBeNull();
    });

    it("returns null for unbound keys", () => {
      const mgr = new KeybindingManager();
      // "z" is intentionally unbound (Ctrl+Z is shell-suspend in most
      // terminals — claiming it would surprise users).
      expect(mgr.matchKey("z", { ctrl: true })).toBeNull();
    });

    it("lists all bindings", () => {
      const mgr = new KeybindingManager();
      const bindings = mgr.getBindings();
      expect(bindings.length).toBeGreaterThan(5);
    });

    it("finds binding for action", () => {
      const mgr = new KeybindingManager();
      const binding = mgr.getBindingForAction("model-switch");
      expect(binding).toBeDefined();
      expect(binding!.key).toBe("o");
      expect(binding!.ctrl).toBe(true);
    });

    it("rebinds actions", () => {
      const mgr = new KeybindingManager();
      // Pick "z" as the rebind target — guaranteed unbound (Ctrl+Z is
      // shell-suspend) so we don't silently overwrite another action.
      const result = mgr.rebind("model-switch", { key: "z", ctrl: true });
      expect(result).toBe(true);
      expect(mgr.matchKey("o", { ctrl: true })).toBeNull();
      expect(mgr.matchKey("z", { ctrl: true })).toBe("model-switch");
    });
  });
});

describe("KeybindingManager kitty-protocol aliases", () => {
  it("does not register Ctrl+M / Ctrl+I in default mode", () => {
    const mgr = new KeybindingManager();
    expect(mgr.matchKey("m", { ctrl: true })).toBeNull();
    expect(mgr.matchKey("i", { ctrl: true })).toBeNull();
  });

  it("registers Ctrl+M / Ctrl+I as aliases when protocol = kitty", () => {
    const mgr = new KeybindingManager(undefined, "kitty");
    expect(mgr.matchKey("m", { ctrl: true })).toBe("model-switch");
    expect(mgr.matchKey("i", { ctrl: true })).toBe("context-inspect");
    // The portable bindings still work
    expect(mgr.matchKey("o", { ctrl: true })).toBe("model-switch");
    expect(mgr.matchKey("x", { ctrl: true })).toBe("context-inspect");
  });
});

describe("detectKeyboardProtocolSupport", () => {
  it("returns kitty for kitty terminal", () => {
    expect(detectKeyboardProtocolSupport({ TERM_PROGRAM: "kitty" })).toBe("kitty");
    expect(detectKeyboardProtocolSupport({ TERM: "xterm-kitty" })).toBe("kitty");
  });
  it("returns kitty for wezterm/alacritty/foot/ghostty", () => {
    expect(detectKeyboardProtocolSupport({ TERM_PROGRAM: "WezTerm" })).toBe("kitty");
    expect(detectKeyboardProtocolSupport({ TERM: "alacritty" })).toBe("kitty");
    expect(detectKeyboardProtocolSupport({ TERM: "foot" })).toBe("kitty");
    expect(detectKeyboardProtocolSupport({ TERM_PROGRAM: "ghostty" })).toBe("kitty");
  });
  it("returns default for Apple Terminal", () => {
    expect(detectKeyboardProtocolSupport({ TERM_PROGRAM: "Apple_Terminal" })).toBe("default");
  });
  it("respects WOTANN_KITTY_KEYBOARD override", () => {
    expect(detectKeyboardProtocolSupport({ TERM: "xterm", WOTANN_KITTY_KEYBOARD: "1" })).toBe("kitty");
    expect(detectKeyboardProtocolSupport({ TERM_PROGRAM: "kitty", WOTANN_KITTY_KEYBOARD: "0" })).toBe("default");
  });
});
