import { describe, it, expect } from "vitest";
import {
  BOT_FRAMEWORKS,
  BOT_FRAMEWORK_COUNT,
  findBotFramework,
  frameworksByPlatform,
} from "../../../src/intelligence/curated-catalogs/bot-frameworks.js";

describe("bot-frameworks catalog", () => {
  it("ships at least 7 entries", () => {
    expect(BOT_FRAMEWORK_COUNT).toBeGreaterThanOrEqual(7);
    expect(BOT_FRAMEWORKS).toHaveLength(BOT_FRAMEWORK_COUNT);
  });

  it("entry shape is consistent", () => {
    for (const f of BOT_FRAMEWORKS) {
      expect(f.platforms.length).toBeGreaterThan(0);
      expect(f.repoUrl).toMatch(/^https:\/\/github\.com\//);
      expect(f.licenseSpdx.length).toBeGreaterThan(0);
    }
  });

  it("findBotFramework returns known and null for missing", () => {
    expect(findBotFramework("astrbot")?.platforms).toContain("telegram");
    expect(findBotFramework("missing")).toBeNull();
  });

  it("frameworksByPlatform finds telegram and slack", () => {
    expect(frameworksByPlatform("telegram").length).toBeGreaterThan(0);
    expect(frameworksByPlatform("slack").length).toBeGreaterThan(0);
  });
});
