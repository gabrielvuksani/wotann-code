/**
 * KittyGraphics — inline image rendering with fallback ladder tests.
 *
 * Coverage:
 *   - `kitty` strategy emits an OSC 2017-style escape sequence
 *   - `iterm2` strategy emits an OSC 1337 escape
 *   - `sixel` strategy emits a SIXEL framebuffer marker
 *   - `unicode` strategy renders the in-tree block-art placeholder
 *   - `none` strategy renders `[image: ...]` placeholder
 *   - strategyOverride forces a specific branch regardless of caps
 *   - buildUnicodeArt is deterministic for the same input
 *   - dataUriToBase64 strips the prefix on data: URIs
 */

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { WidthAwareLayout } from "../../../../src/ui/components/v3/WidthAwareLayout.js";
import {
  KittyGraphics,
  __internal as KG_INTERNALS,
} from "../../../../src/ui/components/v3/KittyGraphics.js";
import {
  detectTerminalCapabilities,
  type TerminalCapabilities,
} from "../../../../src/ui/terminal-capabilities.js";

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Poll `predicate()` every `interval` ms until it returns truthy or
 * `timeout` elapses. Replaces fixed-wait `await tick(120)` patterns
 * that flake on busy CI runners (CI-failed 2026-05-28 run 26568032153:
 * sixel test asserted stdoutWrite was called after 120ms but the runner
 * was loaded and observed 0 calls in that window). Polling cuts the
 * false-negative window to ~`interval` ms while still capping total
 * wait at `timeout`.
 */
async function tickUntil(
  predicate: () => boolean,
  { timeout = 2000, interval = 10 }: { timeout?: number; interval?: number } = {},
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await tick(interval);
  }
  // Time-budget exhausted. The caller's `expect()` follows and will
  // surface a clear assertion failure — don't swallow it here.
}

const KITTY_CAPS: TerminalCapabilities = detectTerminalCapabilities({
  KITTY_WINDOW_ID: "1",
  TERM: "xterm-kitty",
});
const ITERM_CAPS: TerminalCapabilities = detectTerminalCapabilities({
  TERM_PROGRAM: "iTerm.app",
});
const VANILLA_CAPS: TerminalCapabilities = detectTerminalCapabilities({
  TERM: "xterm-256color",
});

function withProviders(node: React.ReactElement, columns = 80): React.ReactElement {
  return (
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={columns}>{node}</WidthAwareLayout>
    </ThemeProvider>
  );
}

const SAMPLE_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_DATA_URI = `data:image/png;base64,${SAMPLE_B64}`;

describe("KittyGraphics — strategy emission", () => {
  it("emits a kitty graphics escape when strategy=kitty", async () => {
    const stdoutWrite = vi.fn();
    render(
      withProviders(
        <KittyGraphics
          source={SAMPLE_DATA_URI}
          capabilities={KITTY_CAPS}
          stdoutWrite={stdoutWrite}
        />,
      ),
    );
    await tickUntil(() => stdoutWrite.mock.calls.length > 0);
    expect(stdoutWrite).toHaveBeenCalled();
    const chunk = stdoutWrite.mock.calls[0]?.[0] as string;
    expect(chunk).toContain("_Ga=T");
  });

  it("emits an iterm2 escape when strategy=iterm2 via override", async () => {
    const stdoutWrite = vi.fn();
    render(
      withProviders(
        <KittyGraphics
          source={SAMPLE_DATA_URI}
          capabilities={ITERM_CAPS}
          strategyOverride="iterm2"
          stdoutWrite={stdoutWrite}
        />,
      ),
    );
    await tickUntil(() => stdoutWrite.mock.calls.length > 0);
    expect(stdoutWrite).toHaveBeenCalled();
    const chunk = stdoutWrite.mock.calls[0]?.[0] as string;
    expect(chunk).toContain("1337");
  });

  it("emits a sixel framebuffer marker when strategy=sixel", async () => {
    const stdoutWrite = vi.fn();
    render(
      withProviders(
        <KittyGraphics
          source={SAMPLE_DATA_URI}
          capabilities={VANILLA_CAPS}
          strategyOverride="sixel"
          stdoutWrite={stdoutWrite}
        />,
      ),
    );
    await tickUntil(() => stdoutWrite.mock.calls.length > 0);
    expect(stdoutWrite).toHaveBeenCalled();
    const chunk = stdoutWrite.mock.calls[0]?.[0] as string;
    // Sixel framebuffers start with `Pq`.
    expect(chunk).toContain("Pq");
  });
});

describe("KittyGraphics — fallback renders", () => {
  it("renders the unicode block-art placeholder when strategy=unicode", () => {
    const { lastFrame } = render(
      withProviders(
        <KittyGraphics
          source="hello-world"
          capabilities={VANILLA_CAPS}
          rows={4}
          columns={20}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    // Block art uses one of the ornament glyphs.
    const hasOrnament = /[░▒▓█▀▄]/.test(frame);
    expect(hasOrnament).toBe(true);
    expect(frame).toContain("[unicode]");
  });

  it("renders `[image: ...]` placeholder when strategy=none", () => {
    const { lastFrame } = render(
      withProviders(
        <KittyGraphics
          source="/path/to/missing.png"
          capabilities={detectTerminalCapabilities({ WOTANN_NO_IMAGES: "1" })}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("[image:");
    expect(frame).toContain("/path/to/missing.png");
  });

  it("does NOT emit an escape on strategy=unicode (honest fallback)", async () => {
    const stdoutWrite = vi.fn();
    render(
      withProviders(
        <KittyGraphics
          source="foo"
          capabilities={VANILLA_CAPS}
          strategyOverride="unicode"
          stdoutWrite={stdoutWrite}
        />,
      ),
    );
    await tick(20);
    expect(stdoutWrite).not.toHaveBeenCalled();
  });
});

describe("KittyGraphics — internals", () => {
  it("buildUnicodeArt produces deterministic output for the same input", () => {
    const a = KG_INTERNALS.buildUnicodeArt("test-src", 5, 30);
    const b = KG_INTERNALS.buildUnicodeArt("test-src", 5, 30);
    expect(a).toEqual(b);
  });

  it("dataUriToBase64 strips the data: prefix", () => {
    const decoded = KG_INTERNALS.dataUriToBase64(SAMPLE_DATA_URI);
    expect(decoded).toBe(SAMPLE_B64);
  });

  it("dataUriToBase64 returns null for short non-data strings", () => {
    expect(KG_INTERNALS.dataUriToBase64("/short/path")).toBeNull();
  });

  it("buildUnicodeArt clamps rows and columns to sane bounds", () => {
    const tiny = KG_INTERNALS.buildUnicodeArt("x", 0, 0);
    expect(tiny.length).toBeGreaterThanOrEqual(2);
    const huge = KG_INTERNALS.buildUnicodeArt("x", 9999, 9999);
    // Capped at 20 rows.
    expect(huge.length).toBeLessThanOrEqual(20);
  });
});
