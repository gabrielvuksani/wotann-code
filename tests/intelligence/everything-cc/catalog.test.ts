import { describe, it, expect } from "vitest";
import {
  listEntries,
  entriesByCategory,
  entriesByTags,
  getEntry,
} from "../../../src/intelligence/everything-cc/catalog.js";

describe("everything-cc catalog", () => {
  it("listEntries returns >= 5 entries", () => {
    const entries = listEntries();
    expect(entries.length).toBeGreaterThanOrEqual(5);
  });

  it("entries have unique ids", () => {
    const ids = listEntries().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("entriesByCategory filters", () => {
    const slash = entriesByCategory("slash-command");
    expect(slash.length).toBeGreaterThanOrEqual(1);
    expect(slash.every((e) => e.category === "slash-command")).toBe(true);
  });

  it("entriesByTags requires ALL tags present", () => {
    const all = entriesByTags([]);
    expect(all).toEqual(listEntries());
    const tagged = entriesByTags(["pr"]);
    expect(tagged.every((e) => e.tags.includes("pr"))).toBe(true);
    const empty = entriesByTags(["nonexistent-tag-xyz"]);
    expect(empty).toEqual([]);
  });

  it("getEntry by id", () => {
    expect(getEntry("slash-cmd-pr-summary")?.title).toBe("/pr-summary");
    expect(getEntry("nope")).toBeUndefined();
  });

  it("catalog is frozen and immutable", () => {
    const entries = listEntries();
    expect(Object.isFrozen(entries)).toBe(true);
  });
});
