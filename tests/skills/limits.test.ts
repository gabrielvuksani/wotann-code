/**
 * Tests for src/skills/limits.ts — the Zed port for skill size caps and
 * concurrent FS limit. Covers:
 *   - Single-file size threshold (over throws, under passes, edge case at exact limit)
 *   - Aggregate descriptions threshold (over throws, under passes, edge cases)
 *   - withSkillIoConcurrency: respects cap, preserves order, propagates errors
 *   - Error types carry the offending pathname / measurement.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_SKILL_FILE_SIZE,
  MAX_SKILL_DESCRIPTIONS_SIZE,
  SKILL_IO_CONCURRENCY,
  validateSkillFileSize,
  validateSkillDescriptionsTotal,
  withSkillIoConcurrency,
  SkillTooLargeError,
  SkillDescriptionsTooBigError,
} from "../../src/skills/limits.js";

describe("constants", () => {
  it("MAX_SKILL_FILE_SIZE is 100 KiB", () => {
    expect(MAX_SKILL_FILE_SIZE).toBe(100 * 1024);
  });

  it("MAX_SKILL_DESCRIPTIONS_SIZE is 50 KiB", () => {
    expect(MAX_SKILL_DESCRIPTIONS_SIZE).toBe(50 * 1024);
  });

  it("SKILL_IO_CONCURRENCY is 16", () => {
    expect(SKILL_IO_CONCURRENCY).toBe(16);
  });
});

describe("validateSkillFileSize", () => {
  it("throws SkillTooLargeError when bytes exceed the limit", () => {
    expect(() =>
      validateSkillFileSize("/tmp/giant.md", MAX_SKILL_FILE_SIZE + 1),
    ).toThrow(SkillTooLargeError);
  });

  it("does not throw when bytes are under the limit", () => {
    expect(() => validateSkillFileSize("/tmp/small.md", 1024)).not.toThrow();
  });

  it("does not throw at exact limit", () => {
    expect(() =>
      validateSkillFileSize("/tmp/boundary.md", MAX_SKILL_FILE_SIZE),
    ).not.toThrow();
  });

  it("does not throw on zero bytes", () => {
    expect(() => validateSkillFileSize("/tmp/empty.md", 0)).not.toThrow();
  });

  it("SkillTooLargeError carries the offending pathname and size", () => {
    let caught: SkillTooLargeError | null = null;
    const offending = "/etc/wotann/skills/oversize.md";
    try {
      validateSkillFileSize(offending, 5 * 1024 * 1024);
    } catch (e) {
      if (e instanceof SkillTooLargeError) caught = e;
    }
    expect(caught).not.toBeNull();
    expect(caught!.path).toBe(offending);
    expect(caught!.size).toBe(5 * 1024 * 1024);
    expect(caught!.limit).toBe(MAX_SKILL_FILE_SIZE);
    expect(caught!.message).toContain(offending);
    expect(caught!.name).toBe("SkillTooLargeError");
  });
});

describe("validateSkillDescriptionsTotal", () => {
  it("passes for descriptions summing just under the limit", () => {
    // 99 strings of 510 chars = 50,490 chars (under 51,200).
    const just_under = Array.from({ length: 99 }, () => "x".repeat(510));
    expect(() => validateSkillDescriptionsTotal(just_under)).not.toThrow();
  });

  it("throws for descriptions summing just over the limit", () => {
    // 51 strings of 1024 = 52,224 chars > 51,200.
    const just_over = Array.from({ length: 51 }, () => "x".repeat(1024));
    expect(() => validateSkillDescriptionsTotal(just_over)).toThrow(
      SkillDescriptionsTooBigError,
    );
  });

  it("passes at exact limit", () => {
    const one = "x".repeat(MAX_SKILL_DESCRIPTIONS_SIZE);
    expect(() => validateSkillDescriptionsTotal([one])).not.toThrow();
  });

  it("throws at exact limit + 1", () => {
    const one = "x".repeat(MAX_SKILL_DESCRIPTIONS_SIZE + 1);
    expect(() => validateSkillDescriptionsTotal([one])).toThrow(
      SkillDescriptionsTooBigError,
    );
  });

  it("passes for empty array", () => {
    expect(() => validateSkillDescriptionsTotal([])).not.toThrow();
  });

  it("SkillDescriptionsTooBigError reports total + count + limit", () => {
    const big = Array.from({ length: 5 }, () => "x".repeat(20_000));
    let caught: SkillDescriptionsTooBigError | null = null;
    try {
      validateSkillDescriptionsTotal(big);
    } catch (e) {
      if (e instanceof SkillDescriptionsTooBigError) caught = e;
    }
    expect(caught).not.toBeNull();
    expect(caught!.total).toBe(5 * 20_000);
    expect(caught!.count).toBe(5);
    expect(caught!.limit).toBe(MAX_SKILL_DESCRIPTIONS_SIZE);
    expect(caught!.name).toBe("SkillDescriptionsTooBigError");
  });
});

describe("withSkillIoConcurrency — concurrency cap", () => {
  it("respects SKILL_IO_CONCURRENCY (no more than cap in flight at once)", async () => {
    // Track concurrent in-flight count. Each task increments a counter,
    // awaits a tick, then decrements. If the cap holds, the maximum
    // observed value must never exceed SKILL_IO_CONCURRENCY.
    let inFlight = 0;
    let maxInFlight = 0;

    const TASK_COUNT = SKILL_IO_CONCURRENCY * 3 + 5; // 53 tasks vs 16 cap.

    const tasks = Array.from({ length: TASK_COUNT }, (_, i) => async (): Promise<number> => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      // Yield a few microtasks so other workers can interleave.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      inFlight--;
      return i;
    });

    await withSkillIoConcurrency(tasks);

    expect(maxInFlight).toBeLessThanOrEqual(SKILL_IO_CONCURRENCY);
    // Sanity: with > cap tasks, concurrency should actually saturate the cap.
    expect(maxInFlight).toBeGreaterThan(1);
  });
});

describe("withSkillIoConcurrency — return order", () => {
  it("preserves input order regardless of completion order", async () => {
    // Each task resolves after a delay tied to its REVERSE index (so later
    // tasks finish first). Returned array must still be [0, 1, 2, ... N-1].
    const N = 32;
    const tasks = Array.from({ length: N }, (_, i) => async () => {
      // Smaller delay for higher indices -> they finish first.
      await new Promise((r) => setTimeout(r, (N - i) % 5));
      return i;
    });

    const results = await withSkillIoConcurrency(tasks);
    expect(results).toEqual(Array.from({ length: N }, (_, i) => i));
  });

  it("returns empty array for empty input", async () => {
    const results = await withSkillIoConcurrency([]);
    expect(results).toEqual([]);
  });

  it("handles a single task", async () => {
    const results = await withSkillIoConcurrency([async () => 42]);
    expect(results).toEqual([42]);
  });
});

describe("withSkillIoConcurrency — error propagation", () => {
  it("propagates the first rejection", async () => {
    const tasks = [
      async () => 1,
      async () => {
        throw new Error("task-2-failed");
      },
      async () => 3,
    ];
    await expect(withSkillIoConcurrency(tasks)).rejects.toThrow("task-2-failed");
  });
});
