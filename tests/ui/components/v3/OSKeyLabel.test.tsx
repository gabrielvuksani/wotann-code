/**
 * OSKeyLabel — per-OS keybind label tests.
 *
 * The label uses the central KEY_TABLE in tokens-v3.ts. macOS users
 * see Apple HIG glyphs (⌘ ⌥ ⌃ ⇧); Linux/Windows users see the
 * spelled-out forms (Ctrl+, Alt+, Shift+).
 *
 * `os` prop override is supplied per-test so we don't depend on the
 * live `process.platform`.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { OSKeyLabel } from "../../../../src/ui/components/v3/index.js";

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

describe("OSKeyLabel — action mode", () => {
  it("quit on darwin renders the ⌘Q glyph", () => {
    const { lastFrame } = render(withTheme(<OSKeyLabel action="quit" os="darwin" />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("⌘Q");
  });

  it("quit on linux renders Ctrl+Q (spelled-out)", () => {
    const { lastFrame } = render(withTheme(<OSKeyLabel action="quit" os="linux" />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Ctrl+Q");
  });

  it("quit on win32 renders Alt+F4 (Windows convention)", () => {
    const { lastFrame } = render(withTheme(<OSKeyLabel action="quit" os="win32" />));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Alt+F4");
  });

  it("openPalette is ⌘P on darwin but Ctrl+Shift+P on linux", () => {
    const darwin = render(withTheme(<OSKeyLabel action="openPalette" os="darwin" />));
    const linux = render(withTheme(<OSKeyLabel action="openPalette" os="linux" />));
    expect(darwin.lastFrame() ?? "").toContain("⌘P");
    expect(linux.lastFrame() ?? "").toContain("Ctrl+Shift+P");
  });

  it("submit is ↵ on darwin, Enter on linux/win32", () => {
    const darwin = render(withTheme(<OSKeyLabel action="submit" os="darwin" />));
    const linux = render(withTheme(<OSKeyLabel action="submit" os="linux" />));
    const win32 = render(withTheme(<OSKeyLabel action="submit" os="win32" />));
    expect(darwin.lastFrame() ?? "").toContain("↵");
    expect(linux.lastFrame() ?? "").toContain("Enter");
    expect(win32.lastFrame() ?? "").toContain("Enter");
  });
});

describe("OSKeyLabel — explicit override mode", () => {
  it("mac override wins over the action lookup on darwin", () => {
    const { lastFrame } = render(
      withTheme(<OSKeyLabel action="quit" os="darwin" mac="⌘W" />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("⌘W");
    expect(frame).not.toContain("⌘Q");
  });

  it("linux override wins over action lookup on linux", () => {
    const { lastFrame } = render(
      withTheme(<OSKeyLabel action="quit" os="linux" linux="Ctrl+W" />),
    );
    expect(lastFrame() ?? "").toContain("Ctrl+W");
  });
});

describe("OSKeyLabel — caption", () => {
  it("renders caption after the bracketed keybind", () => {
    const { lastFrame } = render(
      withTheme(<OSKeyLabel action="quit" os="darwin" caption="to quit" />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("⌘Q");
    expect(frame).toContain("to quit");
  });
});
