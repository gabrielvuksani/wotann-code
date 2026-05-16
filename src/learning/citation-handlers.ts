/**
 * Citation Handlers — port of local-deep-research's
 * `citation_handlers/{precision_extraction_handler,
 * forced_answer_citation_handler, standard_citation_handler}.py` pattern.
 *
 * LDR ships three citation strategies; we collapse them to a single
 * extractor because WOTANN's research stack (deep-research,
 * parallel-search, dev-grounded-search) is already strategy-aware —
 * what's been missing is a unified `extractCitations(text)` that lands
 * structured citation records with context. The "precision" vs "forced"
 * vs "standard" distinction in LDR is about WHEN to extract; for a TS
 * harness the more useful contract is "extract everything; let the
 * caller filter."
 *
 * Supported citation forms:
 *   1. Markdown links:    `[anchor text](https://example.com)`
 *   2. Raw URLs:          `https://example.com/path?q=1`
 *   3. Numbered citations: `[1]` body, with `[1]: https://example.com` ref list
 *
 * We deliberately do NOT support footnote-style `^[1]` superscripts — that
 * format is project-specific (LaTeX/Pandoc convention) and not used by any
 * of WOTANN's search backends.
 *
 * Quality bars:
 *   - QB#6: when no citations are found, return an empty array — never
 *     fabricate or coerce non-URLs into citations.
 *   - QB#7: pure function; same input always returns equivalent output.
 *   - Output entries are Object.freeze-d.
 */

// ── Types ─────────────────────────────────────────────────

export interface Citation {
  readonly url: string;
  readonly anchorText: string;
  readonly contextBefore: string;
  readonly contextAfter: string;
  readonly title?: string;
}

// ── Patterns ──────────────────────────────────────────────

// Markdown link: [text](url) — anchor may contain anything but `]`;
// URL may not contain whitespace or closing paren.
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(([^()\s]+)\)/g;

// Raw http(s) URL — terminated by whitespace or a trailing-punctuation
// boundary (period, comma, semicolon, paren) that's commonly NOT part
// of the URL. We then strip trailing punctuation in post-processing.
const RAW_URL_RE = /(https?:\/\/[^\s<>"]+)/g;

// Numbered citation marker: [N] in body text, where N is 1-3 digits.
const NUMBERED_MARKER_RE = /\[(\d{1,3})\]/g;

// Numbered citation ref list line: [N]: url
const NUMBERED_REF_RE = /^\s*\[(\d{1,3})\]:\s*(\S+)\s*$/gm;

/** Max anchor/context length, post-strip. Prevents pathological inputs. */
const MAX_FIELD_LEN = 240;
const CONTEXT_WINDOW = 80;

// ── Public API ────────────────────────────────────────────

/**
 * Extract every recognizable citation from `text`. Returns an empty array
 * for empty/non-string input. Output is sorted by position of first
 * appearance to make downstream diffing easier.
 *
 * Implementation note: each match carries an internal `_matchStart`
 * (integer offset into `cleaned`). We sort by that integer, then strip
 * the field before returning so the public {@link Citation} shape stays
 * clean. Sorting by `contextBefore.length` (the previous bug) was a
 * proxy that lied — `contextBefore` is bounded by `CONTEXT_WINDOW` (80
 * chars), so any two citations beyond char 80 sort as ties and end up
 * order-by-insertion, which is exactly what the comment claimed but the
 * code did not deliver.
 */
export function extractCitations(text: string): readonly Citation[] {
  if (typeof text !== "string" || text.length === 0) {
    return Object.freeze([]);
  }

  // Strip control chars (NUL, ESC, etc.) before extraction. Keeps URL
  // matcher honest — control chars never belong in a URL.
  const cleaned = stripControlChars(text);

  // Track positions used by markdown link matches so the raw-URL pass
  // doesn't double-count the same URL.
  const claimed: Array<{ readonly start: number; readonly end: number }> = [];
  const found: WithMatchStart[] = [];

  // 1. Markdown links
  for (const m of cleaned.matchAll(MARKDOWN_LINK_RE)) {
    const anchor = m[1] ?? "";
    const url = m[2] ?? "";
    if (!isHttpUrl(url)) continue;
    const matchStart = m.index ?? 0;
    const matchEnd = matchStart + m[0].length;
    claimed.push({ start: matchStart, end: matchEnd });
    found.push(
      mkCitation({
        url,
        anchorText: anchor.slice(0, MAX_FIELD_LEN),
        text: cleaned,
        matchStart,
        matchEnd,
      }),
    );
  }

  // 2. Raw URLs (skipping ranges already claimed by markdown links)
  for (const m of cleaned.matchAll(RAW_URL_RE)) {
    const matchStart = m.index ?? 0;
    const matchEnd = matchStart + m[0].length;
    if (isClaimed(matchStart, matchEnd, claimed)) continue;
    const rawUrl = stripTrailingPunctuation(m[1] ?? "");
    if (!isHttpUrl(rawUrl)) continue;
    claimed.push({ start: matchStart, end: matchEnd });
    found.push(
      mkCitation({
        url: rawUrl,
        anchorText: rawUrl,
        text: cleaned,
        matchStart,
        matchEnd,
      }),
    );
  }

  // 3. Numbered citations [N] with [N]: url ref list.
  // Build the ref map first, then attach to each [N] marker.
  const refs = buildNumberedRefMap(cleaned);
  if (refs.size > 0) {
    for (const m of cleaned.matchAll(NUMBERED_MARKER_RE)) {
      const matchStart = m.index ?? 0;
      const matchEnd = matchStart + m[0].length;
      // Skip if this marker is actually the LHS of a ref line `[N]:`.
      if (isClaimed(matchStart, matchEnd, claimed)) continue;
      const refLineCheck = cleaned.slice(matchEnd, matchEnd + 2);
      if (refLineCheck.startsWith(":")) continue; // it's a ref line, not a body marker
      const num = m[1] ?? "";
      const url = refs.get(num);
      if (!url || !isHttpUrl(url)) continue;
      found.push(
        mkCitation({
          url,
          anchorText: `[${num}]`,
          text: cleaned,
          matchStart,
          matchEnd,
        }),
      );
    }
  }

  // Sort by first-appearance POSITION (integer offset into `cleaned`),
  // dedupe by (url, anchorText, contextBefore), then strip the wrapper.
  // The position-based sort is the contract — without it, raw-URL
  // matches scanned in pass 2 would always render after the markdown
  // links from pass 1, regardless of where they actually appear in the
  // source text.
  const sorted = found.slice().sort((a, b) => a._matchStart - b._matchStart);
  const deduped = dedupeByUrlAndAnchor(sorted);
  // Strip the private `_matchStart` field; the public Citation shape
  // does not expose it.
  const stripped = deduped.map((c) => stripMatchStart(c));
  return Object.freeze(stripped);
}

// ── Internals ─────────────────────────────────────────────

/**
 * Internal wrapper around {@link Citation} that carries the integer
 * source-text offset of the match. Used for position-based sorting; the
 * field is stripped before the array is returned to callers.
 */
interface WithMatchStart extends Citation {
  /** Character offset of the match into the cleaned source text. */
  readonly _matchStart: number;
}

function stripMatchStart(c: WithMatchStart): Citation {
  return Object.freeze({
    url: c.url,
    anchorText: c.anchorText,
    contextBefore: c.contextBefore,
    contextAfter: c.contextAfter,
    ...(c.title !== undefined ? { title: c.title } : {}),
  });
}

function mkCitation(args: {
  readonly url: string;
  readonly anchorText: string;
  readonly text: string;
  readonly matchStart: number;
  readonly matchEnd: number;
}): WithMatchStart {
  const before = args.text.slice(Math.max(0, args.matchStart - CONTEXT_WINDOW), args.matchStart);
  const after = args.text.slice(args.matchEnd, args.matchEnd + CONTEXT_WINDOW);
  return Object.freeze({
    url: args.url,
    anchorText: args.anchorText.slice(0, MAX_FIELD_LEN),
    contextBefore: before.slice(-CONTEXT_WINDOW),
    contextAfter: after.slice(0, CONTEXT_WINDOW),
    _matchStart: args.matchStart,
  });
}

function buildNumberedRefMap(text: string): Map<string, string> {
  const map = new Map<string, string>();
  // matchAll requires the regex to be /g, but global state on a literal
  // is shared across calls — re-create per invocation.
  const re = new RegExp(NUMBERED_REF_RE.source, "gm");
  for (const m of text.matchAll(re)) {
    const num = m[1] ?? "";
    const url = m[2] ?? "";
    if (num && isHttpUrl(url)) {
      map.set(num, url);
    }
  }
  return map;
}

function isHttpUrl(s: string): boolean {
  if (typeof s !== "string" || s.length === 0) return false;
  if (s.length > 4096) return false; // pathological URL guard
  return /^https?:\/\//i.test(s);
}

function stripControlChars(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

function stripTrailingPunctuation(url: string): string {
  // Common end-of-sentence punctuation that's almost never part of a URL.
  return url.replace(/[.,;:!?)\]]+$/, "");
}

function isClaimed(
  start: number,
  end: number,
  claimed: ReadonlyArray<{ readonly start: number; readonly end: number }>,
): boolean {
  for (const c of claimed) {
    if (start < c.end && end > c.start) return true;
  }
  return false;
}

function dedupeByUrlAndAnchor<T extends Citation>(cs: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const c of cs) {
    const key = `${c.url}::${c.anchorText}::${c.contextBefore}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}
