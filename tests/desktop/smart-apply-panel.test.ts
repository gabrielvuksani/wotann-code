import { describe, expect, it } from "vitest";

import {
  acceptCurrent,
  editCurrent,
  initSmartApplyState,
  render,
  skipCurrent,
  type PatchEntry,
} from "../../src/desktop/smart-apply-panel.js";

const PATCHES: ReadonlyArray<PatchEntry> = Object.freeze([
  {
    id: "p1",
    path: "src/a.ts",
    beforeText: "let x = 1;",
    afterText: "const x = 1;",
    summary: "Use const",
  },
  {
    id: "p2",
    path: "src/b.ts",
    beforeText: "var y = 2;",
    afterText: "const y = 2;",
    summary: "Use const",
  },
  {
    id: "p3",
    path: "src/c.ts",
    beforeText: "function f(){}",
    afterText: "const f = () => {};",
    summary: "Arrow",
  },
]);

describe("smart-apply-panel", () => {
  describe("initSmartApplyState", () => {
    it("starts at index 0 with non-empty queue", () => {
      const s = initSmartApplyState(PATCHES);
      expect(s.currentIdx).toBe(0);
      expect(s.appliedIds.size).toBe(0);
      expect(s.skippedIds.size).toBe(0);
    });

    it("returns currentIdx=-1 for empty queue", () => {
      const s = initSmartApplyState([]);
      expect(s.currentIdx).toBe(-1);
    });
  });

  describe("acceptCurrent", () => {
    it("marks current as applied and advances to next", () => {
      const s0 = initSmartApplyState(PATCHES);
      const s1 = acceptCurrent(s0);
      expect(s1.appliedIds.has("p1")).toBe(true);
      expect(s1.currentIdx).toBe(1);
    });

    it("does not mutate input state", () => {
      const s0 = initSmartApplyState(PATCHES);
      const beforeSize = s0.appliedIds.size;
      acceptCurrent(s0);
      expect(s0.appliedIds.size).toBe(beforeSize);
    });

    it("walks through all patches", () => {
      let s = initSmartApplyState(PATCHES);
      s = acceptCurrent(s);
      s = acceptCurrent(s);
      s = acceptCurrent(s);
      expect(s.appliedIds.size).toBe(3);
      expect(s.currentIdx).toBe(-1);
    });
  });

  describe("skipCurrent", () => {
    it("marks current as skipped and advances", () => {
      const s0 = initSmartApplyState(PATCHES);
      const s1 = skipCurrent(s0);
      expect(s1.skippedIds.has("p1")).toBe(true);
      expect(s1.currentIdx).toBe(1);
    });

    it("supports mixed accept and skip", () => {
      let s = initSmartApplyState(PATCHES);
      s = acceptCurrent(s); // p1 applied
      s = skipCurrent(s); // p2 skipped
      s = acceptCurrent(s); // p3 applied
      expect(s.appliedIds.size).toBe(2);
      expect(s.skippedIds.size).toBe(1);
      expect(s.currentIdx).toBe(-1);
    });
  });

  describe("editCurrent", () => {
    it("replaces afterText for current entry only", () => {
      const s0 = initSmartApplyState(PATCHES);
      const s1 = editCurrent(s0, "// edited");
      const e0 = s1.queue[0];
      const e1 = s1.queue[1];
      expect(e0?.afterText).toBe("// edited");
      expect(e1?.afterText).toBe("const y = 2;"); // unchanged
    });

    it("does NOT advance currentIdx", () => {
      const s0 = initSmartApplyState(PATCHES);
      const s1 = editCurrent(s0, "edited");
      expect(s1.currentIdx).toBe(0);
    });
  });

  describe("render", () => {
    it("reports correct progress at start", () => {
      const s = initSmartApplyState(PATCHES);
      const r = render(s);
      expect(r.totalCount).toBe(3);
      expect(r.appliedCount).toBe(0);
      expect(r.skippedCount).toBe(0);
      expect(r.remainingCount).toBe(3);
      expect(r.progressPct).toBe(0);
      expect(r.done).toBe(false);
      expect(r.currentEntry?.id).toBe("p1");
    });

    it("reports done=true when queue exhausted", () => {
      let s = initSmartApplyState(PATCHES);
      s = acceptCurrent(s);
      s = acceptCurrent(s);
      s = acceptCurrent(s);
      const r = render(s);
      expect(r.done).toBe(true);
      expect(r.progressPct).toBe(100);
      expect(r.currentEntry).toBeNull();
    });

    it("reports done=true for empty queue", () => {
      const s = initSmartApplyState([]);
      const r = render(s);
      expect(r.done).toBe(true);
      expect(r.progressPct).toBe(100);
    });
  });

  describe("immutability", () => {
    it("returned states are frozen", () => {
      const s0 = initSmartApplyState(PATCHES);
      expect(Object.isFrozen(s0)).toBe(true);
      const s1 = acceptCurrent(s0);
      expect(Object.isFrozen(s1)).toBe(true);
    });
  });
});
