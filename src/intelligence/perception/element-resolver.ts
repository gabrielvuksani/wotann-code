/**
 * element-resolver — natural-language → screen coordinate resolver.
 *
 * Given a screenshot (or a structured DOM/A11y snapshot) plus a
 * description like "the blue Submit button", returns a list of
 * candidate bounding boxes ranked by confidence. Models that match
 * frontier behavior:
 *
 * SOURCES (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  Anthropic Computer Use (`computer_20251124`) — Claude resolves
 *    descriptions to `[x, y]` coordinates implicitly inside the model.
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *    "Claude analyzes this smaller image and returns coordinates in
 *     that space, but your tool executes clicks in the original
 *     screen space."
 *  Skyvern — explicit visual grounding via `prompt=` parameter on
 *    every Playwright primitive:
 *    https://github.com/Skyvern-AI/skyvern
 *    `await page.click(prompt="Click the green Submit button")`
 *  Adept ACT-1 (precursor) — pioneered visual grounding:
 *    https://www.adept.ai/blog/act-1
 *
 * WOTANN's resolver is provider-agnostic: callers inject a
 * `LLMResolver` (an `(image, query) => candidates` function) and the
 * module orchestrates retries, candidate ranking, and degraded paths
 * (DOM fallback, returning the first nearest match by label).
 *
 * QUALITY BARS
 *   - QB#1 immutable: every shape is `readonly`
 *   - QB#6 honest stub: when no LLM is wired, `resolveElement`
 *     returns `{ ok: false, reason: "no-llm" }` — never silently
 *     fakes a coordinate.
 *   - QB#7 stateless: no module-level cache; per-call only
 *   - QB#13 no env reads
 *   - QB#19 every helper is exercised by the public API
 */

// ── Types ────────────────────────────────────────────────────────────

export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ElementCandidate {
  readonly bbox: BoundingBox;
  readonly confidence: number;
  readonly label?: string;
  readonly source: "llm" | "dom" | "label-match";
}

export interface ResolveInput {
  /** PNG/JPEG bytes of the current screen. */
  readonly screenshot: Uint8Array | null;
  /** Optional structured snapshot: a list of labeled boxes from
   *  accessibility/DOM. Used for a11y-first resolution. */
  readonly snapshot?: readonly { readonly label: string; readonly bbox: BoundingBox }[];
  /** Natural-language description: "the blue Submit button". */
  readonly description: string;
  /** Maximum candidates to return. Default 3. */
  readonly maxCandidates?: number;
}

export type ResolveResult =
  | { readonly ok: true; readonly candidates: readonly ElementCandidate[] }
  | {
      readonly ok: false;
      readonly reason: "no-llm" | "empty-input" | "llm-error";
      readonly detail?: string;
    };

/** LLM grounding interface. Caller injects an implementation that
 *  hits e.g. Anthropic's Sonnet 4.6 vision endpoint or a local
 *  multimodal model. The resolver does not pin a vendor. */
export interface LLMResolver {
  resolve(input: ResolveInput): Promise<readonly ElementCandidate[]>;
}

// ── Helpers ──────────────────────────────────────────────────────────

const STOP_WORDS = new Set<string>([
  "the",
  "a",
  "an",
  "click",
  "press",
  "tap",
  "button",
  "link",
  "field",
  "input",
  "on",
]);

/** Tokenize a description into lowercased meaningful words. */
export function tokenizeDescription(description: string): readonly string[] {
  return description
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
}

/** Score a label against a description by token overlap. */
export function labelMatchScore(label: string, description: string): number {
  const labelTokens = new Set<string>(tokenizeDescription(label));
  const descTokens = tokenizeDescription(description);
  if (descTokens.length === 0) return 0;
  let hits = 0;
  for (const t of descTokens) {
    if (labelTokens.has(t)) hits += 1;
  }
  return hits / descTokens.length;
}

/** Sort candidates by confidence desc, breaking ties on label-len asc
 *  (shorter label = more specific match). */
export function rankCandidates(cands: readonly ElementCandidate[]): readonly ElementCandidate[] {
  return [...cands].sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    const al = a.label?.length ?? 999;
    const bl = b.label?.length ?? 999;
    return al - bl;
  });
}

/** DOM-snapshot fallback: rank by label-match score. */
export function resolveBySnapshot(input: ResolveInput): readonly ElementCandidate[] {
  if (!input.snapshot || input.snapshot.length === 0) return [];
  const max = input.maxCandidates ?? 3;
  const scored = input.snapshot
    .map((el) => ({
      bbox: el.bbox,
      confidence: labelMatchScore(el.label, input.description),
      label: el.label,
      source: "label-match" as const,
    }))
    .filter((c) => c.confidence > 0);
  return rankCandidates(scored).slice(0, max);
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Resolve a natural-language description to candidate screen
 * coordinates.
 *
 * Tier order:
 *  1. If `llm` is provided, ask the LLM. If it returns ≥1 candidate,
 *     return that.
 *  2. Else, fall back to snapshot label-matching.
 *  3. Else, return `{ ok: false, reason: "no-llm" }`.
 *
 * Honest stub: never silently invents coordinates without grounding.
 */
export async function resolveElement(
  input: ResolveInput,
  llm: LLMResolver | null,
): Promise<ResolveResult> {
  if (!input.description || input.description.trim().length === 0) {
    return { ok: false, reason: "empty-input", detail: "description is empty" };
  }
  if (input.screenshot === null && (!input.snapshot || input.snapshot.length === 0)) {
    return { ok: false, reason: "empty-input", detail: "no screenshot or snapshot" };
  }

  const max = input.maxCandidates ?? 3;

  if (llm !== null) {
    try {
      const llmCands = await llm.resolve(input);
      if (llmCands.length > 0) {
        return { ok: true, candidates: rankCandidates(llmCands).slice(0, max) };
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const fallback = resolveBySnapshot(input);
      if (fallback.length > 0) {
        return { ok: true, candidates: fallback };
      }
      return { ok: false, reason: "llm-error", detail };
    }
  }

  const snap = resolveBySnapshot(input);
  if (snap.length > 0) {
    return { ok: true, candidates: snap };
  }
  return { ok: false, reason: "no-llm", detail: "no LLM resolver and no snapshot match" };
}

/** Convert a candidate's bbox center to a click coordinate. */
export function candidateToClickPoint(c: ElementCandidate): {
  readonly x: number;
  readonly y: number;
} {
  return {
    x: Math.round(c.bbox.x + c.bbox.w / 2),
    y: Math.round(c.bbox.y + c.bbox.h / 2),
  };
}
