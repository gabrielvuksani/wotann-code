import { describe, it, expect } from "vitest";
import {
  MODES,
  getMode,
  listModeNames,
  isToolAllowed,
  isFileRestricted,
} from "../../../src/intelligence/roo-modes/modes.js";

describe("roo-modes/modes", () => {
  it("registers 5 prebuilt modes", () => {
    expect(MODES.length).toBe(5);
    const names = listModeNames();
    expect(names).toContain("architect");
    expect(names).toContain("coder");
    expect(names).toContain("debugger");
    expect(names).toContain("reviewer");
    expect(names).toContain("security-reviewer");
  });

  it("getMode returns null for unknown — honest stub", () => {
    expect(getMode("nope")).toBeNull();
    expect(getMode("")).toBeNull();
  });

  it("isToolAllowed honors allow-list", () => {
    expect(isToolAllowed("architect", "Read")).toBe(true);
    expect(isToolAllowed("architect", "Edit")).toBe(false);
    expect(isToolAllowed("coder", "Edit")).toBe(true);
  });

  it("isToolAllowed returns false for unknown mode", () => {
    expect(isToolAllowed("nope", "Read")).toBe(false);
  });

  it("isFileRestricted honors glob patterns", () => {
    expect(isFileRestricted("reviewer", "src/foo.ts")).toBe(true);
    expect(isFileRestricted("coder", "src/foo.ts")).toBe(false);
    expect(isFileRestricted("debugger", "src/foo.ts")).toBe(true);
    expect(isFileRestricted("debugger", "tests/foo.test.ts")).toBe(false);
  });

  it("each mode has a non-empty system prompt", () => {
    for (const m of MODES) {
      expect(m.systemPrompt.length).toBeGreaterThan(20);
    }
  });
});
