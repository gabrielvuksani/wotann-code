/**
 * viewport-guard — keystone fix for the "nonfunctional / illegible TUI".
 *
 * Ink sizes its Yoga root box from `stdout.columns` DIRECTLY. In npx
 * wrappers, pipes, CI, and PTYs that don't report a size, `columns`
 * is `undefined` → Ink root width collapses to 0 → every glyph wraps
 * to its own line (verified via PTY harness: text rendered one char
 * per line, box-drawing corrupted, no usable prompt). WOTANN's own
 * `WidthAwareLayout` falls back to 80 but that only governs WOTANN's
 * components — it never reaches Ink's root. This guard guarantees a
 * sane viewport on the stream Ink reads, before `render()`.
 */

import { describe, expect, it } from "vitest";
import { ensureRenderableViewport } from "../../src/ui/viewport-guard.js";

function fakeStream(
  columns: unknown,
  rows: unknown,
): { columns: unknown; rows: unknown } {
  return { columns, rows };
}

describe("ensureRenderableViewport", () => {
  it("leaves a real TTY size untouched", () => {
    const s = fakeStream(140, 45);
    const eff = ensureRenderableViewport(s as never);
    expect(eff).toEqual({ columns: 140, rows: 45 });
    expect(s.columns).toBe(140);
    expect(s.rows).toBe(45);
  });

  it("repairs undefined columns/rows (the npx/pipe/PTY collapse case)", () => {
    const s = fakeStream(undefined, undefined);
    const eff = ensureRenderableViewport(s as never);
    expect(eff.columns).toBe(80);
    expect(eff.rows).toBe(24);
    // The guard MUST mutate the stream Ink will read, not just return.
    expect(s.columns).toBe(80);
    expect(s.rows).toBe(24);
  });

  it("repairs zero / negative / non-finite columns", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const s = fakeStream(bad, bad);
      const eff = ensureRenderableViewport(s as never);
      expect(eff.columns).toBe(80);
      expect(eff.rows).toBe(24);
    }
  });

  it("repairs only rows when columns is valid (partial geometry)", () => {
    const s = fakeStream(120, undefined);
    const eff = ensureRenderableViewport(s as never);
    expect(eff.columns).toBe(120);
    expect(eff.rows).toBe(24);
    expect(s.columns).toBe(120);
    expect(s.rows).toBe(24);
  });

  it("honors an explicit fallback override", () => {
    const s = fakeStream(undefined, undefined);
    const eff = ensureRenderableViewport(s as never, {
      columns: 100,
      rows: 30,
    });
    expect(eff).toEqual({ columns: 100, rows: 30 });
  });

  it("never throws on a null/garbage stream (returns the fallback)", () => {
    expect(ensureRenderableViewport(null as never)).toEqual({
      columns: 80,
      rows: 24,
    });
    expect(ensureRenderableViewport(undefined as never)).toEqual({
      columns: 80,
      rows: 24,
    });
  });
});
