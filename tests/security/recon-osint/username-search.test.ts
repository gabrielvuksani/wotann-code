import { describe, it, expect } from "vitest";
import {
  planUsernameSearch,
  DEFAULT_SITE_TEMPLATES,
  DEFAULT_TEMPLATE_COUNT,
} from "../../../src/security/recon-osint/username-search.js";

describe("username-search planner", () => {
  it("returns dryRun true and never runs network", () => {
    const plan = planUsernameSearch("alice");
    expect(plan.dryRun).toBe(true);
    expect(plan.username).toBe("alice");
    expect(plan.sites.length).toBe(DEFAULT_TEMPLATE_COUNT);
  });

  it("substitutes {username} into every URL", () => {
    const plan = planUsernameSearch("bob");
    for (const s of plan.sites) {
      expect(s.url.includes("bob")).toBe(true);
      expect(s.url.includes("{username}")).toBe(false);
    }
  });

  it("rejects invalid usernames", () => {
    expect(() => planUsernameSearch("")).toThrow(/invalid username/);
    expect(() => planUsernameSearch("bad space")).toThrow(/invalid username/);
    expect(() => planUsernameSearch("a".repeat(50))).toThrow(/invalid username/);
  });

  it("includes ToS / rate-limit advisories", () => {
    const plan = planUsernameSearch("carol");
    expect(plan.advisories.length).toBeGreaterThanOrEqual(3);
    const joined = plan.advisories.join("\n");
    expect(joined.toLowerCase()).toContain("robots.txt");
  });

  it("uses default templates with non-zero delays", () => {
    expect(DEFAULT_SITE_TEMPLATES.length).toBeGreaterThan(10);
    for (const t of DEFAULT_SITE_TEMPLATES) {
      expect(t.recommendedDelayMs).toBeGreaterThan(0);
      expect(t.urlTemplate.includes("{username}")).toBe(true);
    }
  });

  it("URL-encodes special characters in username", () => {
    const plan = planUsernameSearch("a.b_c-1");
    const gh = plan.sites.find((s) => s.name === "GitHub");
    expect(gh?.url).toBe("https://github.com/a.b_c-1");
  });
});
