/**
 * TokenJuice — size-reducing tool_result compression.
 *
 * Three rewrites:
 *   1. HTML → markdown — DESTRUCTIVE: strips <script>, <style>, <noscript>,
 *      HTML comments, and collapses whitespace. No inverse exists.
 *   2. URL shortening — REVERSIBLE: long URLs become `[url:N]` keyed to a
 *      session UrlMap. `expandUrlReferences(text, urlMap)` restores them
 *      when the caller still has the map.
 *   3. Repeated-fragment folding — DESTRUCTIVE inside the returned string:
 *      boilerplate becomes `[fold:N]`. The fold dictionary is local to
 *      `foldRepeatedFragments` and discarded; tokens are reclaimed but
 *      the original content is NOT recoverable from the returned string.
 *
 * Sibling of `tool-arg-truncator.ts`, `importance-compactor.ts`, and
 * `compaction-floor.ts`: all are clip-on-pressure helpers. TokenJuice
 * runs FIRST and is best-effort size-reducing — NOT lossless. Use the
 * UrlMap to round-trip URLs; treat the other rewrites as one-way.
 *
 * QB#6 honest fallback — below `minInputBytes` returns unchanged with
 * `savedPct=0`. QB#7 per-session state — callers own the UrlMap; module
 * scope holds no mutable state. Pure functions, no IO.
 */

// ── Types ─────────────────────────────────────────────────────

export interface UrlMap {
  readonly get: (id: number) => string | undefined;
  readonly getId: (url: string) => number;
  readonly size: () => number;
  readonly entries: () => ReadonlyArray<readonly [number, string]>;
}

export interface CompressionMeta {
  readonly originalBytes: number;
  readonly compressedBytes: number;
  /** Percentage saved (0..100). 0 when no compression applied. */
  readonly savedPct: number;
  readonly urlsReplaced: number;
  readonly fragmentsFolded: number;
  readonly htmlConverted: boolean;
}

export interface CompressionResult {
  readonly compressed: string;
  readonly meta: CompressionMeta;
}

export interface CompressOptions {
  /** Skip compression entirely if input is below this size (bytes). Default 200. */
  readonly minInputBytes?: number;
  /** Only replace URLs longer than this. Default 30. */
  readonly minUrlLength?: number;
  /** Fragment-folding window size (chars). Default 64. */
  readonly fragmentWindowSize?: number;
  /** Minimum repetition count before a fragment is folded. Default 2. */
  readonly minFragmentRepeats?: number;
  /** Disable HTML detection. Default false. */
  readonly disableHtml?: boolean;
}

// ── Defaults ──────────────────────────────────────────────────

const DEFAULTS: Required<CompressOptions> = Object.freeze({
  minInputBytes: 200,
  minUrlLength: 30,
  fragmentWindowSize: 64,
  minFragmentRepeats: 2,
  disableHtml: false,
});

const HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&apos;", "'"],
  ["&nbsp;", " "],
]);

// ── UrlMap factory ─────────────────────────────────────────────

/**
 * Create a per-session URL map. Reset by creating a new instance.
 */
export function createUrlMap(): UrlMap {
  const forward = new Map<string, number>();
  const reverse = new Map<number, string>();
  let nextId = 1;
  return Object.freeze({
    get: (id: number): string | undefined => reverse.get(id),
    getId: (url: string): number => {
      const existing = forward.get(url);
      if (existing !== undefined) return existing;
      const id = nextId++;
      forward.set(url, id);
      reverse.set(id, url);
      return id;
    },
    size: (): number => forward.size,
    entries: (): ReadonlyArray<readonly [number, string]> =>
      Object.freeze(Array.from(reverse.entries()).map((e) => Object.freeze(e))),
  });
}

// ── HTML detection / conversion ────────────────────────────────

/** Cheap heuristic: sample first 1KB and check for HTML signals. */
function looksLikeHtml(input: string): boolean {
  const sample = input.slice(0, 1024).toLowerCase();
  if (sample.includes("<!doctype html") || sample.includes("<html")) return true;
  if (sample.includes("<head") || sample.includes("<body")) return true;
  const tagMatches = sample.match(/<\/?[a-z][^>]*>/g);
  return tagMatches !== null && tagMatches.length >= 3;
}

function decodeEntities(text: string): string {
  let out = text;
  for (const [entity, char] of HTML_ENTITIES) {
    if (out.includes(entity)) out = out.split(entity).join(char);
  }
  out = out.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
    String.fromCharCode(parseInt(hex as string, 16)),
  );
  return out;
}

function htmlToMarkdown(html: string): string {
  let text = html;
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(
    /<\/?(?:div|p|br|h[1-6]|li|tr|blockquote|section|article|header|footer|nav|aside|main|pre|hr)[^>]*>/gi,
    "\n",
  );
  text = text.replace(/<[^>]+>/g, "");
  text = decodeEntities(text);
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n[ \t]+/g, "\n");
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

// ── URL shortening ─────────────────────────────────────────────

const URL_REGEX = /https?:\/\/[^\s<>"'`)\]]+/g;

function shortenUrls(
  input: string,
  urlMap: UrlMap,
  minUrlLength: number,
): { readonly text: string; readonly replacements: number } {
  let replacements = 0;
  const text = input.replace(URL_REGEX, (match) => {
    if (match.length < minUrlLength) return match;
    const id = urlMap.getId(match);
    replacements += 1;
    return `[url:${id}]`;
  });
  return { text, replacements };
}

// ── Repeated-fragment folding ─────────────────────────────────

/**
 * Sliding-window repeated-fragment detector. 2nd+ occurrence becomes
 * `[fold:N]`. We avoid binary LZ output because the LLM must read back
 * the markers; readable text + back-references preserves semantics.
 */
function foldRepeatedFragments(
  input: string,
  windowSize: number,
  minRepeats: number,
): { readonly text: string; readonly fragmentsFolded: number } {
  if (input.length < windowSize * 2) {
    return { text: input, fragmentsFolded: 0 };
  }
  const positions = new Map<string, number[]>();
  for (let i = 0; i + windowSize <= input.length; i += windowSize) {
    const fragment = input.slice(i, i + windowSize);
    const list = positions.get(fragment);
    if (list) list.push(i);
    else positions.set(fragment, [i]);
  }
  const foldIds = new Map<string, number>();
  let nextFoldId = 1;
  for (const [fragment, list] of positions) {
    if (list.length >= minRepeats) foldIds.set(fragment, nextFoldId++);
  }
  if (foldIds.size === 0) return { text: input, fragmentsFolded: 0 };
  // First occurrence stays as-is so the reader still sees the content once.
  const seenFirst = new Set<string>();
  const out: string[] = [];
  let folded = 0;
  let i = 0;
  while (i < input.length) {
    if (i + windowSize <= input.length) {
      const fragment = input.slice(i, i + windowSize);
      const foldId = foldIds.get(fragment);
      if (foldId !== undefined) {
        if (seenFirst.has(fragment)) {
          out.push(`[fold:${foldId}]`);
          folded += 1;
        } else {
          out.push(fragment);
          seenFirst.add(fragment);
        }
        i += windowSize;
        continue;
      }
    }
    out.push(input[i] as string);
    i += 1;
  }
  return { text: out.join(""), fragmentsFolded: folded };
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Compress a tool_result string with lossless rewrites. Caller's URL map
 * is the dictionary so the agent can resolve `[url:N]` back to originals.
 *
 * `meta.savedPct === 0` means the input was below threshold or had no
 * compressible content; callers can probe this to decide whether to
 * use the compressed form.
 */
export function compressToolResult(
  input: string,
  urlMap: UrlMap,
  options?: CompressOptions,
): CompressionResult {
  const config: Required<CompressOptions> = { ...DEFAULTS, ...(options ?? {}) };
  const originalBytes = Buffer.byteLength(input, "utf8");

  if (originalBytes < config.minInputBytes) {
    return Object.freeze({
      compressed: input,
      meta: Object.freeze({
        originalBytes,
        compressedBytes: originalBytes,
        savedPct: 0,
        urlsReplaced: 0,
        fragmentsFolded: 0,
        htmlConverted: false,
      }),
    });
  }

  let working = input;
  let htmlConverted = false;
  if (!config.disableHtml && looksLikeHtml(working)) {
    working = htmlToMarkdown(working);
    htmlConverted = true;
  }
  const urlsOut = shortenUrls(working, urlMap, config.minUrlLength);
  working = urlsOut.text;
  const foldOut = foldRepeatedFragments(
    working,
    config.fragmentWindowSize,
    config.minFragmentRepeats,
  );
  working = foldOut.text;

  const compressedBytes = Buffer.byteLength(working, "utf8");
  const savedPct =
    originalBytes > 0
      ? Math.max(0, Math.round(((originalBytes - compressedBytes) / originalBytes) * 100))
      : 0;

  return Object.freeze({
    compressed: working,
    meta: Object.freeze({
      originalBytes,
      compressedBytes,
      savedPct,
      urlsReplaced: urlsOut.replacements,
      fragmentsFolded: foldOut.fragmentsFolded,
      htmlConverted,
    }),
  });
}

/**
 * Expand `[url:N]` references back to original URLs. Unknown ids left
 * as-is so callers can detect orphans.
 */
export function expandUrlReferences(input: string, urlMap: UrlMap): string {
  return input.replace(/\[url:(\d+)\]/g, (match, idStr) => {
    const id = Number(idStr);
    const url = urlMap.get(id);
    return url ?? match;
  });
}

// ── Test exports ───────────────────────────────────────────────

export const _internals = Object.freeze({
  looksLikeHtml,
  htmlToMarkdown,
  shortenUrls,
  foldRepeatedFragments,
  decodeEntities,
});
