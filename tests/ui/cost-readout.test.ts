/**
 * Unit tests for formatCostReadout (crush v0.65 hypercredit pattern).
 *
 * Coverage:
 *   - Standard banner shape.
 *   - Sub-cent USD shows 3 decimals; >= $1 shows 2 decimals.
 *   - Token compaction: <1000 raw, K, M.
 *   - Elapsed: seconds, minutes, hours, hours+minutes.
 *   - Vendor prefix stripping ("anthropic/claude-..." -> "sonnet").
 *   - Pure / deterministic when `now` is provided.
 *   - Robust to negative / NaN inputs.
 */

import { describe, expect, it } from "vitest";
import {
  formatCostReadout,
  COST_READOUT_SEPARATOR,
  __internals,
} from "../../src/ui/cost-readout.js";

const SEP = COST_READOUT_SEPARATOR;

describe("formatCostReadout — happy path", () => {
  it("renders the documented shape", () => {
    const out = formatCostReadout({
      totalUsd: 0.024,
      model: "anthropic/claude-4.7-sonnet",
      inputTokens: 12_000,
      outputTokens: 4_000,
      sessionStart: 0,
      now: 3 * 60 * 1000,
    });
    expect(out).toBe(`$0.024${SEP}sonnet${SEP}12K in / 4K out${SEP}3m elapsed`);
  });

  it("uses 2 decimals for USD >= $1", () => {
    const out = formatCostReadout({
      totalUsd: 12.345,
      model: "haiku",
      inputTokens: 0,
      outputTokens: 0,
      sessionStart: 0,
      now: 1000,
    });
    expect(out.startsWith("$12.35")).toBe(true);
  });

  it("uses 3 decimals for sub-cent USD", () => {
    const out = formatCostReadout({
      totalUsd: 0.001,
      model: "haiku",
      inputTokens: 0,
      outputTokens: 0,
      sessionStart: 0,
      now: 1000,
    });
    expect(out.startsWith("$0.001")).toBe(true);
  });
});

describe("formatTokens", () => {
  it("keeps small values raw", () => {
    expect(__internals.formatTokens(42)).toBe("42");
  });
  it("uses K for thousands with one decimal", () => {
    expect(__internals.formatTokens(1500)).toBe("1.5K");
  });
  it("rounds K when 100K+", () => {
    expect(__internals.formatTokens(123_456)).toBe("123K");
  });
  it("uses M for millions", () => {
    expect(__internals.formatTokens(2_500_000)).toBe("2.5M");
  });
  it("returns 0 for zero / negative", () => {
    expect(__internals.formatTokens(0)).toBe("0");
    expect(__internals.formatTokens(-5)).toBe("0");
  });
});

describe("formatElapsed", () => {
  it("renders seconds under a minute", () => {
    expect(__internals.formatElapsed(45 * 1000)).toBe("45s");
  });
  it("renders minutes under an hour", () => {
    expect(__internals.formatElapsed(15 * 60 * 1000)).toBe("15m");
  });
  it("renders hours when over an hour", () => {
    expect(__internals.formatElapsed(2 * 60 * 60 * 1000)).toBe("2h");
  });
  it("renders hours+minutes when not whole-hour", () => {
    expect(__internals.formatElapsed(2 * 60 * 60 * 1000 + 30 * 60 * 1000)).toBe("2h30m");
  });
  it("returns 0s for negative / NaN", () => {
    expect(__internals.formatElapsed(-100)).toBe("0s");
    expect(__internals.formatElapsed(Number.NaN)).toBe("0s");
  });
});

describe("compactModelLabel", () => {
  it("strips vendor prefix", () => {
    expect(__internals.compactModelLabel("anthropic/claude-4.7-sonnet")).toBe("sonnet");
  });
  it("preserves opus and haiku", () => {
    expect(__internals.compactModelLabel("claude-3-opus")).toBe("opus");
    expect(__internals.compactModelLabel("haiku")).toBe("haiku");
  });
  it("falls through unknown families", () => {
    expect(__internals.compactModelLabel("gpt-4o-mini")).toBe("gpt-4o-mini");
  });
  it("returns 'model' for empty input", () => {
    expect(__internals.compactModelLabel("")).toBe("model");
  });
});

describe("formatCostReadout — purity & robustness", () => {
  it("is deterministic when `now` is provided", () => {
    const args = {
      totalUsd: 0.5,
      model: "sonnet",
      inputTokens: 100,
      outputTokens: 50,
      sessionStart: 1000,
      now: 5000,
    };
    expect(formatCostReadout(args)).toBe(formatCostReadout(args));
  });

  it("clamps negative usd to $0.000", () => {
    const out = formatCostReadout({
      totalUsd: -1,
      model: "sonnet",
      inputTokens: 0,
      outputTokens: 0,
      sessionStart: 0,
      now: 1000,
    });
    expect(out.startsWith("$0.000")).toBe(true);
  });

  it("uses Date.now when `now` is omitted", () => {
    const out = formatCostReadout({
      totalUsd: 0,
      model: "sonnet",
      inputTokens: 0,
      outputTokens: 0,
      sessionStart: Date.now() - 5000,
    });
    // Elapsed should be roughly 5s; we just assert the suffix shape.
    expect(out.endsWith("elapsed")).toBe(true);
  });
});
