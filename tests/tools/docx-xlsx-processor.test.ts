import { describe, expect, it } from "vitest";

import { isLikelyDocx } from "../../src/tools/docx-processor.js";
import { isLikelyXlsx } from "../../src/tools/xlsx-processor.js";

// Minimal DOCX/XLSX zip starts with PK\x03\x04. We don't have a real
// office fixture, but the magic-byte sniff is a structural test we
// CAN run without unzip + a real file. Build a tiny in-memory ZIP
// header and write it to a temp file.

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("docx + xlsx processor magic-byte sniff", () => {
  it("isLikelyDocx returns true for a file starting with PK\\x03\\x04", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-docx-"));
    try {
      const path = join(dir, "fake.docx");
      // Minimal central-directory-only zip header (truncated, but
      // the sniff only looks at the first 4 bytes).
      writeFileSync(path, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
      expect(isLikelyDocx(path)).toBe(true);
      expect(isLikelyXlsx(path)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects non-zip files", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-docx-"));
    try {
      const path = join(dir, "fake.docx");
      writeFileSync(path, "Not a zip file at all");
      expect(isLikelyDocx(path)).toBe(false);
      expect(isLikelyXlsx(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns false for a missing file (no exception)", () => {
    expect(isLikelyDocx("/nonexistent/path/file.docx")).toBe(false);
    expect(isLikelyXlsx("/nonexistent/path/file.xlsx")).toBe(false);
  });
});
