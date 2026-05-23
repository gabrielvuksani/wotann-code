import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  formatMemoryDocument,
  shepherdMemoryFile,
  shouldRunMemoryShepherd,
  splitMemoryDocument,
} from "../../src/memory/memory-shepherd.js";

describe("memory shepherd", () => {
  it("splits baseline above separator from scratch below", () => {
    expect(splitMemoryDocument("stable\n---\ntemp note\n")).toEqual({
      baseline: "stable",
      scratch: "temp note",
      hadSeparator: true,
    });
    expect(formatMemoryDocument("stable\n")).toBe("stable\n---\n");
  });

  it("archives scratch and resets MEMORY.md to baseline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-shepherd-"));
    try {
      const memoryPath = join(dir, "MEMORY.md");
      writeFileSync(memoryPath, "baseline rule\n---\nscratch item\n");
      const result = await shepherdMemoryFile(memoryPath, {
        now: () => new Date("2026-05-19T00:00:00.000Z"),
      });
      expect(result.archived).toBe(true);
      expect(result.archivePath).toContain("MEMORY.md.2026-05-19T00-00-00-000Z.md");
      expect(readFileSync(memoryPath, "utf-8")).toBe("baseline rule\n---\n");
      expect(readFileSync(result.archivePath!, "utf-8")).toBe("scratch item\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds a separator without archiving when MEMORY.md has no scratch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-shepherd-"));
    try {
      const memoryPath = join(dir, "MEMORY.md");
      writeFileSync(memoryPath, "baseline only\n");
      const result = await shepherdMemoryFile(memoryPath);
      expect(result.archived).toBe(false);
      expect(readFileSync(memoryPath, "utf-8")).toBe("baseline only\n---\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses the three-hour default cadence helper", () => {
    expect(shouldRunMemoryShepherd(null, 1)).toBe(true);
    expect(shouldRunMemoryShepherd(0, 10_000)).toBe(false);
    expect(shouldRunMemoryShepherd(0, 3 * 60 * 60 * 1000)).toBe(true);
  });
});
