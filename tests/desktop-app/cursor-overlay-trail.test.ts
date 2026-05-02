/**
 * Tests for desktop-app/cursor-overlay-trail.html and
 * desktop-app/cursor-overlay-trail.css.
 *
 * These are static frontend assets; the test suite verifies the
 * shape/contract of the file (5 trail dots, theme variable, click +
 * scroll color states, listens for `cursor-trail` event). We use
 * fs.readFile to load the assets and run regex assertions — no
 * browser environment required.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, "..", "..");
const HTML = join(REPO_ROOT, "desktop-app", "cursor-overlay-trail.html");
const CSS = join(REPO_ROOT, "desktop-app", "cursor-overlay-trail.css");

describe("cursor-overlay-trail (frontend assets)", () => {
  it("HTML file exists and has 5 trail dots", async () => {
    const raw = await readFile(HTML, "utf-8");
    for (const id of ["t0", "t1", "t2", "t3", "t4"]) {
      expect(raw).toContain(`id="${id}"`);
    }
  });

  it("HTML listens for the `cursor-trail` event", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toContain("cursor-trail");
    expect(raw).toContain("listen");
  });

  it("HTML guards against missing Tauri API (no fake trail)", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toMatch(/window\.__TAURI__/);
    expect(raw).toMatch(/try\s*\{/);
  });

  it("HTML uses an SVG so the trail composites without DOM thrash", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toMatch(/<svg[^>]*class="trail"/);
    expect(raw).toMatch(/preserveAspectRatio="none"/);
  });

  it("CSS file exists and is click-through", async () => {
    const raw = await readFile(CSS, "utf-8");
    expect(raw).toContain("pointer-events: none");
  });

  it("CSS exposes theme variable --trail-color", async () => {
    const raw = await readFile(CSS, "utf-8");
    expect(raw).toMatch(/--trail-color:\s*#8b5cf6/);
  });

  it("CSS recolors trail on click + scroll action states", async () => {
    const raw = await readFile(CSS, "utf-8");
    expect(raw).toMatch(/data-action="click"/);
    expect(raw).toMatch(/data-action="scroll"/);
  });

  it("CSS animates idle trail fade-out", async () => {
    const raw = await readFile(CSS, "utf-8");
    expect(raw).toContain("@keyframes trail-idle-fade");
    expect(raw).toMatch(/data-idle="true"/);
  });
});
