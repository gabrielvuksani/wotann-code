/**
 * Regression tests for the opensre overlap-bug fix in pii-redactor.
 *
 * Bug shape (pre-fix):
 *   Two patterns matched the same span (e.g., email inside an auth_url).
 *   The descending-sort + slice loop mutated coordinates under the later
 *   finding so the wider match silently produced garbage output.
 *
 * After fix:
 *   `mergeOverlappingSpans` collapses overlapping spans to the wider /
 *   higher-priority replacement, and `applyMergedSpans` applies the
 *   disjoint result deterministically. The original auth_url stays
 *   contiguous; the email inside it is absorbed by the wider span.
 */

import { describe, it, expect } from "vitest";
import { PIIRedactor } from "../../src/security/pii-redactor.js";

describe("PII Redactor — overlap span fix", () => {
  it("replaces an auth_url that contains an email — no garbage tail", () => {
    const r = new PIIRedactor({
      categories: new Set(["email", "auth_url"]),
      redactionStyle: "placeholder",
    });
    const text = "Visit https://api.example.com/v1?token=abc&user=john@example.com please";
    const out = r.redact(text);

    // The redacted text MUST contain the auth_url placeholder. Pre-fix
    // it would emit a corrupt mix where the email replacement landed
    // inside the auth_url span and shifted following bytes.
    expect(out.redactedText).toContain("[AUTH_URL_REDACTED]");
    // No raw token / email fragment may leak.
    expect(out.redactedText).not.toContain("token=abc");
    expect(out.redactedText).not.toContain("john@example.com");
    // The trailing word survives intact.
    expect(out.redactedText).toContain("please");
  });

  it("keeps both findings reported even when their spans collapse", () => {
    // Both detectors should still record their findings — only the
    // *replacement* coalesces, not the diagnostic record.
    const r = new PIIRedactor({
      categories: new Set(["email", "auth_url"]),
    });
    const out = r.redact("link https://x.com/?token=foo&u=bob@y.com end");
    const cats = out.findings.map((f) => f.category).sort();
    expect(cats).toContain("auth_url");
    expect(cats).toContain("email");
  });

  it("preserves non-overlapping findings independently", () => {
    const r = new PIIRedactor({
      categories: new Set(["email"]),
    });
    const out = r.redact("a@b.com and then c@d.org");
    expect(out.findings).toHaveLength(2);
    // Both placeholders present and the literal addresses are gone.
    expect(out.redactedText).not.toContain("a@b.com");
    expect(out.redactedText).not.toContain("c@d.org");
    expect(out.redactedText.match(/\[EMAIL_REDACTED\]/g)).toHaveLength(2);
  });

  it("handles fully-nested spans by emitting the wider one", () => {
    // The auth_url match is wider than the email inside it; the email
    // span lives entirely inside the auth_url span. After merge there
    // is exactly ONE replacement — the auth_url placeholder.
    const r = new PIIRedactor({
      categories: new Set(["email", "auth_url"]),
      redactionStyle: "placeholder",
    });
    const out = r.redact("https://h.io/p?bearer=alice@h.io");
    // Exactly one [AUTH_URL_REDACTED] in the output.
    const auths = out.redactedText.match(/\[AUTH_URL_REDACTED\]/g) ?? [];
    expect(auths).toHaveLength(1);
    // No stray [EMAIL_REDACTED] sneaking in.
    expect(out.redactedText).not.toContain("[EMAIL_REDACTED]");
  });

  it("does not lose a wider match when narrower one would have come first (the bug case)", () => {
    // Pre-fix: when the email finding was sorted before the auth_url
    // finding, the email replacement happened first and corrupted the
    // string under the auth_url's slice coordinates so the wider span
    // produced garbage. After the merge fix this is impossible — the
    // narrower span is absorbed before any replacement runs.
    const r = new PIIRedactor({
      categories: new Set(["email", "auth_url"]),
    });
    const text = "x https://q.com/o?key=z@k.io y";
    const out = r.redact(text);
    expect(out.redactedText.startsWith("x ")).toBe(true);
    expect(out.redactedText.endsWith(" y")).toBe(true);
    // Whatever shape the redaction takes, the byte-stream must be one
    // single redacted token between the prefix and suffix.
    const middle = out.redactedText.slice(2, out.redactedText.length - 2);
    // Single bracketed placeholder, no concatenated soup.
    expect(middle.match(/\[/g)?.length ?? 0).toBe(1);
    expect(middle.match(/\]/g)?.length ?? 0).toBe(1);
  });
});
