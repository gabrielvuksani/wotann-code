import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, rmSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  EvalRunStore,
  defaultEvalRunsPath,
  type EvalRunRecord,
} from "../../src/telemetry/eval-observability.js";

function mkRecord(overrides: Partial<EvalRunRecord> = {}): EvalRunRecord {
  return {
    runId: "run-1",
    timestamp: "2026-05-01T00:00:00Z",
    prompt: "hi",
    provider: "claude-sonnet-4-7",
    score: 0.8,
    costUsd: 0.001,
    latencyMs: 250,
    traceId: null,
    metadata: {},
    ...overrides,
  };
}

describe("EvalRunStore", () => {
  let tmpDir: string;
  let filePath: string;
  let store: EvalRunStore;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "wotann-eval-"));
    filePath = join(tmpDir, "nested", "eval-runs.jsonl");
    store = new EvalRunStore(filePath);
  });

  afterEach(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("creates the parent dir + appends one JSONL line per record", () => {
    store.recordEvalRun(mkRecord());
    store.recordEvalRun(mkRecord({ provider: "gpt-5", score: 0.7 }));
    expect(existsSync(filePath)).toBe(true);
    const lines = readFileSync(filePath, "utf-8").split("\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]!);
    expect(first.provider).toBe("claude-sonnet-4-7");
  });

  it("rejects records with empty runId", () => {
    expect(() => store.recordEvalRun(mkRecord({ runId: "" }))).toThrow(/runId is required/);
  });

  it("getEvalStats returns honest empty stats when nothing was recorded", () => {
    const stats = store.getEvalStats("never-recorded");
    expect(stats.totalRecords).toBe(0);
    expect(stats.meanScore).toBeNull();
    expect(stats.minScore).toBeNull();
    expect(stats.maxScore).toBeNull();
    expect(stats.totalCostUsd).toBeNull();
    expect(stats.meanLatencyMs).toBeNull();
    expect(stats.providers).toEqual([]);
  });

  it("getEvalStats aggregates scores across runs of the same runId", () => {
    store.recordEvalRun(mkRecord({ score: 0.4, costUsd: 0.001, latencyMs: 100 }));
    store.recordEvalRun(mkRecord({ score: 0.8, costUsd: 0.002, latencyMs: 200 }));
    store.recordEvalRun(mkRecord({ score: 0.6, costUsd: 0.003, latencyMs: 300 }));
    const s = store.getEvalStats("run-1");
    expect(s.totalRecords).toBe(3);
    expect(s.meanScore).toBeCloseTo(0.6, 6);
    expect(s.minScore).toBe(0.4);
    expect(s.maxScore).toBe(0.8);
    expect(s.totalCostUsd).toBeCloseTo(0.006, 6);
    expect(s.meanLatencyMs).toBe(200);
  });

  it("getEvalStats only aggregates the requested runId", () => {
    store.recordEvalRun(mkRecord({ runId: "run-A", score: 0.1 }));
    store.recordEvalRun(mkRecord({ runId: "run-B", score: 0.9 }));
    const a = store.getEvalStats("run-A");
    expect(a.totalRecords).toBe(1);
    expect(a.meanScore).toBeCloseTo(0.1, 6);
    const b = store.getEvalStats("run-B");
    expect(b.totalRecords).toBe(1);
    expect(b.meanScore).toBeCloseTo(0.9, 6);
  });

  it("aggregates distinct providers (sorted)", () => {
    store.recordEvalRun(mkRecord({ provider: "gpt-5" }));
    store.recordEvalRun(mkRecord({ provider: "claude" }));
    store.recordEvalRun(mkRecord({ provider: "gpt-5" }));
    const s = store.getEvalStats("run-1");
    expect(s.providers).toEqual(["claude", "gpt-5"]);
  });

  it("score=NaN is dropped from mean computation", () => {
    store.recordEvalRun(mkRecord({ score: NaN }));
    store.recordEvalRun(mkRecord({ score: 0.5 }));
    const s = store.getEvalStats("run-1");
    expect(s.totalRecords).toBe(2);
    expect(s.meanScore).toBeCloseTo(0.5, 6);
  });

  it("totalCostUsd is null when no record reported cost", () => {
    store.recordEvalRun(mkRecord({ costUsd: null }));
    store.recordEvalRun(mkRecord({ costUsd: null }));
    const s = store.getEvalStats("run-1");
    expect(s.totalCostUsd).toBeNull();
  });

  it("malformed lines are silently skipped", () => {
    store.recordEvalRun(mkRecord({ score: 0.5 }));
    // Append a corrupt line directly
    const fs = require("node:fs") as typeof import("node:fs");
    fs.appendFileSync(filePath, "this is not valid json\n", "utf-8");
    store.recordEvalRun(mkRecord({ score: 0.7 }));
    const s = store.getEvalStats("run-1");
    expect(s.totalRecords).toBe(2); // 2 valid + 1 corrupt skipped
    expect(s.meanScore).toBeCloseTo(0.6, 6);
  });

  it("defaultEvalRunsPath produces an absolute path under ~/.wotann", () => {
    const p = defaultEvalRunsPath();
    expect(p.endsWith("eval-runs.jsonl")).toBe(true);
    expect(p).toContain(".wotann");
  });
});
