/**
 * FirstLaunchTour interaction + render tests.
 *
 * Verifies:
 *   - Initial render lands on page 1 with correct title.
 *   - Right arrow / Space / Enter advance pages.
 *   - Left arrow goes back.
 *   - Tab jumps to the last page.
 *   - Esc and `s` call onSkip + persist markLaunched.
 *   - Enter on the last page calls onComplete + persist markLaunched.
 *
 * All input tests await a small delay because Ink's stdin handler
 * processes events asynchronously; lastFrame() reflects the previous
 * paint until the next render tick completes.
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "ink-testing-library";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FirstLaunchTour } from "../../../src/ui/components/FirstLaunchTour.js";
import { ThemeProvider } from "../../../src/ui/theme/context.js";
import { PALETTES } from "../../../src/ui/themes.js";

const ESC = "";
const ARROW_RIGHT = `${ESC}[C`;
const ARROW_LEFT = `${ESC}[D`;

const tick = () => new Promise((r) => setTimeout(r, 50));

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

describe("FirstLaunchTour", () => {
  let tmpHome: string;

  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), "wotann-tour-test-"));
  });

  afterEach(() => {
    if (existsSync(tmpHome)) rmSync(tmpHome, { recursive: true, force: true });
  });

  it("renders the welcome page on first mount", () => {
    const { lastFrame } = render(
      withTheme(
        <FirstLaunchTour
          onComplete={vi.fn()}
          onSkip={vi.fn()}
          persistHomeOverride={tmpHome}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Welcome to WOTANN");
    expect(frame).toContain("Page 1 of");
  });

  it("advances pages with right arrow", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={vi.fn()} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write(ARROW_RIGHT);
    await tick();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Page 2 of");
    expect(frame).toContain("Composer");
  });

  it("advances on Space", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={vi.fn()} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write(" ");
    await tick();
    expect(lastFrame() ?? "").toContain("Page 2 of");
  });

  it("advances on Enter", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={vi.fn()} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write("\r");
    await tick();
    expect(lastFrame() ?? "").toContain("Page 2 of");
  });

  it("goes back on left arrow", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={vi.fn()} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write(ARROW_RIGHT);
    await tick();
    stdin.write(ARROW_LEFT);
    await tick();
    expect(lastFrame() ?? "").toContain("Page 1 of");
  });

  it("Tab jumps to the last page", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={vi.fn()} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write("\t");
    await tick();
    expect(lastFrame() ?? "").toContain("Page 4 of");
  });

  it("Esc calls onSkip and persists markLaunched", async () => {
    const onSkip = vi.fn();
    const { stdin } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={onSkip} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write(ESC);
    await tick();
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(existsSync(join(tmpHome, ".wotann", "first-launch.json"))).toBe(true);
  });

  it("`s` shortcut calls onSkip", async () => {
    const onSkip = vi.fn();
    const { stdin } = render(
      withTheme(
        <FirstLaunchTour onComplete={vi.fn()} onSkip={onSkip} persistHomeOverride={tmpHome} />,
      ),
    );
    stdin.write("s");
    await tick();
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("Enter on the last page calls onComplete and persists", async () => {
    const onComplete = vi.fn();
    const { stdin } = render(
      withTheme(
        <FirstLaunchTour
          onComplete={onComplete}
          onSkip={vi.fn()}
          persistHomeOverride={tmpHome}
        />,
      ),
    );
    // Walk page-by-page using right-arrow rather than Tab.
    stdin.write(ARROW_RIGHT);
    await tick();
    stdin.write(ARROW_RIGHT);
    await tick();
    stdin.write(ARROW_RIGHT);
    await tick();
    stdin.write("\r"); // Enter — completes
    await tick();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(existsSync(join(tmpHome, ".wotann", "first-launch.json"))).toBe(true);
  });

  it("logs to console.error when markLaunched fails (does NOT crash)", async () => {
    // Pointing persistHomeOverride at a path that's a regular FILE
    // (not a directory) makes markLaunched's mkdirSync throw EEXIST/
    // ENOTDIR — a deterministic way to force the persist error path
    // without monkey-patching the persistence module.
    const onSkip = vi.fn();
    // Spy on console.error so we can assert the log lands.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Create a regular file at the slot where mkdirSync expects a dir.
    const fs = require("node:fs") as typeof import("node:fs");
    const wotannDir = join(tmpHome, "broken");
    fs.mkdirSync(wotannDir);
    fs.writeFileSync(join(wotannDir, ".wotann"), "blocker");

    const { stdin } = render(
      withTheme(
        <FirstLaunchTour
          onComplete={vi.fn()}
          onSkip={onSkip}
          persistHomeOverride={wotannDir}
        />,
      ),
    );
    stdin.write(ESC); // skip
    await tick();

    // The tour callback STILL fires (skip is more important than
    // persistence) — the user isn't blocked.
    expect(onSkip).toHaveBeenCalledTimes(1);
    // And the failure is now visible in logs (LOW-2 fix).
    expect(errSpy).toHaveBeenCalled();
    const message = errSpy.mock.calls
      .map((call) => call.map((arg) => String(arg)).join(" "))
      .join("\n");
    expect(message).toMatch(/FirstLaunchTour/);
    expect(message).toMatch(/persist/i);

    errSpy.mockRestore();
  });
});
