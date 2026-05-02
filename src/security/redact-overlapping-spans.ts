/**
 * redact-overlapping-spans — span-merge helper for redaction pipelines.
 *
 * Bug ported from opensre (Trail-of-Bits' opensre): the original "find all
 * matches → sort descending → replace by slice" pattern in opensre's
 * `app/guardrails/engine.py` lost the wider match when a narrower one
 * had already consumed part of the cursor. Same shape exists in WOTANN's
 * `src/security/pii-redactor.ts::redact()` (lines 337–343):
 *
 *   const sortedFindings = [...findings].sort((a, b) => b.startIndex - a.startIndex);
 *   for (const finding of sortedFindings) {
 *     redactedText =
 *       redactedText.slice(0, finding.startIndex) +
 *       finding.redacted +
 *       redactedText.slice(finding.endIndex);
 *   }
 *
 * The sort is stable, so when two findings overlap (e.g., `"john@x.com"`
 * matched as both `email` AND `auth_url`), the later finding's slice
 * coordinates point into a string that has *already* been mutated by
 * the earlier replacement — producing garbage output.
 *
 * This module ships a pure helper, `mergeOverlappingSpans`, that:
 *   1. Sorts spans ascending by start index.
 *   2. Walks left→right; when the next span overlaps the current run,
 *      extends the run's end (and selects the longer / higher-priority
 *      replacement). Otherwise emits the current run and starts a new one.
 *   3. Returns a NEW array of disjoint, sorted spans whose replacements
 *      can be applied via the slice loop without coordinate drift.
 *
 * The helper is pure — given the same inputs it produces the same outputs.
 * Callers can plug it into any redactor by replacing the descending-sort
 * + slice loop with `applyMergedSpans(text, mergeOverlappingSpans(spans))`.
 *
 * Integration into pii-redactor: this PR introduces the helper but does
 * NOT refactor pii-redactor.ts. That sibling work belongs in a follow-up
 * PR (per task ownership). The helper's tests verify the merge invariant;
 * a future PR can wire pii-redactor's findings through it.
 */

// ── Public types ─────────────────────────────────────────────

/**
 * Half-open interval `[start, end)` of replacement coordinates plus the
 * replacement string. Used by every redactor in the codebase that wants
 * to apply N substitutions to one source string.
 */
export interface RedactSpan {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  /**
   * Optional priority tag — when two spans tie on length, the higher
   * priority wins. Defaults to 0. Useful for "deny rules win over warn
   * rules" cases observed in opensre.
   */
  readonly priority?: number;
}

// ── Helpers ─────────────────────────────────────────────────

function spanLength(span: RedactSpan): number {
  return span.end - span.start;
}

/**
 * Pick the better replacement when two spans collide. Strategy:
 *   1. Highest priority wins.
 *   2. On tie, the longer original span wins (covers more text).
 *   3. On tie of priority + length, the longer replacement wins (more
 *      conservative). This deterministic order avoids platform-dependent
 *      sort instability.
 */
function chooseReplacement(a: RedactSpan, b: RedactSpan): string {
  const ap = a.priority ?? 0;
  const bp = b.priority ?? 0;
  if (ap !== bp) return ap > bp ? a.replacement : b.replacement;
  const al = spanLength(a);
  const bl = spanLength(b);
  if (al !== bl) return al > bl ? a.replacement : b.replacement;
  return a.replacement.length >= b.replacement.length ? a.replacement : b.replacement;
}

// ── Main API ────────────────────────────────────────────────

/**
 * Merge overlapping or adjacent spans into a disjoint, sorted set.
 *
 * Semantics:
 *   - "Adjacent" means `b.start === a.end` (touching but not overlapping).
 *     We MERGE adjacent spans because they would produce a single
 *     redaction window in any human reader's view — leaving them split
 *     would let a redactor emit `[A][B]` where the source had `AB`.
 *   - "Overlapping" means `b.start < a.end`.
 *   - Output is sorted ascending by `start`. Coordinates index the
 *     ORIGINAL string, not the redacted one — callers MUST apply the
 *     replacements in REVERSE order (largest start first) so coordinates
 *     are still valid for each slice.
 *   - Identical spans (same start AND same end) collapse to a single
 *     span. The replacement chosen by `chooseReplacement` wins.
 *
 * Stability:
 *   - The function does NOT mutate the input array.
 *   - For deterministic tests it sorts by `start ASC`, then `end DESC`
 *     so the wider candidate is considered first when starts tie.
 */
export function mergeOverlappingSpans(spans: readonly RedactSpan[]): readonly RedactSpan[] {
  if (spans.length <= 1) {
    // Make sure we still return immutable readonly view.
    return spans.length === 0 ? [] : [spans[0]!];
  }

  const sorted = [...spans].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    // wider span first when starts tie — matches opensre's
    // "wider match wins" intent that the bug had broken.
    return b.end - a.end;
  });

  const merged: RedactSpan[] = [];
  let current: RedactSpan = sorted[0]!;

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const overlaps = next.start <= current.end;
    if (!overlaps) {
      merged.push(current);
      current = next;
      continue;
    }

    // Same start as current and same end → identical span.
    if (next.start === current.start && next.end === current.end) {
      const winner = chooseReplacement(current, next);
      const prio = Math.max(current.priority ?? 0, next.priority ?? 0);
      current = {
        start: current.start,
        end: current.end,
        replacement: winner,
        priority: prio,
      };
      continue;
    }

    // Otherwise extend the current run to include the next span.
    const newEnd = Math.max(current.end, next.end);
    const winner = chooseReplacement(current, next);
    const prio = Math.max(current.priority ?? 0, next.priority ?? 0);
    current = {
      start: current.start,
      end: newEnd,
      replacement: winner,
      priority: prio,
    };
  }

  merged.push(current);
  return merged;
}

/**
 * Apply a list of disjoint spans (typically from `mergeOverlappingSpans`)
 * to `text`. Spans MUST be disjoint — overlapping spans here are a
 * contract violation and the function throws so the bug is caught early.
 *
 * Replacements are applied from the END of the array backwards so that
 * the index coordinates stay valid in the unmodified prefix.
 */
export function applyMergedSpans(text: string, spans: readonly RedactSpan[]): string {
  // Sort ascending defensively (caller may pass already-sorted from
  // mergeOverlappingSpans, but we don't assume).
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.start < sorted[i - 1]!.end) {
      throw new Error(
        `applyMergedSpans: spans are not disjoint — span[${i}] starts at ` +
          `${sorted[i]!.start} but span[${i - 1}] ends at ${sorted[i - 1]!.end}. ` +
          "Pass through mergeOverlappingSpans first.",
      );
    }
  }

  let out = text;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const span = sorted[i]!;
    out = out.slice(0, span.start) + span.replacement + out.slice(span.end);
  }
  return out;
}
