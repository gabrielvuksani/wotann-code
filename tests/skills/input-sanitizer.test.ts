import { describe, expect, it } from "vitest";
import {
  sanitizeSkillInput,
  hasSuspiciousChars,
  countSuspiciousChars,
} from "../../src/skills/input-sanitizer.js";

describe("input-sanitizer (port: multica null-byte fix)", () => {
  it("returns empty string for empty/non-string input", () => {
    expect(sanitizeSkillInput("")).toBe("");
    expect(sanitizeSkillInput(null as unknown as string)).toBe("");
    expect(sanitizeSkillInput(undefined as unknown as string)).toBe("");
  });

  it("strips embedded null bytes", () => {
    expect(sanitizeSkillInput("hello\x00world")).toBe("helloworld");
    expect(sanitizeSkillInput("\x00\x00abc\x00")).toBe("abc");
  });

  it("preserves valid whitespace", () => {
    expect(sanitizeSkillInput("line1\nline2\ttab\r\n")).toBe("line1\nline2\ttab\r\n");
  });

  it("strips disallowed control chars (BEL/BS/etc)", () => {
    expect(sanitizeSkillInput("a\x07b\x08c")).toBe("abc");
    expect(sanitizeSkillInput("foo\x7Fbar")).toBe("foobar");
  });

  it("strips zero-width and BOM characters", () => {
    expect(sanitizeSkillInput("a\u200Bb\u200Cc\u200Dd\uFEFFe")).toBe("abcde");
  });

  it("is idempotent", () => {
    const dirty = "hello\x00world\u200B";
    expect(sanitizeSkillInput(sanitizeSkillInput(dirty))).toBe(sanitizeSkillInput(dirty));
  });

  it("hasSuspiciousChars returns false for clean content", () => {
    expect(hasSuspiciousChars("hello world")).toBe(false);
    expect(hasSuspiciousChars("multi\nline\ttab")).toBe(false);
    expect(hasSuspiciousChars("emoji ok")).toBe(false);
  });

  it("hasSuspiciousChars detects each family", () => {
    expect(hasSuspiciousChars("a\x00b")).toBe(true);
    expect(hasSuspiciousChars("a\x07b")).toBe(true);
    expect(hasSuspiciousChars("a\u200Bb")).toBe(true);
  });

  it("countSuspiciousChars reports breakdown", () => {
    const result = countSuspiciousChars("a\x00b\x00c\x07d\u200Be");
    expect(result.nullBytes).toBe(2);
    expect(result.controls).toBe(1);
    expect(result.zeroWidth).toBe(1);
  });

  it("countSuspiciousChars returns frozen result", () => {
    const result = countSuspiciousChars("clean");
    expect(Object.isFrozen(result)).toBe(true);
  });
});
