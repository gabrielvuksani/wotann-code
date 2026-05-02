/**
 * Tests for src/intelligence/perception/element-resolver.ts.
 *
 * Verifies the no-llm honest-stub path + DOM fallback ranking +
 * candidateToClickPoint geometry.
 */
import { describe, expect, it, vi } from "vitest";
import {
  candidateToClickPoint,
  type ElementCandidate,
  labelMatchScore,
  type LLMResolver,
  rankCandidates,
  resolveBySnapshot,
  resolveElement,
  tokenizeDescription,
} from "../../../src/intelligence/perception/element-resolver.js";

describe("element-resolver", () => {
  it("tokenizeDescription strips stop-words", () => {
    expect(tokenizeDescription("Click the blue Submit button")).toEqual(["blue", "submit"]);
  });

  it("labelMatchScore returns proportion of description tokens hit", () => {
    expect(labelMatchScore("Submit Form", "the Submit button")).toBe(1);
    expect(labelMatchScore("Cancel Action", "the Submit button")).toBe(0);
  });

  it("rankCandidates sorts by confidence desc, label-len ascending tie-break", () => {
    const a: ElementCandidate = { bbox: { x: 0, y: 0, w: 1, h: 1 }, confidence: 0.5, label: "abc", source: "dom" };
    const b: ElementCandidate = { bbox: { x: 0, y: 0, w: 1, h: 1 }, confidence: 0.9, label: "x", source: "dom" };
    const c: ElementCandidate = { bbox: { x: 0, y: 0, w: 1, h: 1 }, confidence: 0.5, label: "ab", source: "dom" };
    const out = rankCandidates([a, b, c]);
    expect(out[0]).toBe(b); // highest confidence
    expect(out[1]).toBe(c); // shorter label wins tie
  });

  it("returns no-llm when no resolver and no snapshot", async () => {
    const r = await resolveElement(
      { screenshot: new Uint8Array([1, 2, 3]), description: "Submit button" },
      null
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no-llm");
  });

  it("returns empty-input for empty description", async () => {
    const r = await resolveElement(
      { screenshot: new Uint8Array([1, 2, 3]), description: "" },
      null
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("empty-input");
  });

  it("falls back to snapshot label-match when no LLM", async () => {
    const r = await resolveElement(
      {
        screenshot: null,
        description: "Submit button",
        snapshot: [
          { label: "Submit", bbox: { x: 5, y: 5, w: 50, h: 20 } },
          { label: "Cancel", bbox: { x: 70, y: 5, w: 50, h: 20 } },
        ],
      },
      null
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.candidates[0]?.label).toBe("Submit");
      expect(r.candidates[0]?.source).toBe("label-match");
    }
  });

  it("uses LLM resolver when provided and LLM returns candidates", async () => {
    const llm: LLMResolver = {
      resolve: vi.fn(async () => [
        {
          bbox: { x: 100, y: 200, w: 80, h: 30 },
          confidence: 0.95,
          label: "Submit",
          source: "llm" as const,
        },
      ]),
    };
    const r = await resolveElement(
      { screenshot: new Uint8Array([1, 2]), description: "Submit button" },
      llm
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.candidates[0]?.confidence).toBe(0.95);
  });

  it("LLM error falls back to snapshot match if any", async () => {
    const llm: LLMResolver = {
      resolve: vi.fn(async () => {
        throw new Error("network");
      }),
    };
    const r = await resolveElement(
      {
        screenshot: new Uint8Array([1]),
        description: "Submit",
        snapshot: [{ label: "Submit", bbox: { x: 1, y: 2, w: 30, h: 10 } }],
      },
      llm
    );
    expect(r.ok).toBe(true);
  });

  it("LLM error with no snapshot returns llm-error", async () => {
    const llm: LLMResolver = {
      resolve: vi.fn(async () => {
        throw new Error("network");
      }),
    };
    const r = await resolveElement(
      { screenshot: new Uint8Array([1]), description: "Submit" },
      llm
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("llm-error");
      expect(r.detail).toBe("network");
    }
  });

  it("resolveBySnapshot returns ranked candidates", () => {
    const out = resolveBySnapshot({
      screenshot: null,
      description: "blue Submit",
      snapshot: [
        { label: "Submit Form", bbox: { x: 0, y: 0, w: 10, h: 10 } },
        { label: "Cancel", bbox: { x: 10, y: 10, w: 10, h: 10 } },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.label).toBe("Submit Form");
  });

  it("candidateToClickPoint returns the bbox center, integer-rounded", () => {
    const c: ElementCandidate = {
      bbox: { x: 10, y: 20, w: 30, h: 40 },
      confidence: 0.5,
      source: "dom",
    };
    expect(candidateToClickPoint(c)).toEqual({ x: 25, y: 40 });
  });
});
