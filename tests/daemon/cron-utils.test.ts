/**
 * Tests for src/daemon/cron-utils.ts (extracted from kairos.ts in S0-14).
 *
 * Coverage strategy:
 *   - matchCronField: wildcards, exact, step (* /N), comma list, range (a-b)
 *   - max-value rejection
 *   - matchesCronSchedule: full UTC schedule matching across all 5 fields
 *   - DST-safe (UTC) — explicit UTC date construction
 *   - Malformed schedule (<5 parts) -> false
 */

import { describe, it, expect } from "vitest";
import {
  matchCronField,
  matchesCronSchedule,
} from "../../src/daemon/cron-utils.js";

describe("matchCronField", () => {
  it("returns true for wildcard '*'", () => {
    expect(matchCronField("*", 0, 59)).toBe(true);
    expect(matchCronField("*", 59, 59)).toBe(true);
  });

  it("returns true for exact match", () => {
    expect(matchCronField("5", 5, 59)).toBe(true);
    expect(matchCronField("5", 6, 59)).toBe(false);
  });

  it("returns false when value exceeds max", () => {
    expect(matchCronField("60", 60, 59)).toBe(false);
  });

  it("step matcher: */5 matches multiples of 5", () => {
    expect(matchCronField("*/5", 0, 59)).toBe(true);
    expect(matchCronField("*/5", 5, 59)).toBe(true);
    expect(matchCronField("*/5", 6, 59)).toBe(false);
    expect(matchCronField("*/5", 10, 59)).toBe(true);
  });

  it("step matcher: */0 never matches (step=0 guard)", () => {
    expect(matchCronField("*/0", 0, 59)).toBe(false);
  });

  it("enumerated list matcher: '1,3,5'", () => {
    expect(matchCronField("1,3,5", 1, 59)).toBe(true);
    expect(matchCronField("1,3,5", 3, 59)).toBe(true);
    expect(matchCronField("1,3,5", 5, 59)).toBe(true);
    expect(matchCronField("1,3,5", 2, 59)).toBe(false);
    expect(matchCronField("1,3,5", 4, 59)).toBe(false);
  });

  it("range matcher: '5-10'", () => {
    expect(matchCronField("5-10", 5, 59)).toBe(true);
    expect(matchCronField("5-10", 7, 59)).toBe(true);
    expect(matchCronField("5-10", 10, 59)).toBe(true);
    expect(matchCronField("5-10", 4, 59)).toBe(false);
    expect(matchCronField("5-10", 11, 59)).toBe(false);
  });
});

describe("matchesCronSchedule", () => {
  it("matches a known UTC moment for `*/5 * * * *`", () => {
    // 2024-01-15T08:05:00Z — minute 5 is a multiple of 5
    const now = new Date(Date.UTC(2024, 0, 15, 8, 5, 0));
    expect(matchesCronSchedule("*/5 * * * *", now)).toBe(true);
  });

  it("does NOT match when minute is not a multiple", () => {
    const now = new Date(Date.UTC(2024, 0, 15, 8, 3, 0));
    expect(matchesCronSchedule("*/5 * * * *", now)).toBe(false);
  });

  it("matches `0 9 * * 1` only on Monday 09:00 UTC", () => {
    // 2024-01-15 is a Monday
    const monday = new Date(Date.UTC(2024, 0, 15, 9, 0, 0));
    expect(matchesCronSchedule("0 9 * * 1", monday)).toBe(true);

    const tuesday = new Date(Date.UTC(2024, 0, 16, 9, 0, 0));
    expect(matchesCronSchedule("0 9 * * 1", tuesday)).toBe(false);

    const mondayWrongHour = new Date(Date.UTC(2024, 0, 15, 10, 0, 0));
    expect(matchesCronSchedule("0 9 * * 1", mondayWrongHour)).toBe(false);
  });

  it("returns false when schedule has fewer than 5 fields", () => {
    const now = new Date(Date.UTC(2024, 0, 15, 8, 0, 0));
    expect(matchesCronSchedule("* * * *", now)).toBe(false);
    expect(matchesCronSchedule("", now)).toBe(false);
  });

  it("uses UTC consistently (DST-safe)", () => {
    // 02:30 UTC always exists regardless of local DST
    const utcDate = new Date(Date.UTC(2024, 2, 10, 2, 30, 0)); // Mar 10 (US DST)
    expect(matchesCronSchedule("30 2 * * *", utcDate)).toBe(true);
  });

  it("matches every field simultaneously", () => {
    const now = new Date(Date.UTC(2024, 5, 15, 12, 30, 0)); // June 15, 12:30 UTC
    expect(matchesCronSchedule("30 12 15 6 *", now)).toBe(true);
  });
});
