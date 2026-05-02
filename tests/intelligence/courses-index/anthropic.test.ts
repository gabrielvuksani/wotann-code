import { describe, it, expect } from "vitest";
import {
  ANTHROPIC_COURSES,
  findCourse,
  coursesByTopic,
  coursesUpToDifficulty,
  recommendedOrder,
} from "../../../src/intelligence/courses-index/anthropic.js";

describe("courses-index/anthropic", () => {
  it("catalog has multiple courses across topics", () => {
    expect(ANTHROPIC_COURSES.length).toBeGreaterThanOrEqual(5);
    const topics = new Set(ANTHROPIC_COURSES.map((c) => c.topic));
    expect(topics.size).toBeGreaterThanOrEqual(4);
  });

  it("findCourse returns null on unknown — honest stub", () => {
    expect(findCourse("nope")).toBeNull();
    expect(findCourse("")).toBeNull();
  });

  it("findCourse returns the matching course", () => {
    const c = findCourse("tool-use");
    expect(c).not.toBeNull();
    expect(c?.topic).toBe("tool-use");
  });

  it("coursesByTopic filters correctly", () => {
    const evals = coursesByTopic("evaluations");
    expect(evals.length).toBeGreaterThan(0);
    for (const c of evals) {
      expect(c.topic).toBe("evaluations");
    }
  });

  it("coursesUpToDifficulty respects ordering", () => {
    const introOnly = coursesUpToDifficulty("intro");
    for (const c of introOnly) {
      expect(c.difficulty).toBe("intro");
    }
    const upToInter = coursesUpToDifficulty("intermediate");
    expect(upToInter.length).toBeGreaterThanOrEqual(introOnly.length);
  });

  it("recommendedOrder is non-decreasing in difficulty", () => {
    const order = recommendedOrder();
    const rank: Record<string, number> = {
      intro: 0,
      intermediate: 1,
      advanced: 2,
    };
    for (let i = 1; i < order.length; i++) {
      const prev = order[i - 1];
      const cur = order[i];
      if (prev !== undefined && cur !== undefined) {
        expect(rank[prev.difficulty]! <= rank[cur.difficulty]!).toBe(true);
      }
    }
  });
});
