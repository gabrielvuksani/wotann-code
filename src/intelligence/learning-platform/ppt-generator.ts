/**
 * ppt-generator — bullet-list & title-list scaffolding helpers.
 *
 * Thin DOMAIN-LAYER wrapper over `src/skills/anthropic-imports/pptx-writer`.
 * The writer emits the raw .pptx bytes; this module composes higher-level
 * scaffolds that humans actually want — outline-from-bullets, section
 * dividers, title-list decks.
 *
 * Pure functions. The writer module is the side-effecting boundary; we
 * stay above it.
 *
 * Pattern source: hugohe3/ppt-master (PowerPoint generator) — we ported
 * the *scaffolding* idea, not their code.
 */

import type {
  PptxPresentation,
  PptxSlide,
  PptxMetadata,
} from "../../skills/anthropic-imports/pptx-writer.js";

/** Outline node — a section title plus its bullet points. */
export interface OutlineSection {
  readonly title: string;
  readonly bullets: readonly string[];
}

/** Build a presentation from an array of outline sections. */
export function buildOutlineDeck(
  sections: readonly OutlineSection[],
  metadata: PptxMetadata = {},
): PptxPresentation {
  if (sections.length === 0) {
    throw new Error("ppt-generator: at least one outline section required");
  }
  const slides: PptxSlide[] = sections.map((s) => ({
    title: s.title,
    bullets: s.bullets,
  }));
  return { metadata, slides };
}

/**
 * Build a "title list" deck — a deck where each slide is just a title
 * (no bullets). Useful for quick session walk-throughs.
 */
export function buildTitleListDeck(
  titles: readonly string[],
  metadata: PptxMetadata = {},
): PptxPresentation {
  if (titles.length === 0) {
    throw new Error("ppt-generator: at least one title required");
  }
  const slides: PptxSlide[] = titles.map((t) => ({ title: t, bullets: [] }));
  return { metadata, slides };
}

/**
 * Insert a "section divider" between every group of N slides — useful
 * for long decks where readers need wayfinding.
 */
export function withSectionDividers(
  slides: readonly PptxSlide[],
  groupSize: number,
  dividerTitle: (groupIndex: number) => string,
): readonly PptxSlide[] {
  if (groupSize <= 0 || !Number.isFinite(groupSize)) {
    throw new Error("ppt-generator: groupSize must be a positive integer");
  }
  if (slides.length === 0) return slides;

  const result: PptxSlide[] = [];
  for (let i = 0; i < slides.length; i++) {
    if (i > 0 && i % groupSize === 0) {
      const groupIndex = Math.floor(i / groupSize);
      result.push({ title: dividerTitle(groupIndex), bullets: [] });
    }
    const slide = slides[i];
    if (slide !== undefined) result.push(slide);
  }
  return result;
}

/**
 * Convert a flat outline (one bullet per line, "## " prefix denotes
 * section title) into a deck. Lines that are empty are ignored.
 */
export function parseFlatOutline(text: string): readonly OutlineSection[] {
  const lines = text.split("\n");
  const sections: { title: string; bullets: string[] }[] = [];
  let current: { title: string; bullets: string[] } | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0) continue;
    if (line.startsWith("## ")) {
      current = { title: line.slice(3), bullets: [] };
      sections.push(current);
    } else if (current !== null) {
      current.bullets.push(line.replace(/^[-*]\s+/, ""));
    }
  }
  return sections.map((s) => ({ title: s.title, bullets: [...s.bullets] }));
}

/** Validate a deck plan and return a summary structure for caller logs. */
export interface DeckSummary {
  readonly slideCount: number;
  readonly bulletCount: number;
  readonly hasMetadataTitle: boolean;
}
export function summarizeDeck(deck: PptxPresentation): DeckSummary {
  let bulletCount = 0;
  for (const s of deck.slides) bulletCount += s.bullets.length;
  return {
    slideCount: deck.slides.length,
    bulletCount,
    hasMetadataTitle: typeof deck.metadata.title === "string" && deck.metadata.title.length > 0,
  };
}
