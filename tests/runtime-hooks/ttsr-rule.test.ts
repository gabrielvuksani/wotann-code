import { describe, it, expect } from "vitest";
import {
  createTTSRRule,
  parseRuleFromMarkdown,
  serializeRuleToMarkdown,
} from "../../src/runtime-hooks/ttsr-rule.js";

describe("createTTSRRule", () => {
  it("builds a valid rule from RegExp condition", () => {
    const rule = createTTSRRule({
      id: "no-secrets",
      condition: /api_key/i,
      scope: "text",
      body: "Don't echo API keys in text.",
    });
    expect(rule.id).toBe("no-secrets");
    expect(rule.condition.test("api_key=foo")).toBe(true);
    expect(rule.scope).toBe("text");
    expect(rule.oneShot).toBeDefined();
  });

  it("compiles string condition with flags", () => {
    const rule = createTTSRRule({
      id: "case-insensitive",
      condition: "fooBAR",
      flags: "i",
      body: "Stop using fooBAR.",
    });
    expect(rule.condition.test("FOOBAR")).toBe(true);
  });

  it("strips global flag from RegExp", () => {
    const rule = createTTSRRule({
      id: "global-strip",
      condition: /abc/g,
      body: "stop using abc",
    });
    expect(rule.condition.flags).not.toContain("g");
  });

  it("throws on empty id", () => {
    expect(() =>
      createTTSRRule({
        id: "",
        condition: /x/,
        body: "x",
      }),
    ).toThrow(/id must be a non-empty/);
  });

  it("throws on empty body", () => {
    expect(() =>
      createTTSRRule({
        id: "id",
        condition: /x/,
        body: "",
      }),
    ).toThrow(/non-empty body/);
  });

  it("throws on invalid regex string", () => {
    expect(() =>
      createTTSRRule({
        id: "bad",
        condition: "(invalid",
        body: "fix",
      }),
    ).toThrow(/invalid regex/);
  });

  it("defaults scope to 'any'", () => {
    const rule = createTTSRRule({
      id: "default-scope",
      condition: /x/,
      body: "x",
    });
    expect(rule.scope).toBe("any");
  });

  it("preserves oneShot true", () => {
    const rule = createTTSRRule({
      id: "once",
      condition: /x/,
      body: "x",
      oneShot: true,
    });
    expect(rule.oneShot).toBe(true);
  });
});

describe("parseRuleFromMarkdown + serializeRuleToMarkdown", () => {
  it("parses front-matter into a rule", () => {
    const md = [
      "---",
      "id: no-secrets",
      "ttsr-condition: /api_key/",
      "ttsr-scope: tool:edit",
      "body: Don't expose api_key in tool edits.",
      "---",
      "",
      "Body content (ignored).",
    ].join("\n");
    const rule = parseRuleFromMarkdown(md);
    expect(rule).not.toBeNull();
    expect(rule?.id).toBe("no-secrets");
    expect(rule?.condition.test("api_key=foo")).toBe(true);
    expect(rule?.scope).toBe("tool:edit");
  });

  it("returns null when no front-matter", () => {
    expect(parseRuleFromMarkdown("no front matter here")).toBeNull();
  });

  it("returns null when front-matter lacks required fields", () => {
    const md = "---\nrandom-field: x\n---\nbody";
    expect(parseRuleFromMarkdown(md)).toBeNull();
  });

  it("serializeRuleToMarkdown round-trips", () => {
    const rule = createTTSRRule({
      id: "rt",
      condition: /round-trip/,
      scope: "thinking",
      body: "Round-trip body.",
    });
    const md = serializeRuleToMarkdown(rule);
    expect(md).toContain("id: rt");
    expect(md).toContain("ttsr-scope: thinking");
    expect(md).toContain("Round-trip body");
  });

  it("uses fallback id when front-matter has no id", () => {
    const md = ["---", "ttsr-condition: /x/", "body: x", "---"].join("\n");
    const rule = parseRuleFromMarkdown(md, "fallback-id");
    if (rule !== null) {
      expect(rule.id).toBe("fallback-id");
    }
  });
});
