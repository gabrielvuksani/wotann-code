/**
 * Tests for `wotann see <path>` — vision pipeline standalone CLI.
 *
 * Covers:
 *   - empty path → error envelope (no throw)
 *   - missing file → error envelope
 *   - valid PNG → mime detected, hash computed, kind=image
 *   - non-image bytes (text file) → mime_rejected error
 *   - format helper produces a readable single-line summary
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { runSeeCommand, formatSeeResult } from "../../src/cli/commands/see.js";

// Smallest valid PNG (1x1 transparent). The harness's mime-sniffer
// keys on the leading magic bytes (`89 50 4E 47 0D 0A 1A 0A`); any
// payload longer than 8 bytes that starts with those will sniff as PNG.
const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("runSeeCommand", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-see-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns an error envelope for an empty path (no throw)", async () => {
    const r = await runSeeCommand({ path: "" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("empty");
  });

  it("returns an error envelope for a missing file", async () => {
    const missing = join(dir, "does-not-exist.png");
    const r = await runSeeCommand({ path: missing });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not found");
  });

  it("sniffs a real PNG file as image/png with a hash", async () => {
    const png = join(dir, "pixel.png");
    writeFileSync(png, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));
    const r = await runSeeCommand({ path: png });
    expect(r.ok).toBe(true);
    expect(r.mime).toBe("image/png");
    expect(r.kind).toBe("image");
    expect((r.sha256 ?? "").length).toBeGreaterThan(0);
    expect((r.bytes ?? 0)).toBeGreaterThan(0);
  });

  it("rejects non-image text bytes with mime_rejected", async () => {
    const txt = join(dir, "notes.txt");
    writeFileSync(txt, "just plain text, no magic bytes here\n");
    const r = await runSeeCommand({ path: txt });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("mime_rejected");
  });

  it("formatSeeResult prints a readable single-line summary", async () => {
    const png = join(dir, "pixel.png");
    writeFileSync(png, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));
    const r = await runSeeCommand({ path: png });
    const line = formatSeeResult(r);
    expect(line).toContain("see · ");
    expect(line).toContain("image/png");
    expect(line).toContain("sha256:");
  });

  it("formatSeeResult includes the error reason on failure", () => {
    const line = formatSeeResult({ ok: false, path: "/bad/path", error: "file not found" });
    expect(line).toContain("error: file not found");
  });
});
