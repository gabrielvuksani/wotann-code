/**
 * RSS parser tests.
 */

import { describe, it, expect } from "vitest";
import { parseRSSItems, hashString } from "../../src/automation/rss-parser.js";

describe("parseRSSItems", () => {
  it("returns empty list on garbage", () => {
    expect(parseRSSItems("<not-rss/>").length).toBe(0);
  });

  it("returns empty list on empty string", () => {
    expect(parseRSSItems("").length).toBe(0);
  });

  it("parses two items with title/link/guid/pubDate", () => {
    const xml = `<?xml version="1.0"?>
<rss><channel>
  <item><title>One</title><link>http://x/1</link><guid>g1</guid><pubDate>Mon, 01 Jan 2025 00:00:00 GMT</pubDate></item>
  <item><title>Two</title><link>http://x/2</link><guid>g2</guid></item>
</channel></rss>`;
    const items = parseRSSItems(xml);
    expect(items.length).toBe(2);
    expect(items[0]?.title).toBe("One");
    expect(items[0]?.link).toBe("http://x/1");
    expect(items[0]?.pubDate).toBe("Mon, 01 Jan 2025 00:00:00 GMT");
    expect(items[1]?.pubDate).toBeUndefined();
  });

  it("handles CDATA-wrapped titles", () => {
    const xml = `<rss><channel><item><title><![CDATA[A & B]]></title><guid>g</guid></item></channel></rss>`;
    const items = parseRSSItems(xml);
    expect(items[0]?.title).toBe("A & B");
  });

  it("falls back to (untitled) when no title tag", () => {
    const xml = `<rss><channel><item><guid>g</guid></item></channel></rss>`;
    const items = parseRSSItems(xml);
    expect(items[0]?.title).toBe("(untitled)");
  });

  it("uses link as guid fallback", () => {
    const xml1 = `<rss><channel><item><title>x</title><link>L1</link></item></channel></rss>`;
    const xml2 = `<rss><channel><item><title>x</title><link>L2</link></item></channel></rss>`;
    const a = parseRSSItems(xml1)[0];
    const b = parseRSSItems(xml2)[0];
    expect(a?.id).not.toBe(b?.id);
  });

  it("returned items are frozen", () => {
    const xml = `<rss><channel><item><title>x</title><guid>g</guid></item></channel></rss>`;
    const items = parseRSSItems(xml);
    expect(Object.isFrozen(items)).toBe(true);
    expect(Object.isFrozen(items[0])).toBe(true);
  });
});

describe("hashString", () => {
  it("returns 8-character hex", () => {
    const h = hashString("abc");
    expect(h.length).toBe(8);
    expect(/^[0-9a-f]+$/.test(h)).toBe(true);
  });

  it("is deterministic", () => {
    expect(hashString("hello")).toBe(hashString("hello"));
  });

  it("differs for different inputs", () => {
    expect(hashString("a")).not.toBe(hashString("b"));
  });
});
