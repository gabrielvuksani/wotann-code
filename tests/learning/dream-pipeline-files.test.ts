import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DreamPipeline } from "../../src/learning/dream-pipeline.js";
import { MemoryStore } from "../../src/memory/store.js";

describe("DreamPipeline phase file mirrors", () => {
  let tempDir: string | null = null;
  let store: MemoryStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("writes DREAMS.md, MEMORY.md, and per-phase memory/dreaming markdown files", () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-dream-files-"));
    store = new MemoryStore(join(tempDir, "memory.db"));
    store.insert({
      id: "entry-1",
      layer: "core_blocks",
      blockType: "project",
      key: "build-command",
      value: "Use npm run build after TypeScript changes.",
      verified: true,
    });

    const pipeline = new DreamPipeline(store, join(tempDir, "dreams"));
    const result = pipeline.runPipelineSync();
    const date = new Date().toISOString().slice(0, 10);

    expect(existsSync(result.diaryPath)).toBe(true);
    expect(existsSync(join(tempDir, "MEMORY.md"))).toBe(true);
    expect(readFileSync(join(tempDir, "MEMORY.md"), "utf-8")).toContain("Dream Consolidation");
    for (const phase of ["light", "rem", "deep"] as const) {
      const phasePath = join(tempDir, "memory", "dreaming", phase, `${date}.md`);
      expect(existsSync(phasePath)).toBe(true);
      expect(readFileSync(phasePath, "utf-8")).toContain("Dream Phase");
    }
  });
});
