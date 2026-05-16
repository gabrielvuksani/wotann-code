/**
 * Tests for src/security/origin-validator.ts (V9 Tier 10 SB-06).
 *
 * Coverage strategy (QB#6 — honest stub):
 *   - Exact-match accept (canonical, port-stripped, trailing-slash, case)
 *   - Reject wildcards in allowed list
 *   - Reject subdomain in actual (ShadowPrompt scenario)
 *   - Reject path beyond `/`, userinfo, query, hash
 *   - Empty / non-string input -> false
 *   - rejectWildcardOrigins() returns null when wildcards present
 *   - 'null' opaque origin is honored
 */

import { describe, it, expect } from "vitest";
import {
  isExactOriginMatch,
  rejectWildcardOrigins,
} from "../../src/security/origin-validator.js";

describe("isExactOriginMatch - canonical accepts", () => {
  it("accepts exact match", () => {
    expect(isExactOriginMatch("https://claude.ai", ["https://claude.ai"])).toBe(true);
  });

  it("accepts trailing slash on actual (normalized)", () => {
    expect(isExactOriginMatch("https://claude.ai/", ["https://claude.ai"])).toBe(true);
  });

  it("accepts trailing slash on allowed entry", () => {
    expect(isExactOriginMatch("https://claude.ai", ["https://claude.ai/"])).toBe(true);
  });

  it("normalizes default https port :443 to empty", () => {
    expect(isExactOriginMatch("https://claude.ai:443", ["https://claude.ai"])).toBe(true);
  });

  it("normalizes default http port :80 to empty", () => {
    expect(isExactOriginMatch("http://claude.ai:80", ["http://claude.ai"])).toBe(true);
  });

  it("keeps non-default ports as-is for matching", () => {
    expect(isExactOriginMatch("https://claude.ai:8443", ["https://claude.ai:8443"])).toBe(true);
    expect(isExactOriginMatch("https://claude.ai:8443", ["https://claude.ai"])).toBe(false);
  });

  it("lowercases the scheme + host for matching", () => {
    expect(isExactOriginMatch("HTTPS://CLAUDE.AI", ["https://claude.ai"])).toBe(true);
  });

  it("trims surrounding whitespace", () => {
    expect(isExactOriginMatch("  https://claude.ai  ", ["https://claude.ai"])).toBe(true);
  });
});

describe("isExactOriginMatch - rejects (ShadowPrompt-class)", () => {
  it("rejects subdomain when allowlist has the parent only", () => {
    // The ShadowPrompt regression: https://x.claude.ai should NOT pass
    // when the allowlist is https://claude.ai.
    expect(isExactOriginMatch("https://x.claude.ai", ["https://claude.ai"])).toBe(false);
  });

  it("rejects when scheme differs", () => {
    expect(isExactOriginMatch("http://claude.ai", ["https://claude.ai"])).toBe(false);
  });

  it("rejects an unrelated origin", () => {
    expect(isExactOriginMatch("https://evil.example", ["https://claude.ai"])).toBe(false);
  });

  it("ignores wildcard entries in allowed (never honors '*.x.com')", () => {
    expect(isExactOriginMatch("https://x.claude.ai", ["*.claude.ai"])).toBe(false);
  });

  it("rejects path beyond '/'", () => {
    expect(isExactOriginMatch("https://claude.ai/login", ["https://claude.ai"])).toBe(false);
  });

  it("rejects userinfo in actual", () => {
    expect(
      isExactOriginMatch("https://user:pass@claude.ai", ["https://claude.ai"]),
    ).toBe(false);
  });

  it("rejects query string", () => {
    expect(isExactOriginMatch("https://claude.ai?x=1", ["https://claude.ai"])).toBe(false);
  });

  it("rejects hash", () => {
    expect(isExactOriginMatch("https://claude.ai#section", ["https://claude.ai"])).toBe(false);
  });
});

describe("isExactOriginMatch - empty/bad input", () => {
  it("returns false for empty string actual", () => {
    expect(isExactOriginMatch("", ["https://claude.ai"])).toBe(false);
  });

  it("returns false for unparseable actual", () => {
    expect(isExactOriginMatch("not a url", ["https://claude.ai"])).toBe(false);
  });

  it("returns false for empty allowed list (deny by default)", () => {
    expect(isExactOriginMatch("https://claude.ai", [])).toBe(false);
  });

  it("returns false when actual is not a string (defensive)", () => {
    // @ts-expect-error — deliberate runtime-defensive path
    expect(isExactOriginMatch(null, ["https://claude.ai"])).toBe(false);
    // @ts-expect-error — deliberate runtime-defensive path
    expect(isExactOriginMatch(undefined, ["https://claude.ai"])).toBe(false);
  });

  it("skips non-string entries inside allowed array", () => {
    // @ts-expect-error — intentionally smuggle non-strings to allowed.
    expect(isExactOriginMatch("https://claude.ai", [42, null, "https://claude.ai"])).toBe(true);
  });
});

describe("isExactOriginMatch - opaque origin literal", () => {
  it("accepts 'null' as a literal opaque origin when explicitly allowed", () => {
    expect(isExactOriginMatch("null", ["null"])).toBe(true);
  });

  it("does not match 'null' against any non-'null' allowed entry", () => {
    expect(isExactOriginMatch("null", ["https://claude.ai"])).toBe(false);
  });
});

describe("rejectWildcardOrigins", () => {
  it("returns null when allowed contains any wildcard", () => {
    expect(rejectWildcardOrigins(["*.claude.ai"])).toBeNull();
    expect(
      rejectWildcardOrigins(["https://claude.ai", "https://*.claude.ai"]),
    ).toBeNull();
  });

  it("returns the array unchanged when no wildcard is present", () => {
    const allow = ["https://claude.ai", "https://other.com"];
    expect(rejectWildcardOrigins(allow)).toBe(allow);
  });

  it("returns the array for empty input", () => {
    const empty: readonly string[] = [];
    expect(rejectWildcardOrigins(empty)).toBe(empty);
  });
});
