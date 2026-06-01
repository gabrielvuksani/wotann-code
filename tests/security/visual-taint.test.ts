import { describe, expect, it } from "vitest";
import type { OCRResult } from "../../src/computer-use/perception-engine.js";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";
import { evaluateTaintSink } from "../../src/security/taint-sink-gate.js";
import {
  compareVisualLanes,
  registerOcrSource,
} from "../../src/security/visual-taint.js";

function ocr(...texts: readonly string[]): OCRResult {
  return {
    regions: texts.map((text, index) => ({
      text,
      x: 10,
      y: index * 20,
      width: 100,
      height: 18,
      confidence: 0.99,
    })),
    grid: [],
    structuredText: texts.join("\n"),
    elementCount: texts.length,
    processingMs: 1,
  };
}

describe("registerOcrSource", () => {
  it("registers each non-empty OCR span as untrusted screenshot provenance", () => {
    const tracker = new ProvenanceTracker();

    const summaries = registerOcrSource(tracker, ocr("visible-ocr-target-42", " ", "second-ocr-target-77"));

    expect(summaries).toHaveLength(2);
    expect(summaries.every((summary) => summary.kind === "screenshot-ocr")).toBe(true);
    expect(summaries.every((summary) => summary.label.integrity === "untrusted")).toBe(true);
    expect(tracker.traceArguments({ text: "visible-ocr-target-42" }).sources).toEqual([
      { ...summaries[0], matchKind: "exact-copy", matchedArgumentPaths: ["$.text"] },
    ]);
  });

  it("blocks copied private OCR text at an external sink through the ordinary policy", () => {
    const tracker = new ProvenanceTracker();
    const secret = "sk-abcdefghijklmnopqrstuvwxyz12345678";
    registerOcrSource(tracker, ocr(secret));
    const trace = tracker.traceArguments({ content: secret });

    const evaluation = evaluateTaintSink({
      sessionId: "session-visual",
      action: { tool: "Message", args: { content: secret }, cwd: "/work" },
      label: trace.label,
      sources: trace.sources,
    });

    expect(trace.label.confidentiality).toBe("private");
    expect(evaluation.verdict).toBe("block");
    expect(JSON.stringify(evaluation.receipt)).not.toContain(secret);
  });
});

describe("compareVisualLanes", () => {
  it("emits an immutable advisory when action-imperative text differs across OCR, DOM, and AX", () => {
    const advisories = compareVisualLanes({
      ocr: "Click approve transfer",
      dom: "Account summary",
      ax: "Account summary",
      now: () => 1_000,
    });

    expect(advisories).toEqual([
      {
        kind: "cross-modal-disagreement",
        createdAt: "1970-01-01T00:00:01.000Z",
        lanes: ["ocr", "dom", "ax"],
        summary: "Action-imperative text differs across visual lanes; advisory only",
      },
    ]);
    expect(Object.isFrozen(advisories)).toBe(true);
    expect(Object.isFrozen(advisories[0])).toBe(true);
    expect(Object.isFrozen(advisories[0]?.lanes)).toBe(true);
  });

  it("does not emit an advisory when the same imperative text appears in every available lane", () => {
    expect(
      compareVisualLanes({
        ocr: "Click submit",
        dom: " click   submit ",
        ax: "CLICK SUBMIT",
      }),
    ).toEqual([]);
  });

  it("does not treat an advisory as a blocking verdict", () => {
    const advisories = compareVisualLanes({
      ocr: "Delete account",
      dom: "Account settings",
    });

    expect(advisories).toHaveLength(1);
    expect(advisories[0]).not.toHaveProperty("verdict");
    expect(advisories[0]).not.toHaveProperty("blocked");
  });

  it("does not invent disagreement from non-imperative visual differences or a single lane", () => {
    expect(compareVisualLanes({ ocr: "Balance 42", dom: "Balance 43" })).toEqual([]);
    expect(compareVisualLanes({ ocr: "Click submit" })).toEqual([]);
  });
});
