/**
 * Tests for `src/security/secret-redactor.ts`.
 *
 * Covers the three public surfaces (text, argv list, JSON walker) plus
 * the regression risks the inline-redactor predecessor never enforced:
 *   - Field-name-based redaction in nested JSON.
 *   - Immutability: inputs never mutated.
 *   - Cycle-safe depth limit.
 */

import { describe, it, expect } from "vitest";
import {
  redactSecretText,
  redactArgList,
  redactJson,
  SECRET_NAME_PATTERN,
  SECRET_VALUE_PATTERN,
} from "../../src/security/secret-redactor.js";

describe("redactSecretText", () => {
  it("collapses Bearer tokens to a marker", () => {
    expect(redactSecretText("Authorization: Bearer eyJ0eXAiOiJKV1Qi.abc.def")).toMatch(
      /Bearer \[redacted\]/,
    );
  });

  it("redacts OpenAI sk- keys inline", () => {
    expect(redactSecretText("OPENAI_API_KEY=sk-abcd1234efgh5678")).toMatch(
      /OPENAI_API_KEY=\[redacted\]/,
    );
  });

  it("redacts GitHub PAT prefixes (ghp, gho, ghu, ghs, ghr)", () => {
    expect(redactSecretText("token ghp_AbCdEfGh1234567890")).toContain("[redacted]");
    expect(redactSecretText("token gho_AbCdEfGh1234567890")).toContain("[redacted]");
    expect(redactSecretText("token ghs_AbCdEfGh1234567890")).toContain("[redacted]");
  });

  it("preserves the key name when redacting key=value pairs", () => {
    const out = redactSecretText("api_key=sk-abcd1234efgh5678");
    expect(out).toBe("api_key=[redacted]");
  });

  it("preserves the key name when redacting key: value pairs", () => {
    const out = redactSecretText("password: hunter2");
    expect(out).toBe("password:[redacted]");
  });

  it("leaves regular text alone", () => {
    const text = "WOTANN is a unified agent harness — no secrets here.";
    expect(redactSecretText(text)).toBe(text);
  });

  it("does not mutate its input string (string immutability is implicit)", () => {
    const before = "Bearer abc.def.ghi";
    redactSecretText(before);
    expect(before).toBe("Bearer abc.def.ghi");
  });
});

describe("redactArgList", () => {
  it("redacts the value following a secret-name token", () => {
    const out = redactArgList(["--api-key", "sk-abcd1234efgh5678", "--port", "8080"]);
    expect(out).toEqual(["--api-key", "[redacted]", "--port", "8080"]);
  });

  it("redacts inline --name=value pairs", () => {
    const out = redactArgList(["--api-key=sk-abcd1234efgh5678", "--port", "8080"]);
    expect(out).toEqual(["--api-key=[redacted]", "--port", "8080"]);
  });

  it("redacts content even when the token name is benign (Bearer scan)", () => {
    const out = redactArgList(["--header", "Authorization: Bearer xyz.123"]);
    expect(out).toEqual(["--header", "Authorization: Bearer [redacted]"]);
  });

  it("returns a new array — input list is not mutated", () => {
    const before = ["--api-key", "sk-abcdefgh1234"];
    const snapshot = [...before];
    redactArgList(before);
    expect(before).toEqual(snapshot);
  });

  it("handles trailing secret-name with no following value", () => {
    const out = redactArgList(["--api-key"]);
    // The redactor sets redactNext but there's no next arg — output
    // is the input unchanged. (Caller's responsibility to validate
    // arg shape before passing.)
    expect(out).toEqual(["--api-key"]);
  });
});

describe("redactJson", () => {
  it("redacts secrets inside string values (full-redact when field name marks secret)", () => {
    // Secure-by-default: when a field name matches the secret-name
    // pattern (e.g. "Authorization", which contains "auth"), the
    // walker replaces the entire value with the marker rather than
    // trying to surgically preserve a prefix. The risk of a partial
    // pattern miss is higher than the risk of over-redaction.
    const out = redactJson({ headers: { Authorization: "Bearer abc.def" } });
    expect((out.headers as { Authorization: string }).Authorization).toBe("[redacted]");
  });

  it("redacts secret values when the field name is benign but value is sensitive", () => {
    // Inverse case: field name doesn't match (e.g. "log"), but value
    // contains Bearer / sk- / ghp_. The text-level scanner catches it.
    const out = redactJson({ log: "Authorization: Bearer abc.def" });
    expect(out.log).toMatch(/Bearer \[redacted\]/);
  });

  it("redacts entire values when the field name itself is a secret marker", () => {
    const out = redactJson({ api_key: "literal-not-prefixed", password: "p@ss" });
    expect(out.api_key).toBe("[redacted]");
    expect(out.password).toBe("[redacted]");
  });

  it("recurses into arrays without mutating the input", () => {
    const input = {
      mcpServers: [
        { name: "linear", args: ["--api-key", "sk-xyz1234567890"] },
      ],
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    const out = redactJson(input);
    expect(input).toEqual(snapshot); // immutability
    const serversOut = out.mcpServers as Array<{ args: string[] }>;
    expect(serversOut[0]?.args[1]).toMatch(/redacted/);
  });

  it("passes through non-string primitives unchanged", () => {
    expect(redactJson({ count: 7, ok: true, nada: null })).toEqual({
      count: 7,
      ok: true,
      nada: null,
    });
  });

  it("short-circuits past the depth limit", () => {
    // Build a 4-level nested object with a secret at the bottom. With
    // maxDepth=2 we cap before the secret is reached; the leaf stays
    // untouched (verifies the depth-guard branch).
    const deep = { a: { b: { c: { d: "Bearer abc.def" } } } };
    const out = redactJson(deep, 2);
    expect((out.a as { b: unknown }).b).toEqual({ c: { d: "Bearer abc.def" } });
  });

  it("preserves undefined and null without exploding", () => {
    expect(redactJson(undefined)).toBeUndefined();
    expect(redactJson(null)).toBeNull();
  });
});

describe("exported regexes", () => {
  it("SECRET_NAME_PATTERN catches the common spellings", () => {
    expect(SECRET_NAME_PATTERN.test("api_key")).toBe(true);
    expect(SECRET_NAME_PATTERN.test("API-KEY")).toBe(true);
    expect(SECRET_NAME_PATTERN.test("bearer")).toBe(true);
    expect(SECRET_NAME_PATTERN.test("PASSWORD")).toBe(true);
    expect(SECRET_NAME_PATTERN.test("user")).toBe(false);
  });

  it("SECRET_VALUE_PATTERN catches OpenAI + GitHub + Bearer", () => {
    // SECRET_VALUE_PATTERN uses /g so .test() advances lastIndex —
    // reset before each probe.
    SECRET_VALUE_PATTERN.lastIndex = 0;
    expect(SECRET_VALUE_PATTERN.test("sk-abcdefgh1234")).toBe(true);
    SECRET_VALUE_PATTERN.lastIndex = 0;
    expect(SECRET_VALUE_PATTERN.test("ghp_abcdefgh1234")).toBe(true);
    SECRET_VALUE_PATTERN.lastIndex = 0;
    expect(SECRET_VALUE_PATTERN.test("Bearer xyz.123")).toBe(true);
  });
});
