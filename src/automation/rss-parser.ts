/**
 * Tiny RSS 2.0 parser used by monitor-agents.
 *
 * SCOPE: extracts <item> blocks and pulls the standard subset of
 * fields (title, link, guid, pubDate). NOT a full XML parser —
 * sufficient for CVE / release feeds in practice. Returns [] on
 * malformed input so callers see "no new events" rather than a
 * thrown error.
 *
 * Kept in its own module so monitor-agents.ts stays under the 300
 * LOC ceiling.
 */

export interface RSSItem {
  readonly id: string;
  readonly title: string;
  readonly link: string | undefined;
  readonly pubDate: string | undefined;
}

const ITEM_PATTERN = /<item\b[\s\S]*?<\/item>/g;
const CDATA_PATTERN = /<!\[CDATA\[(.*?)\]\]>/s;

/**
 * Parse RSS 2.0 items from a feed body. Honest empty array on
 * unrecognised input.
 */
export function parseRSSItems(xml: string): readonly RSSItem[] {
  const items: RSSItem[] = [];
  const matches = xml.match(ITEM_PATTERN);
  if (!matches) return Object.freeze(items);
  for (const block of matches) {
    const title = pluckTag(block, "title") ?? "(untitled)";
    const link = pluckTag(block, "link");
    const guid = pluckTag(block, "guid") ?? link ?? title;
    const pubDate = pluckTag(block, "pubDate");
    items.push(
      Object.freeze({
        id: `rss:${hashString(guid)}`,
        title,
        link,
        pubDate,
      }),
    );
  }
  return Object.freeze(items);
}

/** FNV-1a 32-bit hash, hex-encoded — stable, good enough for feed dedupe. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function pluckTag(block: string, tag: string): string | undefined {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const m = pattern.exec(block);
  if (!m || m[1] === undefined) return undefined;
  return m[1].replace(CDATA_PATTERN, "$1").trim();
}
