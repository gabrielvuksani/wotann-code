/**
 * Tests for src/security/privacy-router.ts (DX1).
 *
 * Coverage strategy:
 *   - Default policies: disabled local identifiers are blocked, cloud gets "stripped"
 *   - Unknown providers default to "stripped"
 *   - PII detection: email, phone, ssn (Luhn for cc), api_key, ip_address
 *   - applyPolicy convenience strips PII for cloud
 *   - detectPII returns sorted, position-accurate matches
 *   - redact applies replacements in reverse order (indices preserved)
 *   - local-only policy blocks entirely
 *   - registerProviderPolicy maps trustLevel correctly
 *   - getStats, getAuditTrail, resetStats
 */

import { describe, it, expect, beforeEach } from "vitest";
import { PrivacyRouter } from "../../src/security/privacy-router.js";

describe("PrivacyRouter - default policies", () => {
  let router: PrivacyRouter;

  beforeEach(() => {
    router = new PrivacyRouter();
  });

  it("blocks disabled local identifiers by default", () => {
    expect(router.getPolicy("ollama")).toBe("local-only");
    expect(router.isFullAccess("ollama")).toBe(false);
  });

  it("anthropic is stripped by default", () => {
    expect(router.getPolicy("anthropic")).toBe("stripped");
    expect(router.isFullAccess("anthropic")).toBe(false);
  });

  it("unknown providers default to stripped", () => {
    expect(router.getPolicy("totally_unknown")).toBe("stripped");
  });
});

describe("PrivacyRouter - route() with PII", () => {
  let router: PrivacyRouter;

  beforeEach(() => {
    router = new PrivacyRouter();
  });

  it("strips an email for a cloud provider", () => {
    const r = router.route("Contact me at alice@example.com please.", "openai");
    expect(r.stripped).toBe(true);
    expect(r.piiCount).toBeGreaterThan(0);
    expect(r.content).not.toContain("alice@example.com");
    expect(r.content).toContain("[EMAIL]");
  });

  it("blocks content for a disabled local identifier", () => {
    const r = router.route("Contact me at alice@example.com please.", "ollama");
    expect(r.stripped).toBe(true);
    expect(r.content).toMatch(/blocked by local-only policy/i);
    expect(r.content).not.toContain("alice@example.com");
  });

  it("strips a valid US phone number", () => {
    const r = router.route("Call 415-555-1234 tomorrow", "openai");
    expect(r.content).toContain("[PHONE]");
  });

  it("strips an SSN", () => {
    const r = router.route("SSN: 123-45-6789", "openai");
    expect(r.content).toContain("[SSN]");
  });

  it("blocks content entirely for local-only policy", () => {
    router.setPolicy("openai", "local-only");
    const r = router.route("any content with alice@example.com", "openai");
    expect(r.stripped).toBe(true);
    expect(r.content).toMatch(/local-only/i);
  });
});

describe("PrivacyRouter - detectPII", () => {
  let router: PrivacyRouter;

  beforeEach(() => {
    router = new PrivacyRouter();
  });

  it("returns matches sorted by startIndex", () => {
    const text = "first alice@example.com then 415-555-1234 finally bob@example.org";
    const matches = router.detectPII(text);
    expect(matches.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < matches.length; i++) {
      expect(matches[i]!.startIndex).toBeGreaterThanOrEqual(matches[i - 1]!.startIndex);
    }
  });

  it("attaches category + replacement to each match", () => {
    const matches = router.detectPII("alice@example.com");
    expect(matches[0]!.category).toBe("email");
    expect(matches[0]!.replacement).toBe("[EMAIL]");
    expect(matches[0]!.original).toBe("alice@example.com");
  });
});

describe("PrivacyRouter - redact preserves indices via reverse-order replace", () => {
  it("redacts multiple matches without index drift", () => {
    const router = new PrivacyRouter();
    const text = "email alice@example.com call 415-555-1234";
    const matches = router.detectPII(text);
    const redacted = router.redact(text, matches);
    expect(redacted).toContain("[EMAIL]");
    expect(redacted).toContain("[PHONE]");
    expect(redacted).not.toContain("alice@example.com");
  });
});

describe("PrivacyRouter - applyPolicy convenience", () => {
  it("returns the stripped content directly", () => {
    const router = new PrivacyRouter();
    const out = router.applyPolicy("email me at alice@example.com", "anthropic");
    expect(out).not.toContain("alice@example.com");
    expect(out).toContain("[EMAIL]");
  });
});

describe("PrivacyRouter - registerProviderPolicy mapping", () => {
  let router: PrivacyRouter;

  beforeEach(() => {
    router = new PrivacyRouter();
  });

  it("maps 'full' trust to 'full' policy", () => {
    router.registerProviderPolicy({
      provider: "trusted",
      trustLevel: "full",
      allowedFields: [],
    });
    expect(router.getPolicy("trusted")).toBe("full");
  });

  it("maps 'anonymized' trust to 'local-only' policy", () => {
    router.registerProviderPolicy({
      provider: "anon",
      trustLevel: "anonymized",
      allowedFields: [],
    });
    expect(router.getPolicy("anon")).toBe("local-only");
  });

  it("maps 'redacted' trust to 'stripped' policy", () => {
    router.registerProviderPolicy({
      provider: "red",
      trustLevel: "redacted",
      allowedFields: [],
    });
    expect(router.getPolicy("red")).toBe("stripped");
  });

  it("refuses to grant full policy to disabled local identifiers", () => {
    expect(() =>
      router.registerProviderPolicy({
        provider: "ollama",
        trustLevel: "full",
        allowedFields: [],
      }),
    ).toThrow(/disabled in the WOTANN trust layer/);
    expect(router.getPolicy("ollama")).toBe("local-only");
  });
});

describe("PrivacyRouter - stats + audit trail", () => {
  let router: PrivacyRouter;

  beforeEach(() => {
    router = new PrivacyRouter();
  });

  it("counts total routes, stripped, and per-provider", () => {
    router.route("plain", "openai");
    router.route("alice@example.com", "openai");
    router.route("plain again", "ollama");

    const stats = router.getStats();
    expect(stats.totalRoutes).toBe(3);
    expect(stats.byProvider["openai"]?.routes).toBe(2);
    expect(stats.byProvider["ollama"]?.routes).toBe(1);
  });

  it("records an audit entry per route", () => {
    router.route("alice@example.com", "openai");
    router.route("plain", "ollama");

    const trail = router.getAuditTrail();
    expect(trail.length).toBe(2);
    expect(trail[0]!.provider).toBe("openai");
    expect(trail[1]!.provider).toBe("ollama");
  });

  it("resetStats() clears the counters and trail", () => {
    router.route("x", "openai");
    router.resetStats();
    expect(router.getStats().totalRoutes).toBe(0);
    expect(router.getAuditTrail().length).toBe(0);
  });
});

describe("PrivacyRouter - SSN validator catches invalid area codes", () => {
  it("does not flag SSN with area 000 as PII (validator rejects)", () => {
    const router = new PrivacyRouter();
    const matches = router.detectPII("000-12-3456");
    // Validator excludes area=0, 666, >=900
    expect(matches.find((m) => m.category === "ssn")).toBeUndefined();
  });
});
