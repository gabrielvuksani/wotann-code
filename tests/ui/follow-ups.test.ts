/**
 * Unit tests for the follow-up chip generator (ruflo port).
 *
 * Coverage:
 *   - Each builtin tool returns 1-4 contextual chips, never zero.
 *   - Chips are de-duplicated, trimmed, and capped at 4.
 *   - Unknown tools fall through to a generic set.
 *   - MCP tools route to the MCP generator unless a custom is registered.
 *   - Custom registration overrides builtin + MCP fallback.
 *   - Pure: same input produces identical output across calls.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  followUpsForTool,
  followUpsFromInput,
  registerGenerator,
  unregisterGenerator,
  MAX_CHIPS,
  MAX_CHIP_LENGTH,
} from "../../src/ui/follow-ups.js";

afterEach(() => {
  // Don't leak custom registrations between tests.
  unregisterGenerator("CustomTool");
  unregisterGenerator("mcp__plugin_x__test");
});

describe("followUpsForTool — builtin tools", () => {
  it("returns chips for Read with the file's basename", () => {
    const chips = followUpsForTool("Read", { file_path: "/tmp/a/b/README.md" }, "the file content");
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.length).toBeLessThanOrEqual(MAX_CHIPS);
    expect(chips.some((c) => c.includes("README.md"))).toBe(true);
  });

  it("returns chips for Bash that recognise test commands", () => {
    const chips = followUpsForTool(
      "Bash",
      { command: "npm test -- --reporter verbose" },
      { exitCode: 1 },
    );
    expect(chips.some((c) => /failing|verbose|error/i.test(c))).toBe(true);
  });

  it("returns chips for Bash on build commands", () => {
    const chips = followUpsForTool("Bash", { command: "npm run build" }, { exitCode: 0 });
    expect(chips.some((c) => /build/i.test(c))).toBe(true);
  });

  it("returns chips for Grep that include the pattern", () => {
    const chips = followUpsForTool("Grep", { pattern: "TODO" }, "some matches");
    expect(chips.some((c) => c.includes("TODO"))).toBe(true);
  });

  it("returns chips for Edit that mention the file", () => {
    const chips = followUpsForTool("Edit", { file_path: "src/foo.ts" }, "ok");
    expect(chips.some((c) => c.includes("foo.ts"))).toBe(true);
  });

  it("returns chips for Write that suggest tests", () => {
    const chips = followUpsForTool("Write", { file_path: "src/new.ts" }, "ok");
    expect(chips.some((c) => /test/i.test(c))).toBe(true);
  });
});

describe("followUpsForTool — generic + MCP fallback", () => {
  it("falls through to generic chips for unrecognized tools", () => {
    const chips = followUpsForTool("TotallyUnknownTool", {}, null);
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.length).toBeLessThanOrEqual(MAX_CHIPS);
  });

  it("routes mcp__... tools through the MCP generator", () => {
    const chips = followUpsForTool("mcp__plugin_x__do_thing", { foo: 1 }, "ok");
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.some((c) => c.toLowerCase().includes("again"))).toBe(true);
  });

  it("routes github tool names through the github generator", () => {
    const chips = followUpsForTool(
      "mcp__plugin_github__list_pull_requests",
      { number: 42 },
      "ok",
    );
    // PR/issue heuristic should produce review-flavoured chips.
    expect(
      chips.some((c) => /review|approve|merge|request changes/i.test(c)),
    ).toBe(true);
  });
});

describe("followUpsForTool — purity, capping, and dedupe", () => {
  it("returns the same chips for the same input on repeated calls", () => {
    const args = { file_path: "x.ts" };
    const a = followUpsForTool("Read", args, "ok");
    const b = followUpsForTool("Read", args, "ok");
    expect(a).toEqual(b);
  });

  it("never returns more than MAX_CHIPS", () => {
    const chips = followUpsForTool("Read", {}, "ok");
    expect(chips.length).toBeLessThanOrEqual(MAX_CHIPS);
  });

  it("trims chips longer than the max chip length", () => {
    registerGenerator("CustomTool", () => [
      "x".repeat(MAX_CHIP_LENGTH + 50),
    ]);
    const chips = followUpsForTool("CustomTool", {}, "ok");
    expect(chips[0]!.length).toBeLessThanOrEqual(MAX_CHIP_LENGTH);
  });

  it("dedupes identical chips (case-insensitive)", () => {
    registerGenerator("CustomTool", () => ["Run again", "RUN AGAIN", "run again"]);
    const chips = followUpsForTool("CustomTool", {}, "ok");
    expect(chips).toHaveLength(1);
  });

  it("returns [] for an empty toolName", () => {
    expect(followUpsForTool("", {}, null)).toEqual([]);
  });
});

describe("custom generator registration", () => {
  it("custom registration overrides the MCP fallback", () => {
    registerGenerator("mcp__plugin_x__test", () => ["custom-chip-A", "custom-chip-B"]);
    const chips = followUpsForTool("mcp__plugin_x__test", {}, "ok");
    expect(chips).toContain("custom-chip-A");
    expect(chips).toContain("custom-chip-B");
  });

  it("unregister returns true once and false thereafter", () => {
    registerGenerator("CustomTool", () => ["x"]);
    expect(unregisterGenerator("CustomTool")).toBe(true);
    expect(unregisterGenerator("CustomTool")).toBe(false);
  });

  it("followUpsFromInput delegates to followUpsForTool", () => {
    const a = followUpsForTool("Read", { file_path: "a.md" }, "x");
    const b = followUpsFromInput({
      toolName: "Read",
      args: { file_path: "a.md" },
      result: "x",
    });
    expect(a).toEqual(b);
  });
});
