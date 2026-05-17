/**
 * markitdown-pptx — PPTX → markdown converter for the extractors barrel.
 *
 * WOTANN already ships a battle-tested PPTX extractor at
 * src/tools/pptx-processor.ts (zip + XML walk, slides + notes + media
 * counts). This module is a thin barrel-side wrapper so the extractors
 * dispatcher has a consistent contract across all formats — same shape
 * as markitdown-docx, markitdown-xlsx, etc.
 *
 * Wrapper rationale (QB#11: reuse over reimplement):
 *   - The pptx-processor is already wired into markitdown-bridge.ts;
 *     duplicating the zip/XML walk would be a maintenance hazard.
 *   - We forward to it and reshape the output to this module's
 *     discriminated-union convention.
 *
 * QB#6 honest: every failure path returns a typed error.
 * QB#7 stateless: no module globals.
 */

import { extractPptxToMarkdown } from "../../tools/pptx-processor.js";

// ── Public types ───────────────────────────────────────────────

export interface PptxConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly slideCount: number;
  readonly notesCount: number;
  readonly mediaCount: number;
}

export interface PptxConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type PptxConvertResult = PptxConvertOk | PptxConvertErr;

// ── Public API ─────────────────────────────────────────────────

/**
 * Convert a PPTX file to markdown. Stateless. Returns a discriminated
 * union — never throws. Delegates to the pure-Node pptx-processor.
 */
export async function convertPptxToMarkdown(pptxPath: string): Promise<PptxConvertResult> {
  if (!pptxPath || pptxPath.length === 0) {
    return { ok: false, error: "pptxPath is required" };
  }
  let result: Awaited<ReturnType<typeof extractPptxToMarkdown>>;
  try {
    result = await extractPptxToMarkdown({ pptxPath });
  } catch (err) {
    return {
      ok: false,
      error: `pptx extraction threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!result.ok || typeof result.markdown !== "string") {
    return {
      ok: false,
      error: result.error ?? "pptx extraction failed",
    };
  }
  return {
    ok: true,
    markdown: result.markdown,
    slideCount: result.slideCount ?? 0,
    notesCount: result.notesCount ?? 0,
    mediaCount: result.mediaCount ?? 0,
  };
}
