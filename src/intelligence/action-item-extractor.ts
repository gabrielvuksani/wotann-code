/**
 * Action-item extractor — Fellow / Granola pattern.
 *
 * WHAT
 *   Fellow.app and Granola.ai turn meeting transcripts into structured
 *   action items: who, what, when. This module does the same with two
 *   tiers:
 *
 *   1. HEURISTIC FALLBACK (always available, no LLM needed) — regex
 *      patterns over the transcript. Catches the obvious cases:
 *      "X will Y by Z", "TODO: ...", "Action: ...", "@user: ...".
 *
 *   2. LLM ENHANCEMENT (optional) — caller passes an `llm` function
 *      that takes a transcript and returns extracted items. The
 *      heuristic results are returned untouched if `llm` is absent.
 *
 * SHAPE
 *   Each item:
 *     { action: "<imperative phrase>",
 *       owner?: "<person name or null>",
 *       due?: "<ISO-ish date string or null>",
 *       confidence: 0..1 }
 *
 *   Heuristic confidences are 0.4–0.7. LLM confidences are caller-
 *   supplied. WOTANN quality bar #5 (honest stubs): we surface the
 *   confidence distinction rather than pretending heuristic = LLM.
 *
 * REFERENCE
 *   Round 58 competitor analysis — Fellow/Granola action-item.
 */

// -- Types -------------------------------------------------------------------

export interface ActionItem {
  readonly action: string;
  readonly owner: string | null;
  readonly due: string | null;
  readonly confidence: number;
}

export type LlmExtractor = (transcript: string) => Promise<ReadonlyArray<ActionItem>>;

export interface ExtractOptions {
  readonly llm?: LlmExtractor;
  readonly maxItems?: number;
  readonly minConfidence?: number;
}

// -- Heuristic patterns ------------------------------------------------------

interface PatternHit {
  readonly action: string;
  readonly owner: string | null;
  readonly due: string | null;
  readonly confidence: number;
}

/**
 * "X will Y by Z" — 0.7 confidence. Captures the named owner.
 *  Example: "Alice will write the spec by Friday."
 */
const WILL_BY_RE =
  /\b([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)\s+will\s+([^.,;]+?)\s+by\s+([^.,;\n]+)/g;

/**
 * "X will Y" — 0.55 confidence (no due date).
 */
const WILL_RE = /\b([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)\s+will\s+([^.,;\n]+)/g;

/**
 * "TODO: ..." or "Action: ..." or "Action item: ..." — 0.6 confidence.
 */
const TODO_RE = /\b(?:TODO|Action(?:\s*item)?)\s*[:-]\s*([^\n]+)/gi;

/**
 * "@user: ..." — 0.65 confidence; owner = user.
 */
const AT_USER_RE = /@([a-zA-Z][a-zA-Z0-9_-]*)\s*[:-]\s*([^\n]+)/g;

// -- Pure helpers ------------------------------------------------------------

function trimSentence(s: string): string {
  return s.replace(/^\s+|\s+$/g, "").replace(/[.,;]+$/, "");
}

/**
 * Apply each pattern to the transcript, returning structured hits.
 * Pure; deterministic on input order.
 */
export function applyHeuristics(transcript: string): ReadonlyArray<PatternHit> {
  const hits: PatternHit[] = [];

  // "X will Y by Z"
  for (const m of transcript.matchAll(WILL_BY_RE)) {
    const owner = m[1];
    const action = m[2];
    const due = m[3];
    if (!owner || !action || !due) continue;
    hits.push({
      action: trimSentence(action),
      owner: trimSentence(owner),
      due: trimSentence(due),
      confidence: 0.7,
    });
  }

  // "X will Y" (without "by") — only add if not already covered above.
  // Dedup by owner+action-prefix: WILL_BY_RE captures action without
  // the " by Z" tail, so an owner-only check is too aggressive (would
  // miss legitimate second mentions); we dedup by owner+leading words.
  const willByPrefixes = Array.from(transcript.matchAll(WILL_BY_RE)).map(
    (m) => `${trimSentence(m[1] ?? "")}|${trimSentence(m[2] ?? "")}`,
  );
  for (const m of transcript.matchAll(WILL_RE)) {
    const owner = m[1];
    const action = m[2];
    if (!owner || !action) continue;
    const trimmedOwner = trimSentence(owner);
    const trimmedAction = trimSentence(action);
    // If a WILL_BY hit's prefix matches the head of this action+owner,
    // this is the same sentence — skip the lower-confidence duplicate.
    const isDuplicate = willByPrefixes.some(
      (p) =>
        p.startsWith(`${trimmedOwner}|`) &&
        trimmedAction.startsWith(p.slice(trimmedOwner.length + 1)),
    );
    if (isDuplicate) continue;
    hits.push({
      action: trimmedAction,
      owner: trimmedOwner,
      due: null,
      confidence: 0.55,
    });
  }

  // TODO: / Action: / Action item:
  for (const m of transcript.matchAll(TODO_RE)) {
    const body = m[1];
    if (!body) continue;
    hits.push({
      action: trimSentence(body),
      owner: null,
      due: null,
      confidence: 0.6,
    });
  }

  // @user: action
  for (const m of transcript.matchAll(AT_USER_RE)) {
    const user = m[1];
    const body = m[2];
    if (!user || !body) continue;
    hits.push({
      action: trimSentence(body),
      owner: user,
      due: null,
      confidence: 0.65,
    });
  }

  return Object.freeze(hits);
}

// -- Main entry point --------------------------------------------------------

/**
 * Extract action items from a transcript. Heuristic by default; uses
 * the supplied `llm` callback if provided.
 *
 * Returns a Promise — but resolves synchronously when no LLM is set,
 * via Promise.resolve().
 */
export async function extractActionItems(
  transcript: string,
  options: ExtractOptions = {},
): Promise<ReadonlyArray<ActionItem>> {
  if (typeof transcript !== "string" || transcript.length === 0) {
    return [];
  }

  const heuristicHits = applyHeuristics(transcript);
  let combined: ReadonlyArray<ActionItem> = heuristicHits.map((h) =>
    Object.freeze({ action: h.action, owner: h.owner, due: h.due, confidence: h.confidence }),
  );

  if (options.llm !== undefined) {
    try {
      const llmItems = await options.llm(transcript);
      if (Array.isArray(llmItems)) {
        combined = [...combined, ...llmItems];
      }
    } catch {
      // Honest fallback: if LLM throws, return heuristics only.
    }
  }

  const minConf = options.minConfidence ?? 0;
  const filtered = combined.filter((i) => i.confidence >= minConf);
  const max = options.maxItems ?? filtered.length;
  return Object.freeze(filtered.slice(0, max));
}

// ── Round 64 wire (zombie #22) ────────────────────────────────────────
//
// `src/intelligence/meeting-capture/transcript-actionable.ts` is a
// sibling implementation that extracts action items + decisions +
// attendees from a transcript using a caller-supplied LLM. Its zombie
// status was: no production importer outside its own test file.
//
// RESOLUTION: re-export the sibling's public surface from this module
// (the canonical / already-wired action-item-extractor) so any code
// that depends on action-item-extractor automatically reaches the
// Granola-style transcript extractor too. The two APIs are
// COMPLEMENTARY, not duplicates — action-item-extractor returns just
// action items (heuristic + optional LLM); transcript-actionable
// returns the richer { attendees, actionItems, decisions } shape from
// a single LLM call. Callers pick whichever shape they need.
//
// Types are aliased to avoid the `ActionItem` name collision between
// the two modules.
export {
  extractActionable,
  TRANSCRIPT_SYSTEM_PROMPT,
  type TranscriptLlm,
  type TranscriptLlmCallArgs,
  type TranscriptExtraction,
  type DecisionRecord,
  type ActionItem as TranscriptActionItem,
} from "./meeting-capture/transcript-actionable.js";
