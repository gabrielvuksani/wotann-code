/**
 * Tests for src/learning/insights.ts — the deterministic session-
 * metrics aggregator. We write synthetic session JSON files into a
 * per-test tmpdir so the real ~/.wotann/sessions is never touched.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  extractPrefix,
  generateInsights,
  normalizeErrorMessage,
} from "../../src/learning/insights.js";
import type { AgentMessage, SessionState } from "../../src/core/types.js";

let workingDir: string;
let sessionsDir: string;
let sessionCounter = 0;

interface FakeSessionInput {
  readonly startedAt: string;
  readonly provider?: string;
  readonly model?: string;
  readonly totalTokens?: number;
  readonly totalCost?: number;
  readonly toolCalls?: number;
  readonly incognito?: boolean;
  readonly messages: readonly AgentMessage[];
}

function writeFakeSession(input: FakeSessionInput): string {
  sessionCounter++;
  const id = `session-${sessionCounter}`;
  const session: SessionState = {
    id,
    // restoreSession parses startedAt back via new Date(...); we
    // serialise as ISO so the round-trip is faithful.
    startedAt: new Date(input.startedAt),
    provider: (input.provider ?? "anthropic") as never,
    model: input.model ?? "claude-haiku-4-5-20251001",
    totalTokens: input.totalTokens ?? 0,
    totalCost: input.totalCost ?? 0,
    toolCalls: input.toolCalls ?? 0,
    messages: input.messages,
    incognito: input.incognito === true,
  };
  const filePath = join(sessionsDir, `${id}.json`);
  writeFileSync(filePath, JSON.stringify(session), "utf-8");
  return filePath;
}

beforeEach(() => {
  workingDir = mkdtempSync(join(tmpdir(), "wotann-insights-test-"));
  sessionsDir = join(workingDir, ".wotann", "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  sessionCounter = 0;
});

afterEach(() => {
  rmSync(workingDir, { recursive: true, force: true });
});

// ── Pure helpers ──────────────────────────────────────────────────

describe("extractPrefix", () => {
  it("returns the first 5 words, lowercased", () => {
    expect(extractPrefix("Hello World My Name Is Alice")).toBe("hello world my name is");
  });

  it("returns null for empty / whitespace content", () => {
    expect(extractPrefix("")).toBeNull();
    expect(extractPrefix("   ")).toBeNull();
  });

  it("collapses repeated whitespace into single delimiters", () => {
    expect(extractPrefix("hello    world")).toBe("hello world");
  });
});

describe("normalizeErrorMessage", () => {
  it("recognizes Runtime error: prefix", () => {
    expect(normalizeErrorMessage("Runtime error: stack overflow")).toBe(
      "Runtime error: stack overflow",
    );
  });

  it("recognizes [Guardrail] prefix", () => {
    expect(normalizeErrorMessage("[Guardrail] force push blocked")).toBe(
      "[Guardrail] force push blocked",
    );
  });

  it("truncates to 80 chars to bound cardinality", () => {
    const long = `Runtime error: ${"x".repeat(200)}`;
    const normalized = normalizeErrorMessage(long);
    expect(normalized?.length).toBe(80);
  });

  it("returns null for non-error content", () => {
    expect(normalizeErrorMessage("Hello there")).toBeNull();
    expect(normalizeErrorMessage("Statusline config warning: …")).toBeNull();
  });
});

// ── Report shape ──────────────────────────────────────────────────

describe("generateInsights", () => {
  it("returns an empty report when the sessions dir doesn't exist", () => {
    const empty = mkdtempSync(join(tmpdir(), "wotann-empty-"));
    try {
      const report = generateInsights({ workingDir: empty });
      expect(report.sessionsTotal).toBe(0);
      expect(report.messagesTotal).toBe(0);
      expect(report.topTools).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("aggregates totals across multiple sessions", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      totalTokens: 100,
      totalCost: 0.05,
      toolCalls: 3,
      messages: [
        { role: "user", content: "fix the bug" },
        { role: "assistant", content: "ok" },
      ],
    });
    writeFakeSession({
      startedAt: new Date().toISOString(),
      totalTokens: 200,
      totalCost: 0.10,
      toolCalls: 2,
      messages: [{ role: "user", content: "ship the feature" }],
    });

    const report = generateInsights({ workingDir });
    expect(report.sessionsTotal).toBe(2);
    expect(report.sessionsInWindow).toBe(2);
    expect(report.tokensTotal).toBe(300);
    expect(report.costTotal).toBeCloseTo(0.15);
    expect(report.toolCallsTotal).toBe(5);
    expect(report.messagesTotal).toBe(3);
    expect(report.avgMessagesPerSession).toBe(1.5);
  });

  it("filters by days window — sessions outside are excluded", () => {
    const now = new Date();
    const old = new Date(now.getTime() - 60 * 86_400_000); // 60d ago
    writeFakeSession({
      startedAt: old.toISOString(),
      totalTokens: 999,
      messages: [{ role: "user", content: "old query" }],
    });
    writeFakeSession({
      startedAt: now.toISOString(),
      totalTokens: 50,
      messages: [{ role: "user", content: "new query" }],
    });

    const report = generateInsights({ workingDir, days: 30 });
    expect(report.sessionsTotal).toBe(2);
    expect(report.sessionsInWindow).toBe(1);
    expect(report.tokensTotal).toBe(50); // only the in-window session counted
  });

  it("counts tool calls from tool messages, sorted descending", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      messages: [
        { role: "user", content: "do stuff" },
        { role: "tool", toolName: "Bash", content: "ls" },
        { role: "tool", toolName: "Bash", content: "cat" },
        { role: "tool", toolName: "Read", content: "file" },
      ],
    });

    const report = generateInsights({ workingDir });
    expect(report.topTools[0]).toEqual({ key: "Bash", count: 2 });
    expect(report.topTools[1]).toEqual({ key: "Read", count: 1 });
  });

  it("aggregates user-query prefixes (first 5 words, lowercased)", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      messages: [
        { role: "user", content: "fix the bug in handler" },
        { role: "user", content: "Fix The Bug in handler" }, // same prefix lowercased
        { role: "user", content: "ship the feature" },
      ],
    });

    const report = generateInsights({ workingDir });
    expect(report.topUserPrefixes[0]).toEqual({ key: "fix the bug in handler", count: 2 });
    expect(report.topUserPrefixes[1]).toEqual({ key: "ship the feature", count: 1 });
  });

  it("captures runtime error patterns from system messages", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      messages: [
        { role: "system", content: "Runtime error: query failed" },
        { role: "system", content: "Runtime error: query failed" },
        { role: "system", content: "[Guardrail] force push blocked" },
        { role: "system", content: "Statusline config warning: not an error" },
      ],
    });

    const report = generateInsights({ workingDir });
    expect(report.errors[0]).toEqual({ key: "Runtime error: query failed", count: 2 });
    expect(report.errors[1]).toEqual({
      key: "[Guardrail] force push blocked",
      count: 1,
    });
    expect(report.errors).toHaveLength(2); // Statusline warning excluded
  });

  // NOTE: incognito sessions are off-the-record by design — src/core/session.ts
  // (saveSession + restoreSession) never persists the incognito flag, so
  // the only sessions that can EVER reach this aggregator are non-incognito.
  // The aggregator's incognito skip remains as defense-in-depth for synthetic
  // callers (and so the upstream behavior can change without surprising us
  // here), but there's nothing to test through the JSON round-trip.
  it("returns 0 incognito sessions because restoreSession strips the flag", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      incognito: true,
      totalTokens: 10,
      messages: [{ role: "user", content: "any query" }],
    });
    const report = generateInsights({ workingDir });
    expect(report.sessionsIncognito).toBe(0);
  });

  it("collects distinct models + providers, sorted alphabetically", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      provider: "openai",
      model: "gpt-4o",
      messages: [],
    });
    writeFakeSession({
      startedAt: new Date().toISOString(),
      provider: "anthropic",
      model: "claude-haiku-4-5-20251001",
      messages: [],
    });
    writeFakeSession({
      startedAt: new Date().toISOString(),
      provider: "anthropic",
      model: "claude-haiku-4-5-20251001",
      messages: [],
    });

    const report = generateInsights({ workingDir });
    expect(report.providersUsed).toEqual(["anthropic", "openai"]);
    expect(report.modelsUsed).toEqual(["claude-haiku-4-5-20251001", "gpt-4o"]);
  });

  it("counts corrupt sessions without crashing the whole run", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      messages: [{ role: "user", content: "valid" }],
    });
    // Drop a malformed JSON file alongside it.
    writeFileSync(join(sessionsDir, "session-broken.json"), "{not-json", "utf-8");

    const report = generateInsights({ workingDir });
    expect(report.sessionsTotal).toBe(1); // only the valid one parsed
    expect(report.sessionsCorrupt).toBe(1); // corrupt one counted
  });

  it("top-N ties resolve by lexicographic key order (deterministic)", () => {
    writeFakeSession({
      startedAt: new Date().toISOString(),
      messages: [
        { role: "tool", toolName: "Zebra", content: "" },
        { role: "tool", toolName: "Apple", content: "" },
        { role: "tool", toolName: "Mango", content: "" },
      ],
    });

    const report = generateInsights({ workingDir });
    // All count=1 → alphabetical: Apple, Mango, Zebra
    expect(report.topTools.map((t) => t.key)).toEqual(["Apple", "Mango", "Zebra"]);
  });
});
