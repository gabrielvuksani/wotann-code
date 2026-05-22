import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPreviewBundle, validatePreviewBundle } from "../../src/intelligence/preview-loop.js";

let tempDir = "";

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = "";
});

describe("preview-loop", () => {
  it("builds hashed previews for generated artifacts", () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-preview-"));
    mkdirSync(join(tempDir, "out"), { recursive: true });
    writeFileSync(join(tempDir, "out", "README.md"), "# Generated\nUse this CLI.\n");
    writeFileSync(join(tempDir, "out", "pixel.png"), Buffer.from([0x89, 0x50, 0x00, 0x47]));

    const bundle = buildPreviewBundle(tempDir, ["out/README.md", "out/pixel.png"]);

    expect(bundle.artifacts[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(bundle.artifacts[0]?.kind).toBe("text");
    expect(bundle.artifacts[1]?.kind).toBe("binary");
  });

  it("validates required content and size limits", () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-preview-"));
    writeFileSync(join(tempDir, "README.md"), "# Generated\nUse this CLI.\n");
    const bundle = buildPreviewBundle(tempDir, ["README.md"]);

    expect(
      validatePreviewBundle(bundle, [
        { path: "README.md", mustContain: "Use this CLI", nonEmpty: true, maxBytes: 100 },
      ]).ok,
    ).toBe(true);
    expect(
      validatePreviewBundle(bundle, [{ path: "README.md", mustContain: "missing" }]).issues[0]
        ?.message,
    ).toContain("missing");
  });
});
