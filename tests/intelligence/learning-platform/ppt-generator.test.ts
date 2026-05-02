import { describe, it, expect } from "vitest";
import {
  buildOutlineDeck,
  buildTitleListDeck,
  withSectionDividers,
  parseFlatOutline,
  summarizeDeck,
} from "../../../src/intelligence/learning-platform/ppt-generator.js";

describe("ppt-generator", () => {
  it("buildOutlineDeck produces one slide per section", () => {
    const deck = buildOutlineDeck(
      [
        { title: "S1", bullets: ["a", "b"] },
        { title: "S2", bullets: ["c"] },
      ],
      { title: "Test" },
    );
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0]?.title).toBe("S1");
    expect(deck.slides[0]?.bullets).toEqual(["a", "b"]);
  });

  it("rejects empty outline / titles", () => {
    expect(() => buildOutlineDeck([])).toThrow();
    expect(() => buildTitleListDeck([])).toThrow();
  });

  it("buildTitleListDeck creates bulletless slides", () => {
    const deck = buildTitleListDeck(["A", "B", "C"]);
    expect(deck.slides).toHaveLength(3);
    for (const s of deck.slides) expect(s.bullets).toEqual([]);
  });

  it("withSectionDividers inserts dividers every N slides", () => {
    const slides = [
      { title: "1", bullets: [] },
      { title: "2", bullets: [] },
      { title: "3", bullets: [] },
      { title: "4", bullets: [] },
    ];
    const out = withSectionDividers(slides, 2, (i) => `Group ${i}`);
    // 4 slides + 1 divider after slide 2 = 5
    expect(out).toHaveLength(5);
    expect(out[2]?.title).toBe("Group 1");
  });

  it("withSectionDividers throws on bad groupSize", () => {
    expect(() => withSectionDividers([], 0, () => "x")).toThrow(/groupSize/);
    expect(() => withSectionDividers([], -1, () => "x")).toThrow(/groupSize/);
  });

  it("parseFlatOutline handles ## headings and bullet prefixes", () => {
    const text = `
## Intro
- one
- two

## Body
* alpha
beta
`;
    const sections = parseFlatOutline(text);
    expect(sections).toHaveLength(2);
    expect(sections[0]?.title).toBe("Intro");
    expect(sections[0]?.bullets).toEqual(["one", "two"]);
    expect(sections[1]?.bullets).toEqual(["alpha", "beta"]);
  });

  it("summarizeDeck counts slides + bullets + metadata", () => {
    const deck = buildOutlineDeck(
      [
        { title: "A", bullets: ["x", "y", "z"] },
        { title: "B", bullets: [] },
      ],
      { title: "T" },
    );
    const s = summarizeDeck(deck);
    expect(s.slideCount).toBe(2);
    expect(s.bulletCount).toBe(3);
    expect(s.hasMetadataTitle).toBe(true);
  });
});
