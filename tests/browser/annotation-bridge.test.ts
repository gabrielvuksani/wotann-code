/**
 * Tests for src/browser/annotation-bridge.ts.
 *
 * Covers:
 *   - Per-instance state isolation (QB#7) — two sessions don't share
 *   - Honest-stub behavior (QB#3) — unknown ids/tabs return false / []
 *   - Fail-loud behavior (QB#10) — empty inputs throw
 *   - Markdown rendering for the agent
 *   - JSON-roundtrip via serialize()
 */

import { describe, expect, it } from "vitest";

import {
  AnnotationSession,
  createAnnotationSession,
  formatAnnotationsForAgent,
  type BrowserAnnotation,
} from "../../src/browser/annotation-bridge.js";

describe("annotation-bridge — session creation", () => {
  it("createAnnotationSession returns a fresh, empty session", () => {
    const sess = createAnnotationSession();
    expect(sess.listAnnotations("tab1")).toEqual([]);
    expect(sess.listAll()).toEqual([]);
  });

  it("two sessions are isolated — QB#7 per-instance state", () => {
    const sess1 = new AnnotationSession();
    const sess2 = new AnnotationSession();
    sess1.addAnnotation({
      tabId: "tab_a",
      target: { kind: "selector", selector: "#hero" },
      instruction: "make this bolder",
    });
    expect(sess1.listAll().length).toBe(1);
    expect(sess2.listAll().length).toBe(0);
  });
});

describe("annotation-bridge — addAnnotation", () => {
  it("creates an annotation with a fresh id and ISO timestamp", () => {
    const sess = createAnnotationSession();
    const ann = sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: ".cta" },
      instruction: "move this up",
    });
    expect(ann.id).toMatch(/^ann_/);
    expect(ann.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(ann.instruction).toBe("move this up");
    expect(ann.target.kind).toBe("selector");
  });

  it("supports bbox targets (cross-origin / remote browser fallback)", () => {
    const sess = createAnnotationSession();
    const ann = sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "bbox", x: 100, y: 200, w: 50, h: 30 },
      instruction: "this needs more padding",
    });
    expect(ann.target).toEqual({ kind: "bbox", x: 100, y: 200, w: 50, h: 30 });
  });

  it("preserves optional screenshot when provided", () => {
    const sess = createAnnotationSession();
    const ann = sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#x" },
      instruction: "x",
      screenshot: "iVBORw0KGgo=",
    });
    expect(ann.screenshot).toBe("iVBORw0KGgo=");
  });

  it("multiple annotations accumulate on the same tab", () => {
    const sess = createAnnotationSession();
    sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#a" },
      instruction: "first",
    });
    sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#b" },
      instruction: "second",
    });
    const list = sess.listAnnotations("tab1");
    expect(list.length).toBe(2);
    expect(list[0]?.instruction).toBe("first");
    expect(list[1]?.instruction).toBe("second");
  });

  it("throws on empty tabId — QB#10 fail loud", () => {
    const sess = createAnnotationSession();
    expect(() =>
      sess.addAnnotation({
        tabId: "",
        target: { kind: "selector", selector: "#x" },
        instruction: "x",
      }),
    ).toThrow(/tabId/);
  });

  it("throws on whitespace-only instruction — QB#10 fail loud", () => {
    const sess = createAnnotationSession();
    expect(() =>
      sess.addAnnotation({
        tabId: "tab1",
        target: { kind: "selector", selector: "#x" },
        instruction: "   ",
      }),
    ).toThrow(/instruction/);
  });

  it("throws on empty selector target — QB#10 fail loud", () => {
    const sess = createAnnotationSession();
    expect(() =>
      sess.addAnnotation({
        tabId: "tab1",
        target: { kind: "selector", selector: "" },
        instruction: "x",
      }),
    ).toThrow(/selector/);
  });
});

describe("annotation-bridge — removeAnnotation", () => {
  it("removes an existing annotation and returns true", () => {
    const sess = createAnnotationSession();
    const ann = sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#x" },
      instruction: "x",
    });
    expect(sess.removeAnnotation(ann.id)).toBe(true);
    expect(sess.listAnnotations("tab1")).toEqual([]);
  });

  it("returns false on unknown id — QB#3 honest stub", () => {
    const sess = createAnnotationSession();
    expect(sess.removeAnnotation("ann_nonexistent")).toBe(false);
  });

  it("only removes the matching annotation, leaves siblings intact", () => {
    const sess = createAnnotationSession();
    const a = sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#a" },
      instruction: "a",
    });
    sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#b" },
      instruction: "b",
    });
    expect(sess.removeAnnotation(a.id)).toBe(true);
    const remaining = sess.listAnnotations("tab1");
    expect(remaining.length).toBe(1);
    expect(remaining[0]?.instruction).toBe("b");
  });
});

describe("annotation-bridge — queries", () => {
  it("listAnnotations returns [] for unknown tab — QB#3 honest stub", () => {
    const sess = createAnnotationSession();
    expect(sess.listAnnotations("tab_nonexistent")).toEqual([]);
  });

  it("listAll spans tabs and is sorted by timestamp", async () => {
    const sess = createAnnotationSession();
    const a1 = sess.addAnnotation({
      tabId: "tab_a",
      target: { kind: "selector", selector: "#a" },
      instruction: "first",
    });
    // Small wait to ensure deterministic ordering by ISO timestamp.
    await new Promise((r) => setTimeout(r, 5));
    const b1 = sess.addAnnotation({
      tabId: "tab_b",
      target: { kind: "selector", selector: "#b" },
      instruction: "second",
    });
    const all = sess.listAll();
    expect(all.length).toBe(2);
    expect(all[0]?.id).toBe(a1.id);
    expect(all[1]?.id).toBe(b1.id);
  });

  it("listAnnotations returned array is frozen (immutable)", () => {
    const sess = createAnnotationSession();
    sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#x" },
      instruction: "x",
    });
    const list = sess.listAnnotations("tab1");
    expect(Object.isFrozen(list)).toBe(true);
  });
});

describe("annotation-bridge — serialize", () => {
  it("produces a versioned, JSON-safe snapshot", () => {
    const sess = createAnnotationSession();
    sess.addAnnotation({
      tabId: "tab1",
      target: { kind: "selector", selector: "#hero" },
      instruction: "bolder",
    });
    const snap = sess.serialize();
    expect(snap.version).toBe(1);
    expect(snap.tabs["tab1"]?.length).toBe(1);
    // JSON round-trip must succeed without a custom reviver.
    const round = JSON.parse(JSON.stringify(snap));
    expect(round.tabs.tab1[0].instruction).toBe("bolder");
  });

  it("empty session serializes to { version, tabs: {} }", () => {
    const sess = createAnnotationSession();
    const snap = sess.serialize();
    expect(snap).toEqual({ version: 1, tabs: {} });
  });
});

describe("annotation-bridge — formatAnnotationsForAgent", () => {
  it("renders a markdown block one bullet per annotation", () => {
    const annotations: readonly BrowserAnnotation[] = [
      {
        id: "ann_1",
        tabId: "tab1",
        target: { kind: "selector", selector: ".cta" },
        instruction: "move this up",
        timestamp: "2026-05-02T00:00:00.000Z",
      },
      {
        id: "ann_2",
        tabId: "tab1",
        target: { kind: "bbox", x: 10, y: 20, w: 30, h: 40 },
        instruction: "make it bolder",
        timestamp: "2026-05-02T00:00:01.000Z",
      },
    ];
    const md = formatAnnotationsForAgent(annotations);
    expect(md).toContain("## User Annotations");
    expect(md).toContain("`.cta`");
    expect(md).toContain('"move this up"');
    expect(md).toContain("bbox(10,20,30x40)");
    expect(md).toContain('"make it bolder"');
  });

  it("returns empty string on empty input — splice-safe", () => {
    expect(formatAnnotationsForAgent([])).toBe("");
  });
});
