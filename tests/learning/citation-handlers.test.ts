/**
 * citation-handlers tests.
 *
 * Covers each detection mode: markdown links, raw URLs, numbered
 * citations. Plus mixed cases, empty input, malformed inputs, and the
 * dedup/sorting invariants.
 */
import { describe, it, expect } from "vitest";
import { extractCitations, type Citation } from "../../src/learning/citation-handlers.js";

describe("extractCitations — markdown links", () => {
  it("extracts a single markdown link", () => {
    const text = "See [docs](https://example.com/docs) for details.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.url).toBe("https://example.com/docs");
    expect(cs[0]?.anchorText).toBe("docs");
  });

  it("extracts multiple markdown links", () => {
    const text = "[a](https://a.com) and [b](https://b.com)";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(2);
    const urls = cs.map((c) => c.url).sort();
    expect(urls).toEqual(["https://a.com", "https://b.com"]);
  });

  it("captures context before and after the link", () => {
    const text = "Some prefix text [link](https://example.com) followed by suffix text.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.contextBefore).toContain("prefix");
    expect(cs[0]?.contextAfter).toContain("suffix");
  });

  it("skips markdown link with non-http URL", () => {
    const text = "[ftp](ftp://files.example.com) and [mail](mailto:a@b.com)";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(0);
  });
});

describe("extractCitations — raw URLs", () => {
  it("extracts a bare https URL", () => {
    const text = "Visit https://example.com for more.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.url).toBe("https://example.com");
  });

  it("extracts http URL too", () => {
    const text = "Old site at http://legacy.example.com still works.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.url).toBe("http://legacy.example.com");
  });

  it("strips trailing punctuation from raw URL", () => {
    const text = "Click https://example.com/page, it's great.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.url).toBe("https://example.com/page");
  });

  it("does NOT double-count a URL that's inside a markdown link", () => {
    const text = "[anchor](https://example.com) standalone after.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect(cs[0]?.anchorText).toBe("anchor");
  });
});

describe("extractCitations — numbered citations", () => {
  it("extracts a numbered citation with ref list", () => {
    const text = `Per [1], the data shows X.\n\n[1]: https://example.com/paper1`;
    const cs = extractCitations(text);
    const numbered = cs.filter((c) => c.anchorText === "[1]");
    expect(numbered).toHaveLength(1);
    expect(numbered[0]?.url).toBe("https://example.com/paper1");
  });

  it("handles multiple numbered citations", () => {
    const text = `See [1] and [2].\n\n[1]: https://a.com\n[2]: https://b.com`;
    const cs = extractCitations(text);
    const numbered = cs.filter((c) => c.anchorText.startsWith("[") && c.anchorText.endsWith("]"));
    expect(numbered.length).toBeGreaterThanOrEqual(2);
    const urls = numbered.map((c) => c.url).sort();
    expect(urls).toContain("https://a.com");
    expect(urls).toContain("https://b.com");
  });

  it("skips [N] markers without a matching ref line", () => {
    const text = `See [99] for details. No ref list here.`;
    const cs = extractCitations(text);
    expect(cs.filter((c) => c.anchorText === "[99]")).toHaveLength(0);
  });
});

describe("extractCitations — empty / edge cases", () => {
  it("returns empty for empty string", () => {
    expect(extractCitations("")).toEqual([]);
  });

  it("returns empty for non-string input", () => {
    expect(extractCitations(null as unknown as string)).toEqual([]);
    expect(extractCitations(undefined as unknown as string)).toEqual([]);
    expect(extractCitations(123 as unknown as string)).toEqual([]);
  });

  it("returns empty for text with no URLs", () => {
    const text = "No citations here, just prose.";
    expect(extractCitations(text)).toEqual([]);
  });

  it("returns empty for malformed markdown link", () => {
    const text = "Broken [text](no-scheme)";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(0);
  });
});

describe("extractCitations — control char handling", () => {
  it("strips control chars before extraction", () => {
    const text = "Visit https://example.com\x01page works.";
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    // The control char gets stripped, joining "com" and "page" — that's
    // expected behaviour, the URL ends up as "https://example.compage".
    // What we verify is that we DIDN'T let the control char into the URL.
    expect(cs[0]?.url).not.toContain("\x01");
  });
});

describe("extractCitations — mixed content", () => {
  it("extracts all three citation forms in one input", () => {
    const text = `Click [link](https://a.com).
Or visit https://b.com directly.
Reference [1] for more.

[1]: https://c.com`;
    const cs = extractCitations(text);
    const urls = cs.map((c) => c.url);
    expect(urls).toContain("https://a.com");
    expect(urls).toContain("https://b.com");
    expect(urls).toContain("https://c.com");
  });
});

describe("extractCitations — position-based sort (>200-char doc)", () => {
  it("orders citations by source-text position, NOT by contextBefore.length", () => {
    // Construct a >200-char document with three URLs at known offsets.
    // The MARKDOWN link appears LAST in the text but is scanned in pass 1
    // (markdown pass). Without a position-based sort, it would come first.
    //
    // Layout (offsets approximate; exact values verified at runtime):
    //   pos ~10    https://first.example.com    (raw URL)
    //   pos ~130   https://second.example.com   (raw URL)
    //   pos ~250   [link](https://third.example.com)  (markdown)
    const prefix = "Intro prose ".padEnd(10);
    const filler1 = " ".repeat(100) + "Filler one. ";
    const filler2 = " ".repeat(100) + "Filler two. ";
    const text =
      prefix +
      "https://first.example.com" +
      filler1 +
      "https://second.example.com" +
      filler2 +
      "Look [link](https://third.example.com).";

    expect(text.length).toBeGreaterThan(200);

    const cs = extractCitations(text);
    const urls = cs.map((c) => c.url);

    // Position order must be first, second, third — regardless of which
    // pass discovered them.
    expect(urls).toEqual([
      "https://first.example.com",
      "https://second.example.com",
      "https://third.example.com",
    ]);
  });

  it("sort is stable across the 80-char contextBefore boundary", () => {
    // Two citations that BOTH have contextBefore filled to its 80-char
    // cap — the previous buggy sort would treat them as ties and rely
    // on insertion order. Position sort orders them by appearance.
    const fillerA = "A".repeat(100);
    const fillerB = "B".repeat(100);
    const text = `${fillerA} https://earlier.example.com ${fillerB} https://later.example.com end.`;

    const cs = extractCitations(text);
    expect(cs.map((c) => c.url)).toEqual([
      "https://earlier.example.com",
      "https://later.example.com",
    ]);
    // Both citations have contextBefore filled to the 80-char cap, so
    // sorting by contextBefore.length WOULD have been a tie. Position
    // sort is what makes the test pass.
    expect(cs[0]?.contextBefore.length).toBe(80);
    expect(cs[1]?.contextBefore.length).toBe(80);
  });
});

describe("extractCitations — invariants", () => {
  it("output array is frozen", () => {
    const cs = extractCitations("[a](https://a.com)");
    expect(Object.isFrozen(cs)).toBe(true);
  });

  it("each Citation entry is frozen", () => {
    const cs = extractCitations("[a](https://a.com)");
    expect(cs.length).toBeGreaterThan(0);
    const first = cs[0] as Citation;
    expect(Object.isFrozen(first)).toBe(true);
  });

  it("anchorText is capped at MAX_FIELD_LEN", () => {
    const longAnchor = "x".repeat(500);
    const text = `[${longAnchor}](https://example.com)`;
    const cs = extractCitations(text);
    expect(cs).toHaveLength(1);
    expect((cs[0]?.anchorText ?? "").length).toBeLessThanOrEqual(240);
  });

  it("public Citation does NOT leak the internal _matchStart field", () => {
    // Internal sort uses a private wrapper; the public shape stays the
    // documented {url, anchorText, contextBefore, contextAfter, title?}.
    const cs = extractCitations("[a](https://a.com) and https://b.com");
    expect(cs.length).toBeGreaterThan(0);
    for (const c of cs) {
      expect("_matchStart" in c).toBe(false);
    }
  });
});
