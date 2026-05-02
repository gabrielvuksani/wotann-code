import { describe, it, expect } from "vitest";

import {
  buildSiteRestrictedQuery,
  validateDevGroundedConfig,
  DEFAULT_DEV_DOMAINS,
} from "../../src/intelligence/dev-grounded-search.js";

describe("dev-grounded-search", () => {
  it("DEFAULT_DEV_DOMAINS is non-empty and contains the canonical names", () => {
    expect(DEFAULT_DEV_DOMAINS.length).toBeGreaterThan(5);
    expect(DEFAULT_DEV_DOMAINS).toContain("github.com");
    expect(DEFAULT_DEV_DOMAINS).toContain("stackoverflow.com");
    expect(DEFAULT_DEV_DOMAINS).toContain("developer.mozilla.org");
  });

  it("default builder wraps multi-word queries in quotes and ORs domains", () => {
    const q = buildSiteRestrictedQuery("how to debounce");
    expect(q.startsWith('"how to debounce" (')).toBe(true);
    expect(q).toContain("site:github.com");
    expect(q).toContain("site:stackoverflow.com");
    expect(q).toContain(" OR ");
  });

  it("does not double-quote single-word queries", () => {
    const q = buildSiteRestrictedQuery("debounce");
    expect(q.startsWith("debounce (")).toBe(true);
  });

  it("respects the joinWith=| operator", () => {
    const q = buildSiteRestrictedQuery("foo bar", {
      domains: ["a.com", "b.com"],
      joinWith: "|",
    });
    expect(q).toContain("site:a.com | site:b.com");
  });

  it("returns the bare query when domains is empty", () => {
    const q = buildSiteRestrictedQuery("hello", { domains: [] });
    expect(q).toBe("hello");
  });

  it("validateDevGroundedConfig flags empty domains and bad domains", () => {
    const w1 = validateDevGroundedConfig({ domains: [] });
    expect(w1.length).toBeGreaterThan(0);

    const w2 = validateDevGroundedConfig({ domains: ["nope-no-tld"] });
    expect(w2.some((m) => m.includes("malformed"))).toBe(true);
  });

  it("validateDevGroundedConfig flags duplicate domains", () => {
    const w = validateDevGroundedConfig({ domains: ["github.com", "github.com"] });
    expect(w.some((m) => m.includes("duplicate"))).toBe(true);
  });

  it("preserves an already-quoted query", () => {
    const q = buildSiteRestrictedQuery('"exact phrase here"', { domains: ["x.com"] });
    expect(q.startsWith('"exact phrase here" (')).toBe(true);
  });
});
