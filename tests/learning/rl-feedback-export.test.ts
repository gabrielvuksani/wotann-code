import { describe, expect, it } from "vitest";

import {
  DEFAULT_EXPORT_OPTIONS,
  exportRlPairs,
  parseRlPairs,
  type CorrectionRecord,
} from "../../src/learning/rl-feedback-export.js";

const VALID: CorrectionRecord = {
  prompt: "Write a haiku about debugging",
  chosen: "Stack trace whispers / between two breakpoints I sit / bug reveals itself",
  rejected: "Bug.",
};

describe("rl-feedback-export", () => {
  describe("exportRlPairs", () => {
    it("emits one JSONL line per valid record", () => {
      const out = exportRlPairs([VALID]);
      expect(out.emittedCount).toBe(1);
      expect(out.jsonl.split("\n")).toHaveLength(1);
      expect(out.skipped).toHaveLength(0);
    });

    it("skips records missing chosen", () => {
      const partial: CorrectionRecord = { prompt: "test", rejected: "no" };
      const out = exportRlPairs([VALID, partial]);
      expect(out.emittedCount).toBe(1);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0]?.reason).toContain("chosen");
    });

    it("skips records where chosen equals rejected", () => {
      const useless: CorrectionRecord = {
        prompt: "test",
        chosen: "same",
        rejected: "same",
      };
      const out = exportRlPairs([useless]);
      expect(out.emittedCount).toBe(0);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0]?.reason).toContain("equals");
    });

    it("preserves metadata when present", () => {
      const withMeta: CorrectionRecord = {
        ...VALID,
        metadata: { sessionId: "abc-123", userId: "u-9" },
      };
      const out = exportRlPairs([withMeta]);
      const parsed = JSON.parse(out.jsonl);
      expect(parsed.metadata).toEqual({ sessionId: "abc-123", userId: "u-9" });
    });

    it("handles non-array input gracefully", () => {
      // Cast to test runtime guard
      const out = exportRlPairs(null as unknown as ReadonlyArray<CorrectionRecord>);
      expect(out.emittedCount).toBe(0);
      expect(out.skipped).toHaveLength(1);
    });

    it("emits a valid JSONL string for many records", () => {
      const arr: CorrectionRecord[] = [];
      for (let i = 0; i < 5; i++) {
        arr.push({ prompt: `p${i}`, chosen: `c${i}`, rejected: `r${i}` });
      }
      const out = exportRlPairs(arr);
      expect(out.emittedCount).toBe(5);
      const lines = out.jsonl.split("\n");
      expect(lines).toHaveLength(5);
      for (const l of lines) {
        const obj = JSON.parse(l);
        expect(typeof obj.prompt).toBe("string");
        expect(typeof obj.chosen).toBe("string");
        expect(typeof obj.rejected).toBe("string");
      }
    });

    it("strips whitespace by default", () => {
      const padded: CorrectionRecord = {
        prompt: "  trimmed  ",
        chosen: "  yes  ",
        rejected: "  no  ",
      };
      const out = exportRlPairs([padded]);
      const parsed = JSON.parse(out.jsonl);
      expect(parsed.prompt).toBe("trimmed");
      expect(parsed.chosen).toBe("yes");
      expect(parsed.rejected).toBe("no");
    });

    it("respects stripWhitespace=false", () => {
      const padded: CorrectionRecord = {
        prompt: "  raw  ",
        chosen: "  c  ",
        rejected: "  r  ",
      };
      const out = exportRlPairs([padded], { ...DEFAULT_EXPORT_OPTIONS, stripWhitespace: false });
      const parsed = JSON.parse(out.jsonl);
      expect(parsed.prompt).toBe("  raw  ");
    });
  });

  describe("parseRlPairs", () => {
    it("round-trips a single record", () => {
      const out = exportRlPairs([VALID]);
      const parsed = parseRlPairs(out.jsonl);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.prompt).toBe(VALID.prompt);
    });

    it("skips malformed lines", () => {
      const malformed = '{"prompt": "ok", "chosen": "c", "rejected": "r"}\n{not valid json}';
      const parsed = parseRlPairs(malformed);
      expect(parsed).toHaveLength(1);
    });

    it("returns empty for empty input", () => {
      expect(parseRlPairs("")).toHaveLength(0);
    });
  });
});
