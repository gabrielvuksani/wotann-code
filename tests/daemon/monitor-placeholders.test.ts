import { describe, it, expect } from "vitest";
import { resolveMonitorPlaceholders } from "../../src/daemon/kairos.js";

const baseTemplate = {
  name: "test-monitor",
  source: {
    kind: "GitHubRepo" as const,
    owner: "{{config.gh_owner}}",
    repo: "{{config.gh_repo}}",
  },
};

describe("resolveMonitorPlaceholders", () => {
  it("returns null when all placeholders are unresolved", () => {
    const result = resolveMonitorPlaceholders(baseTemplate, {});
    expect(result).toBeNull();
  });

  it("returns null when only some placeholders are resolved", () => {
    const result = resolveMonitorPlaceholders(baseTemplate, { gh_owner: "alice" });
    expect(result).toBeNull();
  });

  it("returns null when a placeholder value is empty", () => {
    const result = resolveMonitorPlaceholders(baseTemplate, { gh_owner: "", gh_repo: "wotann" });
    expect(result).toBeNull();
  });

  it("substitutes resolved placeholders cleanly", () => {
    const result = resolveMonitorPlaceholders(baseTemplate, {
      gh_owner: "alice",
      gh_repo: "wotann",
    });
    expect(result).not.toBeNull();
    expect(result?.source).toEqual({
      kind: "GitHubRepo",
      owner: "alice",
      repo: "wotann",
    });
  });

  it("preserves non-string source fields verbatim", () => {
    const template = {
      name: "fetch",
      source: {
        kind: "WebFetch" as const,
        url: "https://example.com/{{config.gh_owner}}",
        nested: { foo: "bar" } as Record<string, unknown>,
      },
    };
    const result = resolveMonitorPlaceholders(template, { gh_owner: "alice" });
    expect(result?.source).toEqual({
      kind: "WebFetch",
      url: "https://example.com/alice",
      nested: { foo: "bar" },
    });
  });

  it("supports multiple placeholders per string", () => {
    const template = {
      name: "feed",
      source: {
        kind: "RSSFeed" as const,
        url: "https://{{config.gh_owner}}.example.com/{{config.gh_repo}}/feed",
      },
    };
    const result = resolveMonitorPlaceholders(template, {
      gh_owner: "alice",
      gh_repo: "wotann",
    });
    expect(result?.source).toEqual({
      kind: "RSSFeed",
      url: "https://alice.example.com/wotann/feed",
    });
  });

  it("tolerates whitespace inside the placeholder delimiters", () => {
    const template = {
      name: "lax",
      source: {
        kind: "GitHubRepo" as const,
        owner: "{{  config.gh_owner  }}",
        repo: "{{config.gh_repo}}",
      },
    };
    const result = resolveMonitorPlaceholders(template, {
      gh_owner: "alice",
      gh_repo: "wotann",
    });
    expect(result?.source).toEqual({
      kind: "GitHubRepo",
      owner: "alice",
      repo: "wotann",
    });
  });

  it("does not mutate the input template", () => {
    const template = {
      name: "immutability-check",
      source: {
        kind: "GitHubRepo" as const,
        owner: "{{config.gh_owner}}",
        repo: "{{config.gh_repo}}",
      },
    };
    const before = JSON.parse(JSON.stringify(template)) as typeof template;
    resolveMonitorPlaceholders(template, { gh_owner: "alice", gh_repo: "wotann" });
    expect(template).toEqual(before);
  });
});
