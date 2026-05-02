/**
 * Tests for parseJsonWithRepair / repairJson (oh-my-pi packages/ai port,
 * extended with our four common malformations).
 */

import { describe, it, expect } from "vitest";
import {
  parseJsonWithRepair,
  repairJson,
  tryParseJsonWithRepair,
} from "../../src/utils/json-parse.js";

describe("repairJson", () => {
  it("strips trailing commas before } and ]", () => {
    expect(repairJson('{"a": 1,}')).toBe('{"a": 1}');
    expect(repairJson('[1, 2, 3,]')).toBe('[1, 2, 3]');
    expect(repairJson('{"a": [1, 2,],}')).toBe('{"a": [1, 2]}');
  });

  it("does NOT strip commas inside strings", () => {
    expect(repairJson('{"s": "a,b,c"}')).toBe('{"s": "a,b,c"}');
  });

  it("normalises smart double quotes", () => {
    expect(repairJson('{“name”: “alice”}')).toBe('{"name": "alice"}');
  });

  it("normalises smart single quotes", () => {
    // Note: single-quoted JSON is invalid JSON regardless, but a repair
    // pass should at least produce a normalised string for downstream
    // tools that accept it.
    expect(repairJson('{‘name’: ‘alice’}')).toBe(`{'name': 'alice'}`);
  });

  it("escapes stray backslashes inside strings", () => {
    const before = '{"path": "C:\\Users\\bob"}';
    const repaired = repairJson(before);
    // Each lone \ that is not part of a valid escape gets doubled.
    // \U is invalid → becomes \\U; same for \b? note \b IS valid escape.
    // For the test we just need to confirm the result parses.
    expect(() => JSON.parse(repaired)).not.toThrow();
  });

  it("balances missing closing brackets", () => {
    expect(repairJson('[1, 2, {"a": 3')).toBe('[1, 2, {"a": 3}]');
    const repaired = repairJson('{"a": [1, 2, 3');
    expect(() => JSON.parse(repaired)).not.toThrow();
  });

  it("closes an open string then the bracket stack", () => {
    // String left open at the end → should append " then any open brackets.
    expect(repairJson('{"a": "hello')).toBe('{"a": "hello"}');
  });

  it("returns balanced input unchanged", () => {
    const clean = '{"a": 1, "b": [2, 3]}';
    expect(repairJson(clean)).toBe(clean);
  });
});

describe("parseJsonWithRepair", () => {
  it("parses clean JSON without invoking repair", () => {
    expect(parseJsonWithRepair('{"a": 1}')).toEqual({ a: 1 });
  });

  it("recovers from trailing commas", () => {
    expect(parseJsonWithRepair('{"a": 1, "b": 2,}')).toEqual({ a: 1, b: 2 });
  });

  it("recovers from smart quotes", () => {
    expect(parseJsonWithRepair('{“a”: “b”}')).toEqual({ a: "b" });
  });

  it("recovers from missing brackets", () => {
    expect(parseJsonWithRepair('{"a": [1, 2, 3')).toEqual({ a: [1, 2, 3] });
  });

  it("throws original error when repair cannot fix the input", () => {
    expect(() => parseJsonWithRepair("this is not json at all 🐱")).toThrow();
  });

  it("respects repair: false (strict mode)", () => {
    expect(() => parseJsonWithRepair('{"a": 1,}', { repair: false })).toThrow();
  });

  it("rejects non-string input with a TypeError", () => {
    // @ts-expect-error — runtime behaviour for callers that ignore types
    expect(() => parseJsonWithRepair(42)).toThrow(TypeError);
  });
});

describe("tryParseJsonWithRepair", () => {
  it("returns null on failure instead of throwing", () => {
    expect(tryParseJsonWithRepair("nonsense")).toBeNull();
  });

  it("returns the parsed value on success", () => {
    expect(tryParseJsonWithRepair('{"x": 1}')).toEqual({ x: 1 });
  });

  it("repairs and returns when malformed but recoverable", () => {
    expect(tryParseJsonWithRepair('{"x": 1,}')).toEqual({ x: 1 });
  });
});
