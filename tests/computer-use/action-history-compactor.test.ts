/**
 * Tests for src/computer-use/action-history-compactor.ts.
 *
 * Verifies:
 *   - empty input -> 0/0/empty
 *   - N <= tail -> all verbatim, summary=""
 *   - N > tail -> tail verbatim, others summarized
 *   - xml format shape (`<step N type="..." target="..." outcome="..." />`)
 *   - markdown format shape (`- step N: ... -> success`)
 *   - compact format shape (`[N] type(target) ok`)
 *   - includeCoords=true emits x,y
 *   - outcome flag preserved per entry (success/failure/skipped)
 *   - free-form text trimmed at 100 chars in summary
 *   - input is not mutated (deep-frozen input + post-call equality)
 *   - default format is xml
 *   - default tail count is 5
 *   - negative / fractional tail count is clamped
 */
import { describe, expect, it } from "vitest";
import {
  ACTION_HISTORY_TEXT_MAX_CHARS,
  type RawActionEntry,
  compactActionHistory,
} from "../../src/computer-use/action-history-compactor.js";

// -- Fixtures ---------------------------------------------------------

function makeEntry(
  i: number,
  overrides: Partial<RawActionEntry> = {},
): RawActionEntry {
  const base: RawActionEntry = {
    timestamp: 1_000 + i,
    action: { type: "click", target: `Element-${i}` },
    screenshot: `screen-${i}`,
    outcome: "success",
    ...overrides,
  };
  return base;
}

/** Deep-freeze an array of entries so any mutation would throw in
 *  strict mode (vitest runs ESM strict by default). */
function deepFreezeEntries(entries: RawActionEntry[]): readonly RawActionEntry[] {
  const frozen = entries.map((e) => {
    const action = Object.freeze({ ...e.action });
    return Object.freeze({ ...e, action });
  });
  return Object.freeze(frozen);
}

// -- Tests ------------------------------------------------------------

describe("compactActionHistory", () => {
  it("returns an empty result for an empty input", () => {
    const r = compactActionHistory([]);
    expect(r.totalSteps).toBe(0);
    expect(r.compressedSteps).toBe(0);
    expect(r.verbatim).toEqual([]);
    expect(r.summary).toBe("");
  });

  it("keeps everything verbatim when N <= verbatimTailCount", () => {
    const entries = deepFreezeEntries([makeEntry(0), makeEntry(1), makeEntry(2)]);
    const r = compactActionHistory(entries, { verbatimTailCount: 5 });
    expect(r.totalSteps).toBe(3);
    expect(r.compressedSteps).toBe(0);
    expect(r.verbatim).toHaveLength(3);
    expect(r.summary).toBe("");
  });

  it("summarizes older entries and keeps the tail verbatim when N > tail", () => {
    const entries = deepFreezeEntries(
      Array.from({ length: 8 }, (_, i) => makeEntry(i)),
    );
    const r = compactActionHistory(entries, { verbatimTailCount: 3 });
    expect(r.totalSteps).toBe(8);
    expect(r.compressedSteps).toBe(5);
    expect(r.verbatim).toHaveLength(3);
    // Tail entries must be the LAST three by index (5, 6, 7).
    expect(r.verbatim[0]?.action.target).toBe("Element-5");
    expect(r.verbatim[1]?.action.target).toBe("Element-6");
    expect(r.verbatim[2]?.action.target).toBe("Element-7");
    // Summary lines must reference steps 1..5 by 1-based index.
    expect(r.summary).toMatch(/step="1"/);
    expect(r.summary).toMatch(/step="5"/);
    expect(r.summary).not.toMatch(/step="6"/);
  });

  it("emits the documented XML shape", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, { action: { type: "click", target: "Submit button" } }),
      makeEntry(1),
      makeEntry(2),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 2,
      summaryFormat: "xml",
    });
    // Only entry 0 should be summarized; tail keeps 1 + 2.
    expect(r.compressedSteps).toBe(1);
    expect(r.summary).toBe(
      `<step step="1" type="click" target="Submit button" outcome="success" />`,
    );
  });

  it("emits the documented markdown shape", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, {
        action: { type: "click", target: "Submit button" },
        outcome: "success",
      }),
      makeEntry(1),
      makeEntry(2),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 2,
      summaryFormat: "markdown",
    });
    expect(r.summary).toBe(`- step 1: click Submit button -> success`);
  });

  it("emits the documented compact shape", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, {
        action: { type: "click", target: "Submit button" },
        outcome: "success",
      }),
      makeEntry(1),
      makeEntry(2),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 2,
      summaryFormat: "compact",
    });
    expect(r.summary).toBe(`[1] click(Submit button) ok`);
  });

  it("includes coordinates when includeCoords is true", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, {
        action: { type: "click", target: "Btn", coords: { x: 42, y: 99 } },
      }),
      makeEntry(1),
      makeEntry(2),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 2,
      summaryFormat: "xml",
      includeCoords: true,
    });
    expect(r.summary).toMatch(/x="42"/);
    expect(r.summary).toMatch(/y="99"/);
  });

  it("preserves the outcome flag per entry (success/failure/skipped)", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, { outcome: "success" }),
      makeEntry(1, { outcome: "failure" }),
      makeEntry(2, { outcome: "skipped" }),
      makeEntry(3),
      makeEntry(4),
      makeEntry(5),
      makeEntry(6),
      makeEntry(7),
    ]);
    const r = compactActionHistory(entries, { verbatimTailCount: 5 });
    expect(r.compressedSteps).toBe(3);
    expect(r.summary).toMatch(/step="1"[^/]*outcome="success"/);
    expect(r.summary).toMatch(/step="2"[^/]*outcome="failure"/);
    expect(r.summary).toMatch(/step="3"[^/]*outcome="skipped"/);
  });

  it("trims free-form text to 100 chars in the summary", () => {
    // Build a 250-char payload that MUST be visibly truncated.
    const longText = "x".repeat(250);
    const entries = deepFreezeEntries([
      makeEntry(0, { action: { type: "type", text: longText } }),
      makeEntry(1),
      makeEntry(2),
      makeEntry(3),
      makeEntry(4),
      makeEntry(5),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 5,
      summaryFormat: "xml",
    });
    expect(ACTION_HISTORY_TEXT_MAX_CHARS).toBe(100);
    // The truncated text must end with "..." and total exactly 100.
    const match = r.summary.match(/text="([^"]+)"/);
    expect(match).not.toBeNull();
    const renderedText = match?.[1] ?? "";
    expect(renderedText).toHaveLength(100);
    expect(renderedText.endsWith("...")).toBe(true);
  });

  it("does not mutate the input array or any of its entries", () => {
    const inputEntries = [
      makeEntry(0),
      makeEntry(1),
      makeEntry(2),
      makeEntry(3),
      makeEntry(4),
      makeEntry(5),
      makeEntry(6),
    ];
    const frozen = deepFreezeEntries(inputEntries);
    // Capture a JSON snapshot BEFORE the call; assert byte-equality after.
    const before = JSON.stringify(frozen);
    const r = compactActionHistory(frozen, {
      verbatimTailCount: 3,
      summaryFormat: "compact",
    });
    expect(JSON.stringify(frozen)).toBe(before);
    // Result + nested arrays must be frozen.
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.verbatim)).toBe(true);
    // And the returned verbatim should reference the SAME entry
    // objects (no clone): identity preserved per QB#1 immutability.
    expect(r.verbatim[0]).toBe(frozen[4]);
    expect(r.verbatim[1]).toBe(frozen[5]);
    expect(r.verbatim[2]).toBe(frozen[6]);
  });

  it("defaults to XML format and tail of 5 when options omitted", () => {
    const entries = deepFreezeEntries(
      Array.from({ length: 7 }, (_, i) => makeEntry(i)),
    );
    const r = compactActionHistory(entries);
    expect(r.compressedSteps).toBe(2);
    expect(r.verbatim).toHaveLength(5);
    // Default format is XML -- the summary opens with the `<step ` tag.
    expect(r.summary.startsWith("<step ")).toBe(true);
  });

  it("clamps negative or fractional tail counts safely", () => {
    const entries = deepFreezeEntries([makeEntry(0), makeEntry(1), makeEntry(2)]);

    const neg = compactActionHistory(entries, { verbatimTailCount: -3 });
    expect(neg.compressedSteps).toBe(3);
    expect(neg.verbatim).toHaveLength(0);

    const frac = compactActionHistory(entries, { verbatimTailCount: 2.7 });
    // 2.7 floors to 2 -- last 2 verbatim, 1 summarized.
    expect(frac.compressedSteps).toBe(1);
    expect(frac.verbatim).toHaveLength(2);

    const nan = compactActionHistory(entries, { verbatimTailCount: Number.NaN });
    // NaN falls back to the default of 5; everything stays verbatim.
    expect(nan.compressedSteps).toBe(0);
    expect(nan.verbatim).toHaveLength(3);
  });

  it("escapes XML-unsafe characters in target/text/notes", () => {
    const entries = deepFreezeEntries([
      makeEntry(0, {
        action: { type: "click", target: `Cancel & "Close" <button>` },
        notes: "user's choice",
      }),
      makeEntry(1),
      makeEntry(2),
    ]);
    const r = compactActionHistory(entries, {
      verbatimTailCount: 2,
      summaryFormat: "xml",
    });
    expect(r.summary).toMatch(/target="Cancel &amp; &quot;Close&quot; &lt;button&gt;"/);
    expect(r.summary).toMatch(/notes="user&apos;s choice"/);
  });
});
