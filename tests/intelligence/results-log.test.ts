import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  appendRow,
  applySimplicityCriterion,
  bestRunPerObjective,
  parseRow,
  readRows,
  serializeRow,
  type ResultRow,
} from "../../src/intelligence/research-loops/results-log.js";

function row(overrides: Partial<ResultRow> = {}): ResultRow {
  return {
    timestamp: "2026-05-10T01:00:00Z",
    runId: "run-1",
    objective: "improve recall",
    metric: 0.85,
    status: "kept",
    description: "tuned beam width",
    ...overrides,
  };
}

describe("results-log", () => {
  describe("serializeRow / parseRow", () => {
    it("round-trips a valid row", () => {
      const r = row();
      const line = serializeRow(r);
      const parsed = parseRow(line);
      expect(parsed.ok).toBe(true);
      expect(parsed.row).toEqual(r);
    });

    it("strips tabs and newlines from string fields", () => {
      const line = serializeRow(row({ description: "with\ttab\nand newline" }));
      const cols = line.split("\t");
      expect(cols).toHaveLength(6);
    });

    it("emits NaN for non-finite metric", () => {
      const line = serializeRow(row({ metric: Infinity }));
      expect(line.split("\t")[3]).toBe("NaN");
    });

    it("rejects malformed line (wrong column count)", () => {
      expect(parseRow("a\tb\tc").ok).toBe(false);
    });

    it("rejects empty line and comments", () => {
      expect(parseRow("").ok).toBe(false);
      expect(parseRow("# this is a comment").ok).toBe(false);
    });

    it("rejects non-finite metric in input", () => {
      const r = parseRow(["2026", "x", "obj", "NaN", "kept", "desc"].join("\t"));
      expect(r.ok).toBe(false);
    });

    it("rejects unknown status", () => {
      const r = parseRow(["2026", "x", "obj", "1", "maybe", "desc"].join("\t"));
      expect(r.ok).toBe(false);
    });
  });

  describe("appendRow / readRows", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await fs.mkdtemp(join(tmpdir(), "wotann-results-log-"));
    });
    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it("creates the file and parent dirs on first append", async () => {
      const path = join(dir, "nested", "subdir", "results.tsv");
      await appendRow(path, row());
      const stats = await fs.stat(path);
      expect(stats.isFile()).toBe(true);
    });

    it("appends multiple rows and reads them back in order", async () => {
      const path = join(dir, "results.tsv");
      await appendRow(path, row({ runId: "r1", metric: 0.5 }));
      await appendRow(path, row({ runId: "r2", metric: 0.7 }));
      await appendRow(path, row({ runId: "r3", metric: 0.6 }));
      const result = await readRows(path);
      expect(result.errors).toHaveLength(0);
      expect(result.rows.map((r) => r.runId)).toEqual(["r1", "r2", "r3"]);
    });

    it("returns empty for non-existent file (no throw)", async () => {
      const r = await readRows(join(dir, "missing.tsv"));
      expect(r.rows).toHaveLength(0);
      expect(r.errors).toHaveLength(0);
    });

    it("collects errors for malformed lines without dropping good ones", async () => {
      const path = join(dir, "results.tsv");
      await appendRow(path, row({ runId: "r1" }));
      await fs.appendFile(path, "this is junk\n", "utf8");
      await appendRow(path, row({ runId: "r3" }));
      const r = await readRows(path);
      expect(r.rows).toHaveLength(2);
      expect(r.errors).toHaveLength(1);
    });
  });

  describe("simplicity-criterion gate", () => {
    it("prefers higher metric when metrics differ", () => {
      const better = row({ metric: 0.9 });
      const worse = row({ metric: 0.5 });
      expect(applySimplicityCriterion(better, worse)).toBe(better);
      expect(applySimplicityCriterion(worse, better)).toBe(better);
    });

    it("prefers shorter description on metric tie", () => {
      const a = row({ description: "tiny" });
      const b = row({ description: "much longer description than tiny" });
      expect(applySimplicityCriterion(a, b)).toBe(a);
    });

    it("prefers earlier timestamp on full tie", () => {
      const earlier = row({ timestamp: "2026-05-10T00:00:00Z", description: "x" });
      const later = row({ timestamp: "2026-05-10T01:00:00Z", description: "x" });
      expect(applySimplicityCriterion(earlier, later)).toBe(earlier);
    });
  });

  describe("bestRunPerObjective", () => {
    it("returns one keeper per objective", () => {
      const rows: readonly ResultRow[] = [
        row({ runId: "r1", objective: "A", metric: 0.5 }),
        row({ runId: "r2", objective: "A", metric: 0.7 }),
        row({ runId: "r3", objective: "B", metric: 0.4 }),
      ];
      const best = bestRunPerObjective(rows);
      expect(best).toHaveLength(2);
      const a = best.find((r) => r.objective === "A");
      expect(a?.runId).toBe("r2");
    });

    it("excludes crashed/skipped rows", () => {
      const rows: readonly ResultRow[] = [
        row({ runId: "r1", objective: "A", status: "crashed", metric: 0.9 }),
        row({ runId: "r2", objective: "A", status: "kept", metric: 0.5 }),
      ];
      const best = bestRunPerObjective(rows);
      expect(best).toHaveLength(1);
      expect(best[0]?.runId).toBe("r2");
    });
  });
});
