import { describe, expect, it } from "vitest";
import {
  checkAnyEscalation,
  checkEscalation,
  compactErrors,
  createCounter,
  recordOutcome,
  resetAll,
  resetTool,
} from "../../src/intelligence/consecutive-error-counter.js";

describe("consecutive-error-counter", () => {
  describe("createCounter", () => {
    it("defaults to threshold 3 (12-factor recommendation)", () => {
      const c = createCounter();
      expect(c.threshold).toBe(3);
    });

    it("respects custom threshold", () => {
      const c = createCounter({ threshold: 5 });
      expect(c.threshold).toBe(5);
    });

    it("clamps threshold to >= 1", () => {
      const c = createCounter({ threshold: 0 });
      expect(c.threshold).toBe(1);
    });

    it("returns frozen state", () => {
      expect(Object.isFrozen(createCounter())).toBe(true);
    });
  });

  describe("recordOutcome", () => {
    it("increments counter on error", () => {
      let c = createCounter({ threshold: 5 });
      c = recordOutcome(c, "fetch", "rate-limited");
      c = recordOutcome(c, "fetch", "rate-limited");
      expect(c.counts.get("fetch")).toBe(2);
    });

    it("resets counter on success", () => {
      let c = createCounter({ threshold: 5 });
      c = recordOutcome(c, "fetch", "rate-limited");
      c = recordOutcome(c, "fetch", "rate-limited");
      c = recordOutcome(c, "fetch"); // no error = success
      expect(c.counts.has("fetch")).toBe(false);
    });

    it("tracks per-tool independently", () => {
      let c = createCounter();
      c = recordOutcome(c, "fetch", "err1");
      c = recordOutcome(c, "write_file", "err2");
      c = recordOutcome(c, "fetch", "err1");
      expect(c.counts.get("fetch")).toBe(2);
      expect(c.counts.get("write_file")).toBe(1);
    });

    it("stores the latest error message", () => {
      let c = createCounter();
      c = recordOutcome(c, "fetch", "err v1");
      c = recordOutcome(c, "fetch", "err v2");
      expect(c.lastErrors.get("fetch")).toBe("err v2");
    });

    it("returns a NEW state (immutable)", () => {
      const c0 = createCounter();
      const c1 = recordOutcome(c0, "fetch", "err");
      expect(c0).not.toBe(c1);
      expect(c0.counts.has("fetch")).toBe(false);
      expect(c1.counts.has("fetch")).toBe(true);
    });
  });

  describe("checkEscalation", () => {
    it("returns continue when below threshold", () => {
      let c = createCounter({ threshold: 3 });
      c = recordOutcome(c, "fetch", "err");
      const d = checkEscalation(c, "fetch");
      expect(d.action).toBe("continue");
    });

    it("returns escalate when at or above threshold", () => {
      let c = createCounter({ threshold: 2 });
      c = recordOutcome(c, "fetch", "first error");
      c = recordOutcome(c, "fetch", "second error");
      const d = checkEscalation(c, "fetch");
      expect(d.action).toBe("escalate");
      if (d.action === "escalate") {
        expect(d.errorCount).toBe(2);
        expect(d.lastError).toBe("second error");
        expect(d.toolName).toBe("fetch");
      }
    });

    it("returns continue for tools that have never errored", () => {
      const c = createCounter();
      const d = checkEscalation(c, "untouched");
      expect(d.action).toBe("continue");
    });
  });

  describe("checkAnyEscalation", () => {
    it("returns continue when no tool crossed threshold", () => {
      let c = createCounter({ threshold: 3 });
      c = recordOutcome(c, "fetch", "err");
      c = recordOutcome(c, "write", "err");
      expect(checkAnyEscalation(c).action).toBe("continue");
    });

    it("returns escalate for the FIRST tool over threshold", () => {
      let c = createCounter({ threshold: 2 });
      c = recordOutcome(c, "fetch", "err");
      c = recordOutcome(c, "write", "wfail");
      c = recordOutcome(c, "write", "wfail");
      const d = checkAnyEscalation(c);
      expect(d.action).toBe("escalate");
    });
  });

  describe("resetTool / resetAll", () => {
    it("resetTool clears one tool only", () => {
      let c = createCounter();
      c = recordOutcome(c, "fetch", "err");
      c = recordOutcome(c, "write", "err");
      c = resetTool(c, "fetch");
      expect(c.counts.has("fetch")).toBe(false);
      expect(c.counts.has("write")).toBe(true);
    });

    it("resetAll clears every tool", () => {
      let c = createCounter();
      c = recordOutcome(c, "fetch", "err");
      c = recordOutcome(c, "write", "err");
      c = resetAll(c);
      expect(c.counts.size).toBe(0);
    });
  });

  describe("compactErrors", () => {
    it("returns empty string when no errors", () => {
      expect(compactErrors(createCounter())).toBe("");
    });

    it("formats each tool on one line", () => {
      let c = createCounter();
      c = recordOutcome(c, "fetch", "rate limited");
      c = recordOutcome(c, "fetch", "rate limited");
      const out = compactErrors(c);
      expect(out).toContain("fetch");
      expect(out).toContain("2x");
      expect(out).toContain("rate limited");
    });

    it("truncates long error messages", () => {
      let c = createCounter();
      const longErr = "x".repeat(500);
      c = recordOutcome(c, "fetch", longErr);
      const out = compactErrors(c);
      expect(out.length).toBeLessThan(500);
      expect(out).toContain("...");
    });
  });
});
