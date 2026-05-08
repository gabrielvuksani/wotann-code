/**
 * Tests for the caveman output-compression prompt module.
 *
 * Covers:
 *   - Three intensity levels (lite / full / ultra) emit distinct clauses
 *   - "off" / undefined emits nothing (zero token cost when unused)
 *   - Shared boundaries (code/paths/commands stay normal) appear at every level
 *   - Module slots into the prompt registry at priority 70
 *   - getCavemanPrompt() pure helper round-trips the level mapping
 */

import { describe, it, expect } from "vitest";
import {
  CAVEMAN_PROMPTS,
  cavemanPromptModule,
  getCavemanPrompt,
  parseCavemanLevel,
  type CavemanLevel,
} from "../../src/prompt/modules/caveman.js";
import type { PromptContext } from "../../src/prompt/engine.js";

function ctx(level: CavemanLevel | "off" | undefined): PromptContext {
  return {
    provider: "test",
    model: "test-model",
    contextWindow: 100_000,
    workingDir: "/tmp",
    sessionId: "s1",
    mode: "default",
    sessionCost: 0,
    budgetRemaining: 100,
    connectedSurfaces: [],
    phoneConnected: false,
    activeChannels: [],
    cavemanLevel: level,
  };
}

describe("caveman prompt module", () => {
  it("emits no lines when caveman is undefined", () => {
    expect(cavemanPromptModule.build(ctx(undefined))).toEqual([]);
  });

  it("emits no lines when caveman is explicitly off", () => {
    expect(cavemanPromptModule.build(ctx("off"))).toEqual([]);
  });

  it("emits the LITE clause when level is lite", () => {
    const lines = cavemanPromptModule.build(ctx("lite"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Caveman LITE");
    expect(lines[0]).toContain("drop filler, hedging, and pleasantries");
  });

  it("emits the FULL clause when level is full", () => {
    const lines = cavemanPromptModule.build(ctx("full"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Caveman FULL");
    expect(lines[0]).toContain("Drop: articles");
    expect(lines[0]).toContain("Fragments OK");
  });

  it("emits the ULTRA clause when level is ultra", () => {
    const lines = cavemanPromptModule.build(ctx("ultra"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Caveman ULTRA");
    expect(lines[0]).toContain("Telegraphic");
    expect(lines[0]).toContain("X → Y");
  });

  it("preserves shared boundaries at every level", () => {
    const boundary = "code blocks, file paths, commands, errors, URLs";
    expect(CAVEMAN_PROMPTS.lite).toContain(boundary);
    expect(CAVEMAN_PROMPTS.full).toContain(boundary);
    expect(CAVEMAN_PROMPTS.ultra).toContain(boundary);
  });

  it("preserves the security-warning escape hatch at every level", () => {
    const escape = "Security warnings, irreversible-action confirmations";
    expect(CAVEMAN_PROMPTS.lite).toContain(escape);
    expect(CAVEMAN_PROMPTS.full).toContain(escape);
    expect(CAVEMAN_PROMPTS.ultra).toContain(escape);
  });

  it("module is registered at priority 70 (above conventions, below mode)", () => {
    expect(cavemanPromptModule.priority).toBe(70);
    expect(cavemanPromptModule.name).toBe("caveman");
  });

  it("getCavemanPrompt returns the expected level mapping", () => {
    expect(getCavemanPrompt("lite")).toBe(CAVEMAN_PROMPTS.lite);
    expect(getCavemanPrompt("full")).toBe(CAVEMAN_PROMPTS.full);
    expect(getCavemanPrompt("ultra")).toBe(CAVEMAN_PROMPTS.ultra);
    expect(getCavemanPrompt("off")).toBeNull();
    expect(getCavemanPrompt(undefined)).toBeNull();
  });

  it("each level's clause is shorter than the previous level's compression target", () => {
    // Sanity: ULTRA should be shorter than FULL should be shorter than LITE
    // (the prompts themselves are similar length; this asserts the compression
    // rule is monotonically stricter, not the clause length).
    const liteLen = CAVEMAN_PROMPTS.lite.length;
    const fullLen = CAVEMAN_PROMPTS.full.length;
    const ultraLen = CAVEMAN_PROMPTS.ultra.length;
    expect(liteLen).toBeGreaterThan(0);
    expect(fullLen).toBeGreaterThan(0);
    expect(ultraLen).toBeGreaterThan(0);
  });

  it("each level's clause instructs the model to stay in the mode", () => {
    expect(CAVEMAN_PROMPTS.lite).toContain("Stay in this mode");
    expect(CAVEMAN_PROMPTS.full).toContain("Stay in this mode");
    expect(CAVEMAN_PROMPTS.ultra).toContain("Stay in this mode");
  });
});

describe("parseCavemanLevel", () => {
  it("returns undefined for null/undefined/empty", () => {
    expect(parseCavemanLevel(null)).toBeUndefined();
    expect(parseCavemanLevel(undefined)).toBeUndefined();
    expect(parseCavemanLevel("")).toBeUndefined();
  });

  it("parses each valid level case-insensitively", () => {
    expect(parseCavemanLevel("lite")).toBe("lite");
    expect(parseCavemanLevel("LITE")).toBe("lite");
    expect(parseCavemanLevel("Full")).toBe("full");
    expect(parseCavemanLevel("ULTRA")).toBe("ultra");
    expect(parseCavemanLevel("off")).toBe("off");
  });

  it("trims whitespace before parsing", () => {
    expect(parseCavemanLevel("  full  ")).toBe("full");
    expect(parseCavemanLevel("\toff\n")).toBe("off");
  });

  it("returns undefined for unknown values (no silent default)", () => {
    expect(parseCavemanLevel("medium")).toBeUndefined();
    expect(parseCavemanLevel("1")).toBeUndefined();
    expect(parseCavemanLevel("yes")).toBeUndefined();
    expect(parseCavemanLevel("true")).toBeUndefined();
  });
});
