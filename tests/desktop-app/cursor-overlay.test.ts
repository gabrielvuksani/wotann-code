/**
 * Static contract tests for the legacy native agent cursor overlay.
 *
 * The Rust side owns native window behavior; this verifies the HTML side
 * exposes action labels and a bounded anticipation pulse without unsafe DOM
 * string injection.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, "..", "..");
const HTML = join(REPO_ROOT, "desktop-app", "cursor-overlay.html");

describe("cursor-overlay (legacy native overlay asset)", () => {
  it("keeps the legacy overlay click-through and transparent", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toContain("pointer-events: none");
    expect(raw).toContain("background: transparent");
  });

  it("renders a visible action label for move/click/scroll state", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toContain("legacy-cursor-label");
    expect(raw).toContain('label.textContent = "move"');
    expect(raw).toContain("label.textContent = action");
    expect(raw).toMatch(/data-action="click"/);
    expect(raw).toMatch(/data-action="scroll"/);
  });

  it("uses a 200ms anticipation pulse for click and scroll actions", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toContain("cursor-anticipate");
    expect(raw).toContain("@keyframes legacy-anticipate");
    expect(raw).toContain("action === \"click\" || action === \"scroll\"");
    expect(raw).toContain("}, 210)");
  });

  it("builds legacy DOM through element APIs rather than innerHTML", async () => {
    const raw = await readFile(HTML, "utf-8");
    expect(raw).toContain("document.createElement");
    expect(raw).not.toContain(".innerHTML");
  });
});
