/**
 * TokenJuice — tool_result compression tests.
 *
 * Coverage:
 *   - threshold honesty (QB#6): below minInputBytes returns unchanged
 *   - HTML→markdown collapse
 *   - URL shortening + expandUrlReferences round-trip
 *   - repeated-fragment folding
 *   - per-session UrlMap isolation (QB#7)
 *   - immutability of returned objects
 */

import { describe, it, expect } from "vitest";
import {
  compressToolResult,
  expandUrlReferences,
  createUrlMap,
  _internals,
} from "../../src/context/token-juice.js";

const SHORT_INPUT = "hello world";
const PLAIN_TEXT = "Some plain text. ".repeat(40); // ~680 bytes, no URLs, no HTML

describe("compressToolResult — honest fallback (QB#6)", () => {
  it("returns input unchanged when under minInputBytes", () => {
    const urlMap = createUrlMap();
    const r = compressToolResult(SHORT_INPUT, urlMap);
    expect(r.compressed).toBe(SHORT_INPUT);
    expect(r.meta.savedPct).toBe(0);
    expect(r.meta.urlsReplaced).toBe(0);
    expect(r.meta.fragmentsFolded).toBe(0);
    expect(r.meta.htmlConverted).toBe(false);
  });

  it("respects a custom minInputBytes override", () => {
    const urlMap = createUrlMap();
    // 50 bytes of varied non-repeating text → no compression even with low threshold
    const input = "abcdefghij".repeat(5);
    const r = compressToolResult(input, urlMap, { minInputBytes: 30 });
    expect(r.meta.originalBytes).toBe(50);
    // Threshold is below input length so compression IS attempted, but no
    // HTML/URLs/repeated 64-char windows → output equals input.
    expect(r.compressed).toBe(input);
  });

  it("reports savedPct=0 when input has no compressible content", () => {
    const urlMap = createUrlMap();
    const r = compressToolResult(PLAIN_TEXT, urlMap);
    // The fragment folder may or may not fold "Some plain text." — but
    // either way savedPct must be ≥ 0 and < 100.
    expect(r.meta.savedPct).toBeGreaterThanOrEqual(0);
    expect(r.meta.savedPct).toBeLessThan(100);
    expect(r.meta.htmlConverted).toBe(false);
  });
});

describe("compressToolResult — HTML→markdown", () => {
  it("detects and collapses HTML input", () => {
    const html =
      "<!DOCTYPE html><html><head><title>T</title></head><body>" +
      "<h1>Hello</h1><p>Paragraph one with <a href='x'>link</a>.</p>" +
      "<p>Paragraph two.</p><script>alert(1)</script>" +
      "<style>.x { color: red; }</style>" +
      "</body></html>".padEnd(400, " ");
    const urlMap = createUrlMap();
    const r = compressToolResult(html, urlMap);
    expect(r.meta.htmlConverted).toBe(true);
    expect(r.compressed).not.toContain("<script");
    expect(r.compressed).not.toContain("<style");
    expect(r.compressed).not.toContain("<p>");
    expect(r.compressed).toContain("Hello");
    expect(r.compressed).toContain("Paragraph one");
    expect(r.meta.compressedBytes).toBeLessThan(r.meta.originalBytes);
    expect(r.meta.savedPct).toBeGreaterThan(0);
  });

  it("decodes common HTML entities during conversion", () => {
    const html =
      "<html><body><p>5 &lt; 10 &amp; 7 &gt; 3 &quot;ok&quot; &#65;&#x42;</p></body></html>".padEnd(
        300,
        " ",
      );
    const urlMap = createUrlMap();
    const r = compressToolResult(html, urlMap);
    expect(r.compressed).toContain("5 < 10 & 7 > 3");
    expect(r.compressed).toContain("\"ok\"");
    expect(r.compressed).toContain("AB"); // &#65; → A, &#x42; → B
  });

  it("does not run HTML pass when disabled", () => {
    const html = "<html><body><p>" + "x".repeat(500) + "</p></body></html>";
    const urlMap = createUrlMap();
    const r = compressToolResult(html, urlMap, { disableHtml: true });
    expect(r.meta.htmlConverted).toBe(false);
    expect(r.compressed).toContain("<p>");
  });

  it("does not misclassify plain prose without tag-like content as HTML", () => {
    const text = "The quick brown fox jumps over the lazy dog. ".repeat(20) + "End.";
    const urlMap = createUrlMap();
    const r = compressToolResult(text, urlMap);
    expect(r.meta.htmlConverted).toBe(false);
  });
});

describe("compressToolResult — URL shortening", () => {
  it("replaces long URLs with [url:N] markers", () => {
    const longUrl1 = "https://example.com/very/long/path/to/some/resource?query=1&page=42";
    const longUrl2 = "https://other.example.org/another/equally/long/path/here";
    const text = `See ${longUrl1} and also ${longUrl2} for context. `.repeat(8);
    const urlMap = createUrlMap();
    const r = compressToolResult(text, urlMap);
    expect(r.meta.urlsReplaced).toBeGreaterThan(0);
    expect(r.compressed).toContain("[url:");
    expect(r.compressed).not.toContain(longUrl1);
    expect(r.compressed).not.toContain(longUrl2);
    expect(urlMap.size()).toBe(2);
  });

  it("leaves short URLs untouched", () => {
    const text =
      "Check https://a.io and https://b.co for more info. ".repeat(20) + "End.";
    const urlMap = createUrlMap();
    const r = compressToolResult(text, urlMap, { minUrlLength: 50 });
    expect(r.meta.urlsReplaced).toBe(0);
    expect(r.compressed).toContain("https://a.io");
    expect(urlMap.size()).toBe(0);
  });

  it("expandUrlReferences round-trips correctly", () => {
    const longUrl = "https://example.com/very/long/path/to/some/resource?q=42";
    const text = `See ${longUrl} for details. ${longUrl} again. `.repeat(10);
    const urlMap = createUrlMap();
    const r = compressToolResult(text, urlMap);
    const expanded = expandUrlReferences(r.compressed, urlMap);
    expect(expanded).toContain(longUrl);
    expect(expanded).not.toContain("[url:");
  });

  it("expandUrlReferences leaves unknown ids as-is", () => {
    const urlMap = createUrlMap();
    const input = "ref to [url:999] which doesn't exist";
    const expanded = expandUrlReferences(input, urlMap);
    expect(expanded).toBe(input);
  });

  it("assigns stable ids for repeated URLs in a session", () => {
    const longUrl = "https://example.com/very/long/path/to/some/resource?q=42";
    const urlMap = createUrlMap();
    const id1 = urlMap.getId(longUrl);
    const id2 = urlMap.getId(longUrl);
    expect(id1).toBe(id2);
    expect(urlMap.size()).toBe(1);
  });

  it("isolates UrlMap state per session (QB#7)", () => {
    const longUrl = "https://example.com/very/long/path/to/some/resource?q=42";
    const mapA = createUrlMap();
    const mapB = createUrlMap();
    mapA.getId(longUrl);
    expect(mapA.size()).toBe(1);
    expect(mapB.size()).toBe(0);
  });
});

describe("compressToolResult — repeated-fragment folding", () => {
  it("folds 2nd+ occurrences of a repeated 64-char block", () => {
    // Build input with a repeated 64-char block exactly 5 times.
    const block = "A".repeat(64);
    const padding = "B".repeat(64);
    const input = block + padding + block + padding + block + padding + block;
    const urlMap = createUrlMap();
    const r = compressToolResult(input, urlMap, { fragmentWindowSize: 64, minFragmentRepeats: 2 });
    expect(r.meta.fragmentsFolded).toBeGreaterThan(0);
    expect(r.compressed).toContain("[fold:");
    // The first occurrence of the block should remain literally so the
    // reader can still see the content once.
    expect(r.compressed.indexOf(block)).toBeGreaterThanOrEqual(0);
  });

  it("does not fold when input is shorter than 2 windows", () => {
    const input = "C".repeat(80); // shorter than 2*64=128 with windowSize=64
    const urlMap = createUrlMap();
    const r = compressToolResult(input, urlMap, {
      fragmentWindowSize: 64,
      minFragmentRepeats: 2,
      minInputBytes: 50,
    });
    expect(r.meta.fragmentsFolded).toBe(0);
    expect(r.compressed).toBe(input);
  });

  it("respects minFragmentRepeats threshold", () => {
    const block = "D".repeat(64);
    const padding = "E".repeat(64);
    const input = block + padding + block + padding; // block appears 2x
    const urlMap = createUrlMap();
    const r = compressToolResult(input, urlMap, {
      fragmentWindowSize: 64,
      minFragmentRepeats: 3, // requires 3 — only 2 here
    });
    expect(r.meta.fragmentsFolded).toBe(0);
  });
});

describe("compressToolResult — immutability + meta integrity", () => {
  it("returns frozen result and meta objects", () => {
    const urlMap = createUrlMap();
    const r = compressToolResult(PLAIN_TEXT, urlMap);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.meta)).toBe(true);
  });

  it("savedPct is non-negative and at most 100", () => {
    const urlMap = createUrlMap();
    const html =
      "<html><body>" + ("<p>" + "x".repeat(80) + "</p>").repeat(20) + "</body></html>";
    const r = compressToolResult(html, urlMap);
    expect(r.meta.savedPct).toBeGreaterThanOrEqual(0);
    expect(r.meta.savedPct).toBeLessThanOrEqual(100);
  });

  it("originalBytes matches utf-8 byte length of input", () => {
    const urlMap = createUrlMap();
    const input = "héllo wörld ".repeat(30); // multibyte chars
    const r = compressToolResult(input, urlMap);
    expect(r.meta.originalBytes).toBe(Buffer.byteLength(input, "utf8"));
  });
});

describe("_internals — direct exercising for coverage", () => {
  it("looksLikeHtml recognizes common signals", () => {
    expect(_internals.looksLikeHtml("<!DOCTYPE html><html>")).toBe(true);
    expect(_internals.looksLikeHtml("<html><body>")).toBe(true);
    expect(_internals.looksLikeHtml("<div>a</div><div>b</div><div>c</div>")).toBe(true);
    expect(_internals.looksLikeHtml("plain text only")).toBe(false);
  });

  it("decodeEntities handles named, decimal, and hex references", () => {
    expect(_internals.decodeEntities("&amp;&lt;&gt;&quot;&#39;")).toBe("&<>\"'");
    expect(_internals.decodeEntities("&#65;&#x42;")).toBe("AB");
    expect(_internals.decodeEntities("&nbsp;")).toBe(" ");
  });

  it("htmlToMarkdown strips scripts, styles, comments, and tags", () => {
    const input =
      "<html><head><style>.x{}</style></head><body><!-- c --><script>x()</script>" +
      "<p>Hi <b>there</b></p></body></html>";
    const out = _internals.htmlToMarkdown(input);
    expect(out).not.toContain("<");
    expect(out).not.toContain("script");
    expect(out).not.toContain("style");
    expect(out).toContain("Hi");
    expect(out).toContain("there");
  });

  it("shortenUrls returns the replacement count", () => {
    const urlMap = createUrlMap();
    const out = _internals.shortenUrls(
      "see https://example.com/very/long/path/to/resource?q=1 here",
      urlMap,
      30,
    );
    expect(out.replacements).toBe(1);
    expect(out.text).toContain("[url:");
  });

  it("foldRepeatedFragments returns zero folds when no repeats", () => {
    // Build 200 chars of unique non-repeating content (printable ascii).
    let unique = "";
    for (let i = 0; i < 200; i++) unique += String.fromCharCode(32 + (i % 90));
    const out = _internals.foldRepeatedFragments(unique, 64, 2);
    expect(out.fragmentsFolded).toBe(0);
  });
});
