/**
 * Tests for the Tool Result Summarizer middleware.
 *
 * Covers:
 *   - Passthrough for medium/large/unknown tiers
 *   - Passthrough for tool results below threshold
 *   - Summarization preserves head + tail bytes exactly
 *   - Highlights extraction (errors, fails, warnings, fatals)
 *   - 10-line cap on highlights
 *   - Canonical marker line always present
 *   - `preserveTools` set respected (Read never summarized)
 *   - Tier filter (tiny+small triggers, medium passes through)
 *   - Configurable thresholds (custom summarizeAbove)
 *   - QB#1 immutability (returns NEW object, never mutates input)
 *   - QB#7 per-call state (no shared mutable state across calls)
 *   - Missing active-model-resolver → safe passthrough
 */

import { describe, it, expect } from "vitest";
import {
  createToolResultSummarizerMiddleware,
  buildSummary,
  __test__,
  type SummarizerConfig,
} from "../../src/middleware/tool-result-summarizer.js";
import type { MiddlewareContext, AgentResult } from "../../src/middleware/types.js";

// ── Helpers ───────────────────────────────────────────────────────────────

function makeCtx(overrides?: Partial<MiddlewareContext>): MiddlewareContext {
  return {
    sessionId: "test-session",
    userMessage: "test",
    recentHistory: [],
    workingDir: "/tmp/test",
    ...overrides,
  };
}

function makeResult(overrides?: Partial<AgentResult>): AgentResult {
  return {
    content: "",
    success: true,
    ...overrides,
  };
}

/** Build a payload of approximately `chars` bytes, deterministic. */
function makePayload(chars: number, prefix = "line"): string {
  const out: string[] = [];
  let total = 0;
  let i = 0;
  while (total < chars) {
    const line = `${prefix} ${i}: some uneventful content`;
    out.push(line);
    total += line.length + 1; // +1 for newline
    i++;
  }
  return out.join("\n");
}

const SMALL_MODEL = "gemma-3-4b-it"; // small tier (4B)
const TINY_MODEL = "phi-3-2b"; // tiny tier (2B)
const MEDIUM_MODEL = "qwen2.5-coder:14b"; // medium tier (14B)
const LARGE_MODEL = "claude-opus-4-7"; // large tier (frontier)
const UNKNOWN_MODEL = "mystery-model"; // unknown tier

// ── Module sanity ─────────────────────────────────────────────────────────

describe("tool-result-summarizer module sanity", () => {
  it("DEFAULT_CONFIG fires on tiny + small tiers", () => {
    expect(__test__.DEFAULT_CONFIG.activeTiers.has("tiny")).toBe(true);
    expect(__test__.DEFAULT_CONFIG.activeTiers.has("small")).toBe(true);
    expect(__test__.DEFAULT_CONFIG.activeTiers.has("medium")).toBe(false);
    expect(__test__.DEFAULT_CONFIG.activeTiers.has("large")).toBe(false);
  });

  it("DEFAULT_CONFIG preserves Read by default", () => {
    expect(__test__.DEFAULT_CONFIG.preserveTools.has("Read")).toBe(true);
  });

  it("highlight pattern matches errors/fails/warnings/fatals/causes", () => {
    expect(__test__.HIGHLIGHT_PATTERN.test("ReferenceError: x is not defined")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("FAIL tests/foo.test.ts")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("warning: deprecated")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("fatal: out of memory")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("Caused by: ECONNREFUSED")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("✗ assertion failed")).toBe(true);
    expect(__test__.HIGHLIGHT_PATTERN.test("just a routine info line")).toBe(false);
  });
});

// ── Passthrough conditions ────────────────────────────────────────────────

describe("passthrough conditions", () => {
  it("no resolver → passthrough (QB#6 honest fallback)", async () => {
    const mw = createToolResultSummarizerMiddleware();
    const result = makeResult({
      content: makePayload(10_000),
      toolName: "Bash",
    });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result); // reference-equal
  });

  it("resolver returns undefined → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => undefined,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("resolver returns empty string → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => "",
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("medium-tier model → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => MEDIUM_MODEL,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("large-tier model → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => LARGE_MODEL,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("unknown-tier model → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => UNKNOWN_MODEL,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("content below summarizeAbove → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const result = makeResult({ content: "short content", toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("empty content → passthrough", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const result = makeResult({ content: "", toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("preserveTools entry (Read) → never summarized even when oversized", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const result = makeResult({ content: makePayload(50_000), toolName: "Read" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
    expect(out.content.length).toBe(result.content.length);
  });
});

// ── Summarization correctness ─────────────────────────────────────────────

describe("summarization correctness", () => {
  it("summarizes for small-tier model when content exceeds threshold", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).not.toBe(result); // new object
    expect(out.content).not.toBe(original);
    expect(out.content.length).toBeLessThan(original.length);
    expect(out.content).toMatch(/\[SUMMARIZED: \d+ lines, \d+ chars, tool=Bash\]/);
  });

  it("summarizes for tiny-tier model when content exceeds threshold", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => TINY_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).not.toBe(result);
    expect(out.content).toMatch(/\[SUMMARIZED: \d+ lines, \d+ chars, tool=Bash\]/);
  });

  it("preserves head bytes exactly (default 400)", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    // The summarized payload starts with the first 400 chars of the original.
    expect(out.content.startsWith(original.slice(0, 400))).toBe(true);
  });

  it("preserves tail bytes exactly (default 400)", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out.content.endsWith(original.slice(-400))).toBe(true);
  });

  it("canonical marker line is always present on summarization", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "RunTests" });
    const out = await mw.after!(makeCtx(), result);
    expect(out.content).toContain("[SUMMARIZED:");
    expect(out.content).toContain("tool=RunTests");
  });

  it("uses 'unknown' tool name in marker when toolName missing", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = makeResult({ content: original }); // no toolName
    const out = await mw.after!(makeCtx(), result);
    expect(out.content).toContain("tool=unknown");
  });

  it("extracts error highlights from interior", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    // Sandwich error lines in a payload large enough to trigger
    // summarization (> 4000 default). The interior pad pushes total
    // size above the threshold while keeping error lines in the
    // interior slice (not the verbatim head or tail).
    const head = "H".repeat(500);
    const errors = [
      "ReferenceError: foo is not defined",
      "  at fn (file.js:1:1)",
      "warning: deprecated API",
      "fatal: heap out of memory",
      "Caused by: ECONNREFUSED 127.0.0.1:5432",
    ].join("\n");
    const middlePad = "M".repeat(5000);
    const tail = "T".repeat(500);
    const padded = `${head}\n${errors}\n${middlePad}\n${tail}`;
    const result = makeResult({ content: padded, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    // Must have summarized (different reference) and still preserve the
    // load-bearing error lines via highlights.
    expect(out).not.toBe(result);
    expect(out.content).toContain("[SUMMARIZED:");
    expect(out.content).toContain("ReferenceError: foo is not defined");
    expect(out.content).toContain("warning: deprecated API");
    expect(out.content).toContain("fatal: heap out of memory");
    expect(out.content).toContain("Caused by: ECONNREFUSED 127.0.0.1:5432");
  });

  it("caps highlights at maxHighlights (default 10)", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    // Build a payload where the 25 distinct error lines sit firmly in
    // the interior (between keepHead=400 and last keepTail=400 bytes),
    // so they're subject to the highlights cap rather than the verbatim
    // tail preservation.
    const head = "H".repeat(500); // > keepHead so head is plain padding
    const errorBlock = Array.from({ length: 25 }, (_, i) => `error: failure number ${i}`).join("\n");
    const middlePad = "M".repeat(5000); // push errors away from the tail AND ensure total > summarizeAbove (4000)
    const tail = "T".repeat(500); // > keepTail so tail is plain padding
    const padded = `${head}\n${errorBlock}\n${middlePad}\n${tail}`;
    const result = makeResult({ content: padded, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    // Count distinct "error: failure number N" occurrences in the summary.
    const matches = out.content.match(/error: failure number \d+/g) ?? [];
    expect(matches.length).toBeLessThanOrEqual(10);
    expect(matches.length).toBeGreaterThan(0);
  });

  it("appends a trace note to followUp on summarization", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out.followUp).toBeDefined();
    expect(out.followUp).toContain("[ToolResultSummarizer]");
    expect(out.followUp).toContain("small-tier");
  });

  it("preserves existing followUp when summarizing", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const result = makeResult({
      content: makePayload(10_000),
      toolName: "Bash",
      followUp: "prior follow-up note",
    });
    const out = await mw.after!(makeCtx(), result);
    expect(out.followUp).toContain("prior follow-up note");
    expect(out.followUp).toContain("[ToolResultSummarizer]");
  });
});

// ── Configurable thresholds ───────────────────────────────────────────────

describe("configurable thresholds", () => {
  it("respects custom summarizeAbove threshold", async () => {
    const mw = createToolResultSummarizerMiddleware(
      { summarizeAbove: 100 },
      { activeModelResolver: () => SMALL_MODEL },
    );
    // 200-char payload exceeds the 100-char threshold even though it's
    // below the default 4000-char floor.
    const result = makeResult({ content: makePayload(200), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out.content).toContain("[SUMMARIZED:");
  });

  it("respects custom activeTiers (medium triggers when included)", async () => {
    const mw = createToolResultSummarizerMiddleware(
      { activeTiers: new Set(["medium"]) },
      { activeModelResolver: () => MEDIUM_MODEL },
    );
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).not.toBe(result);
    expect(out.content).toContain("[SUMMARIZED:");
  });

  it("respects custom preserveTools (Bash protected)", async () => {
    const mw = createToolResultSummarizerMiddleware(
      { preserveTools: new Set(["Bash"]) },
      { activeModelResolver: () => SMALL_MODEL },
    );
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("respects custom keepHead and keepTail", async () => {
    const mw = createToolResultSummarizerMiddleware(
      { keepHead: 100, keepTail: 100 },
      { activeModelResolver: () => SMALL_MODEL },
    );
    const original = makePayload(10_000);
    const result = makeResult({ content: original, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out.content.startsWith(original.slice(0, 100))).toBe(true);
    expect(out.content.endsWith(original.slice(-100))).toBe(true);
  });

  it("respects custom maxHighlights cap", async () => {
    const mw = createToolResultSummarizerMiddleware(
      { maxHighlights: 3 },
      { activeModelResolver: () => SMALL_MODEL },
    );
    // Same shape as the default-cap test: error lines firmly in interior.
    const head = "H".repeat(500);
    const errorBlock = Array.from({ length: 25 }, (_, i) => `error: distinct ${i}`).join("\n");
    const middlePad = "M".repeat(5000); // > summarizeAbove so summarization fires
    const tail = "T".repeat(500);
    const padded = `${head}\n${errorBlock}\n${middlePad}\n${tail}`;
    const result = makeResult({ content: padded, toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    const matches = out.content.match(/error: distinct \d+/g) ?? [];
    expect(matches.length).toBeLessThanOrEqual(3);
    expect(matches.length).toBeGreaterThan(0);
  });
});

// ── Quality bars ──────────────────────────────────────────────────────────

describe("quality bars", () => {
  it("QB#1: returns NEW object on summarization, never mutates input", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => SMALL_MODEL,
    });
    const original = makePayload(10_000);
    const result = Object.freeze(
      makeResult({ content: original, toolName: "Bash", followUp: "x" }),
    );
    const out = await mw.after!(makeCtx(), result);
    // Frozen input was not mutated (no exception thrown), AND the
    // returned object is a different reference.
    expect(out).not.toBe(result);
    expect(result.content).toBe(original);
    expect(result.followUp).toBe("x");
    // Output carries the new content.
    expect(out.content).not.toBe(original);
  });

  it("QB#1: passthrough returns reference-equal result (no allocation)", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: () => MEDIUM_MODEL,
    });
    const result = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const out = await mw.after!(makeCtx(), result);
    expect(out).toBe(result);
  });

  it("QB#7: per-call state — no cross-call interference", async () => {
    const mw = createToolResultSummarizerMiddleware(undefined, {
      activeModelResolver: (_ctx, r) =>
        // Switch the resolved model based on the tool name to prove
        // there's no per-instance memoization.
        r.toolName === "Bash" ? SMALL_MODEL : MEDIUM_MODEL,
    });
    const big1 = makeResult({ content: makePayload(10_000), toolName: "Bash" });
    const big2 = makeResult({ content: makePayload(10_000), toolName: "Grep" });
    const out1 = await mw.after!(makeCtx(), big1);
    const out2 = await mw.after!(makeCtx(), big2);
    expect(out1.content).toContain("[SUMMARIZED:");
    expect(out2).toBe(big2);
  });

  it("name + order are stable", () => {
    const mw = createToolResultSummarizerMiddleware();
    expect(mw.name).toBe("tool-result-summarizer");
    expect(mw.order).toBe(6.6);
  });
});

// ── buildSummary direct ───────────────────────────────────────────────────

describe("buildSummary direct", () => {
  const config: SummarizerConfig = {
    activeTiers: new Set(["small"]),
    summarizeAbove: 100,
    summaryTarget: 50,
    keepHead: 20,
    keepTail: 20,
    preserveTools: new Set(),
    maxHighlights: 10,
  };

  it("includes head + marker + tail in order", () => {
    const content = "A".repeat(20) + "\nMIDDLE\n" + "B".repeat(20);
    const out = buildSummary(content, "Bash", config);
    const headIdx = out.indexOf("A".repeat(20));
    const markerIdx = out.indexOf("[SUMMARIZED:");
    const tailIdx = out.indexOf("B".repeat(20));
    expect(headIdx).toBe(0);
    expect(markerIdx).toBeGreaterThan(headIdx);
    expect(tailIdx).toBeGreaterThan(markerIdx);
  });

  it("includes 0-line marker when interior is empty", () => {
    // Length exactly keepHead + keepTail → interior empty.
    const content = "A".repeat(20) + "B".repeat(20);
    const out = buildSummary(content, "Bash", config);
    expect(out).toContain("[SUMMARIZED: 0 lines, 0 chars, tool=Bash]");
  });
});
