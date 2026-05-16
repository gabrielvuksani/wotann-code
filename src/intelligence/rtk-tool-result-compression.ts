/**
 * RTK Tool-Result Compression — port of 9router's "RTK Token Saver"
 * heuristic compressor.
 *
 * 9router compresses tool_result blocks before sending them to the model.
 * Claims 20-40% token reduction on average across long shell/HTTP outputs.
 * The strategy is dead simple: keep head + tail, drop the middle,
 * annotate the elision with a count of omitted chars so the model knows
 * something was removed.
 *
 * This is a HEURISTIC, not a tokenizer. It uses the industry-standard
 * 1 token ≈ 4 chars approximation. For exact token counting WOTANN's
 * `context/inspector.ts` is the canonical path; this module is the cheap
 * pre-flight that lets the request pipeline skip the expensive tokenizer
 * call when the input is well below budget.
 *
 * Why not a real tokenizer? Three reasons:
 *   1. The model providers don't agree on token boundaries; even an
 *      Anthropic-accurate tokenizer is wrong for OpenAI/Google.
 *   2. Loading a tokenizer adds 1-5 MB to startup and runs on every call.
 *   3. The compression heuristic doesn't NEED an exact token count —
 *      it needs "fits or not." 4-chars-per-token is precise enough for
 *      that binary decision.
 *
 * Quality bars:
 *   - QB#6: never silently swallows input — returns wasCompressed flag
 *     and exact char counts so callers can log/measure.
 *   - QB#7: pure function; no I/O, no shared state.
 *   - Output is Object.freeze-d.
 */

// ── Types ─────────────────────────────────────────────────

export interface RtkOptions {
  /** Maximum tokens budgeted for the compressed output. Required. */
  readonly maxTokens: number;
  /** Chars retained from the head of the input. Default 800. */
  readonly headChars?: number;
  /** Chars retained from the tail of the input. Default 400. */
  readonly tailChars?: number;
}

export interface RtkResult {
  readonly compressed: string;
  readonly originalChars: number;
  readonly compressedChars: number;
  readonly omittedChars: number;
  readonly wasCompressed: boolean;
}

// ── Constants ─────────────────────────────────────────────

/**
 * Industry-standard heuristic for English: 1 token ≈ 4 chars. Code and
 * non-English text vary, but the heuristic is right within ±30% which is
 * fine for the "do we need to compress" decision.
 */
export const RTK_CHARS_PER_TOKEN = 4 as const;

const DEFAULT_HEAD_CHARS = 800;
const DEFAULT_TAIL_CHARS = 400;

// ── Compressor ────────────────────────────────────────────

/**
 * Compress `input` to fit within `maxTokens`. Returns the original input
 * when it already fits; otherwise keeps head + tail and replaces the
 * middle with an annotated elision marker.
 */
export function rtkCompress(input: string, opts: RtkOptions): RtkResult {
  if (typeof input !== "string") {
    throw new TypeError("rtkCompress: input must be a string");
  }
  if (!Number.isFinite(opts.maxTokens) || opts.maxTokens < 0) {
    throw new RangeError(
      `rtkCompress: maxTokens must be a non-negative finite number, got ${String(opts.maxTokens)}`,
    );
  }

  const headChars = opts.headChars ?? DEFAULT_HEAD_CHARS;
  const tailChars = opts.tailChars ?? DEFAULT_TAIL_CHARS;

  if (headChars < 0 || tailChars < 0) {
    throw new RangeError(`rtkCompress: headChars/tailChars must be non-negative`);
  }

  const originalChars = input.length;
  const maxChars = Math.floor(opts.maxTokens * RTK_CHARS_PER_TOKEN);

  // Fits as-is — no compression needed. Boundary: exactly at the budget
  // also passes (`<=`), matching the spec that ≤ maxTokens*4 returns the
  // input unchanged.
  if (originalChars <= maxChars) {
    return freeze({
      compressed: input,
      originalChars,
      compressedChars: originalChars,
      omittedChars: 0,
      wasCompressed: false,
    });
  }

  // Edge case: head+tail is itself larger than the budget. In that case
  // we still keep head+tail (the elision marker dominates the budget but
  // truncation is the lesser evil than emitting garbage). The caller can
  // detect this via `compressedChars > maxChars` if they need to fail.
  const head = input.slice(0, headChars);
  const tail = input.slice(input.length - tailChars);
  const omittedChars = originalChars - headChars - tailChars;

  // Guard for the degenerate case where head + tail >= originalChars; in
  // that case there's nothing to elide. Return the input untouched and
  // mark wasCompressed false.
  if (omittedChars <= 0) {
    return freeze({
      compressed: input,
      originalChars,
      compressedChars: originalChars,
      omittedChars: 0,
      wasCompressed: false,
    });
  }

  const marker = `\n[... ${omittedChars} chars omitted ...]\n`;
  const compressed = head + marker + tail;
  return freeze({
    compressed,
    originalChars,
    compressedChars: compressed.length,
    omittedChars,
    wasCompressed: true,
  });
}

// ── Internals ─────────────────────────────────────────────

function freeze(r: RtkResult): RtkResult {
  return Object.freeze({
    compressed: r.compressed,
    originalChars: r.originalChars,
    compressedChars: r.compressedChars,
    omittedChars: r.omittedChars,
    wasCompressed: r.wasCompressed,
  });
}
