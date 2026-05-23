import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractImageAttachmentsFromPaste } from "../../src/ui/image-attachments.js";

const SAMPLE_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_DATA_URI = `data:image/png;base64,${SAMPLE_B64}`;

describe("TUI image attachment extraction", () => {
  it("extracts pasted data URI images without leaving base64 in the composer", () => {
    const result = extractImageAttachmentsFromPaste(`see this ${SAMPLE_DATA_URI}`);
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]?.dataUri).toBe(SAMPLE_DATA_URI);
    expect(result.attachments[0]?.mime).toBe("image/png");
    expect(result.remainingText).toBe("see this");
    expect(result.rejected).toEqual([]);
  });

  it("extracts pasted image file paths relative to the runtime working directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-tui-image-"));
    try {
      const imagePath = join(dir, "tiny.png");
      writeFileSync(imagePath, Buffer.from(SAMPLE_B64, "base64"));
      const result = extractImageAttachmentsFromPaste("tiny.png", dir);
      expect(result.attachments).toHaveLength(1);
      expect(result.attachments[0]?.path).toBe(imagePath);
      expect(result.attachments[0]?.dataUri).toBe(SAMPLE_DATA_URI);
      expect(result.remainingText).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects missing image paths instead of silently dropping them", () => {
    const result = extractImageAttachmentsFromPaste("missing.png", "/tmp");
    expect(result.attachments).toHaveLength(0);
    expect(result.rejected[0]).toContain("file does not exist");
  });
});
