/**
 * Round 64 wire test (zombie #25) — verifies that `summarizeDeck` +
 * `DeckSummary` from src/intelligence/learning-platform/ppt-generator.ts
 * are reachable through the already-wired
 * src/skills/anthropic-imports/pptx-writer.ts module.
 *
 * Before this wire, ppt-generator.ts had no production importer
 * outside its own test. With the wire, every consumer of the
 * pptx-writer (e.g. cli/orphan-wires/anthropic-write-cmd) can pull a
 * DeckSummary via `createPptxBufferWithSummary` without reaching
 * across into the intelligence layer.
 */
import { describe, it, expect } from "vitest";

import {
  createPptxBufferWithSummary,
  smokePptxPresentation,
  type DeckSummary,
  type PptxPresentation,
} from "../../src/skills/anthropic-imports/pptx-writer.js";
// And verify the underlying function is still importable from its
// canonical location — the wire is additive, not destructive.
import { summarizeDeck } from "../../src/intelligence/learning-platform/ppt-generator.js";

describe("Round 64 — ppt-generator DeckSummary wire", () => {
  it("createPptxBufferWithSummary returns buffer + summary", () => {
    const presentation = smokePptxPresentation();
    const { buffer, summary } = createPptxBufferWithSummary(presentation);

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    // PPTX files start with 'PK' (ZIP magic).
    expect(buffer[0]).toBe(0x50); // 'P'
    expect(buffer[1]).toBe(0x4b); // 'K'

    expect(summary.slideCount).toBe(2);
    // Smoke presentation has bullets ["alpha","beta","gamma","wrap-up"]
    expect(summary.bulletCount).toBe(4);
    expect(summary.hasMetadataTitle).toBe(true);
  });

  it("summary matches the canonical summarizeDeck output", () => {
    const presentation: PptxPresentation = {
      metadata: { title: "Test Deck" },
      slides: [
        { title: "S1", bullets: ["a", "b"] },
        { title: "S2", bullets: ["c"] },
        { title: "S3", bullets: [] },
      ],
    };
    const wiredResult = createPptxBufferWithSummary(presentation);
    const directSummary = summarizeDeck(presentation);
    expect(wiredResult.summary).toEqual(directSummary);
  });

  it("DeckSummary type re-export is reachable at compile time", () => {
    // Compile-time check: if the re-export breaks, this line fails.
    const s: DeckSummary = {
      slideCount: 1,
      bulletCount: 0,
      hasMetadataTitle: false,
    };
    expect(s.slideCount).toBe(1);
  });

  it("result is frozen to prevent mutation", () => {
    const result = createPptxBufferWithSummary(smokePptxPresentation());
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("metadata-less presentation reports hasMetadataTitle false", () => {
    const presentation: PptxPresentation = {
      metadata: {},
      slides: [{ title: "Only", bullets: [] }],
    };
    const { summary } = createPptxBufferWithSummary(presentation);
    expect(summary.hasMetadataTitle).toBe(false);
    expect(summary.slideCount).toBe(1);
    expect(summary.bulletCount).toBe(0);
  });
});
