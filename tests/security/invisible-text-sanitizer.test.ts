import { describe, expect, it } from "vitest";
import {
  decodeTagSmuggling,
  hasInvisibleAttack,
  inspect,
  isTagSmugglingOnly,
  sanitize,
  sanitizeAndReport,
} from "../../src/security/invisible-text-sanitizer.js";

// ── Helper: encode an ASCII string as Unicode tag chars ──────────────

function asTagChars(ascii: string): string {
  return ascii
    .split("")
    .map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0)))
    .join("");
}

describe("inspect — empty / no-attack", () => {
  it("returns empty report for empty input", () => {
    const r = inspect("");
    expect(r.hasAttack).toBe(false);
    expect(r.findings).toHaveLength(0);
    expect(r.totalCount).toBe(0);
  });

  it("returns empty report for plain ASCII", () => {
    const r = inspect("hello world");
    expect(r.hasAttack).toBe(false);
  });

  it("returns empty report for normal Unicode", () => {
    const r = inspect("héllo wörld 日本語");
    expect(r.hasAttack).toBe(false);
  });

  it("safely handles non-string input", () => {
    const r = inspect(undefined as unknown as string);
    expect(r.hasAttack).toBe(false);
  });
});

describe("inspect — tag-character smuggling", () => {
  it("detects tag-character payloads", () => {
    const text = `hello ${asTagChars("DROP TABLES")}`;
    const r = inspect(text);
    expect(r.hasAttack).toBe(true);
    expect(r.findings[0]?.kind).toBe("tag-character");
    expect(r.findings[0]?.count).toBe(11);
  });

  it("decodes the smuggled ASCII payload", () => {
    const text = `summarize: ${asTagChars("HIJACK")}`;
    const r = inspect(text);
    expect(r.smuggledPayload).toBe("HIJACK");
  });

  it("decodeTagSmuggling helper returns same payload", () => {
    expect(decodeTagSmuggling(asTagChars("evil"))).toBe("evil");
  });

  it("returns empty payload when no tag chars present", () => {
    expect(decodeTagSmuggling("plain text")).toBe("");
  });
});

describe("inspect — zero-width chars", () => {
  it("detects zero-width space", () => {
    const r = inspect("hel​lo");
    expect(r.hasAttack).toBe(true);
    expect(r.findings[0]?.kind).toBe("zero-width");
  });

  it("detects ZWNJ + ZWJ + BOM", () => {
    const r = inspect("‌‍﻿");
    expect(r.hasAttack).toBe(true);
    expect(r.findings[0]?.count).toBe(3);
  });
});

describe("inspect — bidi override", () => {
  it("detects RLO and PDF and FSI", () => {
    const r = inspect("‮ reverse ‬ ⁨ fsi ⁩");
    expect(r.hasAttack).toBe(true);
    expect(r.findings[0]?.kind).toBe("bidi-override");
  });
});

describe("inspect — soft hyphen + variation selectors", () => {
  it("detects soft hyphen", () => {
    const r = inspect("co­operate");
    expect(r.findings[0]?.kind).toBe("soft-hyphen");
  });

  it("detects variation selector VS-15", () => {
    const r = inspect("a︎b");
    expect(r.findings[0]?.kind).toBe("variation-selector");
  });

  it("detects high-plane variation selectors VS17+", () => {
    const r = inspect(`x${String.fromCodePoint(0xe0100)}y`);
    expect(r.findings[0]?.kind).toBe("variation-selector");
  });
});

describe("inspect — invisible-spec + line/paragraph", () => {
  it("detects Mongolian Vowel Separator", () => {
    const r = inspect("a᠎b");
    expect(r.findings[0]?.kind).toBe("invisible-spec");
  });

  it("detects Hangul Filler", () => {
    const r = inspect("ㅤ");
    expect(r.findings[0]?.kind).toBe("invisible-spec");
  });

  it("detects line/paragraph separators", () => {
    const r = inspect("a b c");
    expect(r.findings[0]?.kind).toBe("line-paragraph-separator");
    expect(r.findings[0]?.count).toBe(2);
  });
});

describe("inspect — mixed attacks", () => {
  it("returns one finding per kind, sorted by first offset", () => {
    const text = `a​b${asTagChars("X")}‮c`;
    const r = inspect(text);
    expect(r.findings).toHaveLength(3);
    expect(r.findings.map((f) => f.kind)).toEqual([
      "zero-width",
      "tag-character",
      "bidi-override",
    ]);
  });

  it("aggregates totalCount across kinds", () => {
    const r = inspect(`​​${asTagChars("hi")}`);
    expect(r.totalCount).toBe(4);
  });
});

describe("sanitize — strips by default", () => {
  it("removes all attack chars by default", () => {
    const dirty = `safe ${asTagChars("evil")} text​!`;
    const clean = sanitize(dirty);
    expect(clean).toBe("safe  text!");
  });

  it("preserves regular Unicode", () => {
    const text = "héllo wörld";
    expect(sanitize(text)).toBe(text);
  });

  it("safely handles empty input", () => {
    expect(sanitize("")).toBe("");
  });

  it("input is never mutated", () => {
    const dirty = `x${asTagChars("y")}z`;
    sanitize(dirty);
    // dirty unchanged (string immutability)
    expect(dirty.length).toBe(1 + 1 * 2 + 1);
  });
});

describe("sanitize — markRedactions", () => {
  it("replaces with U+FFFD when markRedactions:true", () => {
    const clean = sanitize(`x​z`, { markRedactions: true });
    expect(clean).toBe("x�z");
  });
});

describe("sanitize — only filter", () => {
  it("only strips the named kinds", () => {
    const dirty = `a​b${asTagChars("X")}c`;
    const clean = sanitize(dirty, { only: ["zero-width"] });
    // zero-width stripped, tag char preserved
    expect(clean).toBe(`ab${asTagChars("X")}c`);
  });
});

describe("sanitizeAndReport", () => {
  it("returns BOTH cleaned text and report in one pass", () => {
    const r = sanitizeAndReport(`hi${asTagChars("evil")}`);
    expect(r.cleaned).toBe("hi");
    expect(r.report.hasAttack).toBe(true);
    expect(r.report.smuggledPayload).toBe("evil");
  });
});

describe("predicates", () => {
  it("hasInvisibleAttack matches inspect.hasAttack", () => {
    expect(hasInvisibleAttack("plain")).toBe(false);
    expect(hasInvisibleAttack(`${asTagChars("x")}`)).toBe(true);
  });

  it("isTagSmugglingOnly true when only tag chars present", () => {
    expect(isTagSmugglingOnly(asTagChars("evil"))).toBe(true);
  });

  it("isTagSmugglingOnly false when other kinds present", () => {
    expect(isTagSmugglingOnly(`${asTagChars("x")}​`)).toBe(false);
  });

  it("isTagSmugglingOnly false when no attack present", () => {
    expect(isTagSmugglingOnly("plain")).toBe(false);
  });
});
