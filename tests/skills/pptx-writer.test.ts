import { describe, it, expect } from "vitest";
import {
  createPptxBuffer,
  smokePptxPresentation,
  type PptxPresentation,
} from "../../src/skills/anthropic-imports/pptx-writer.js";

describe("pptx-writer", () => {
  it("emits a buffer that begins with the ZIP magic bytes", () => {
    const buf = createPptxBuffer(smokePptxPresentation());
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  it("ends with the EOCD signature", () => {
    const buf = createPptxBuffer(smokePptxPresentation());
    const eocdOffset = buf.length - 22;
    expect(buf[eocdOffset]).toBe(0x50);
    expect(buf[eocdOffset + 1]).toBe(0x4b);
    expect(buf[eocdOffset + 2]).toBe(0x05);
    expect(buf[eocdOffset + 3]).toBe(0x06);
  });

  it("contains all required Open XML parts", () => {
    const buf = createPptxBuffer(smokePptxPresentation());
    const ascii = buf.toString("binary");
    expect(ascii).toContain("[Content_Types].xml");
    expect(ascii).toContain("_rels/.rels");
    expect(ascii).toContain("ppt/presentation.xml");
    expect(ascii).toContain("ppt/_rels/presentation.xml.rels");
    expect(ascii).toContain("ppt/slideLayouts/slideLayout1.xml");
    expect(ascii).toContain("ppt/slideMasters/slideMaster1.xml");
    expect(ascii).toContain("ppt/theme/theme1.xml");
    expect(ascii).toContain("ppt/slides/slide1.xml");
    expect(ascii).toContain("ppt/slides/slide2.xml");
  });

  it("rejects an empty presentation", () => {
    const bad: PptxPresentation = { metadata: {}, slides: [] };
    expect(() => createPptxBuffer(bad)).toThrow(/at least one slide/);
  });

  it("rejects a slide without a string title", () => {
    const bad = {
      metadata: {},
      slides: [{ title: 1 as unknown as string, bullets: [] }],
    } as PptxPresentation;
    expect(() => createPptxBuffer(bad)).toThrow(/title must be a string/);
  });

  it("rejects a slide where bullets is not an array", () => {
    const bad = {
      metadata: {},
      slides: [{ title: "x", bullets: null as unknown as readonly string[] }],
    } as PptxPresentation;
    expect(() => createPptxBuffer(bad)).toThrow(/bullets must be an array/);
  });

  it("emits one slide entry per slide", () => {
    const deck: PptxPresentation = {
      metadata: {},
      slides: [
        { title: "a", bullets: ["1"] },
        { title: "b", bullets: ["2"] },
        { title: "c", bullets: ["3"] },
      ],
    };
    const buf = createPptxBuffer(deck);
    const ascii = buf.toString("binary");
    expect(ascii).toContain("ppt/slides/slide1.xml");
    expect(ascii).toContain("ppt/slides/slide2.xml");
    expect(ascii).toContain("ppt/slides/slide3.xml");
  });

  it("smoke presentation produces a non-trivial output", () => {
    const buf = createPptxBuffer(smokePptxPresentation());
    expect(buf.length).toBeGreaterThan(800);
    expect(buf.length).toBeLessThan(50_000);
  });
});
