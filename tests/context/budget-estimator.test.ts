/**
 * Tests for src/context/budget-estimator.ts — pre-assembly token cost
 * estimator for the prompt-engine's static workspace files.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  estimateContextBudget,
  formatBudgetEstimateLine,
} from "../../src/context/budget-estimator.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-budget-"));
  // Bypass workspace trust so we can test the file-walking logic directly.
  process.env["WOTANN_WORKSPACE_TRUST_OFF"] = "1";
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
});

describe("estimateContextBudget — empty workspace", () => {
  it("reports 0 tokens for an empty dir (trust bypassed)", () => {
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.totalBytes).toBe(0);
    expect(e.estimatedTokens).toBe(0);
    expect(e.files).toEqual([]);
    expect(e.contextFraction).toBe(0);
  });

  it("returns 0-cost untrusted estimate when trust gate active", () => {
    delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.trusted).toBe(false);
    expect(e.totalBytes).toBe(0);
    expect(e.hint).toContain("not trusted");
  });

  it("ignoreTrustGate forces a real estimate even when untrusted", () => {
    delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
    writeFileSync(join(tempDir, "WOTANN.md"), "x".repeat(400));
    const e = estimateContextBudget({
      workspaceRoot: tempDir,
      ignoreTrustGate: true,
    });
    expect(e.trusted).toBe(false); // gate said no
    expect(e.totalBytes).toBeGreaterThan(0); // but ignoreTrustGate ran the walk
    expect(e.files.some((f) => f.label === "WOTANN.md")).toBe(true);
  });
});

describe("estimateContextBudget — root files", () => {
  it("counts WOTANN.md / identity.md / soul.md", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(800));
    writeFileSync(join(tempDir, "identity.md"), "i".repeat(400));
    writeFileSync(join(tempDir, "soul.md"), "s".repeat(200));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.totalBytes).toBe(1400);
    expect(e.estimatedTokens).toBe(Math.ceil(1400 / 4));
    expect(e.files.map((f) => f.label).sort()).toEqual(
      ["WOTANN.md", "identity.md", "soul.md"].sort(),
    );
  });

  it("matches root files case-insensitively", () => {
    writeFileSync(join(tempDir, "agents.md"), "a".repeat(300));
    writeFileSync(join(tempDir, "Claude.md"), "c".repeat(200));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    const labels = e.files.map((f) => f.label);
    expect(labels.some((l) => l.toLowerCase() === "agents.md")).toBe(true);
    expect(labels.some((l) => l.toLowerCase() === "claude.md")).toBe(true);
  });

  it("counts .cursorrules (exact match)", () => {
    writeFileSync(join(tempDir, ".cursorrules"), "r".repeat(100));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.files.some((f) => f.label === ".cursorrules")).toBe(true);
  });

  it("sorts files by bytes (largest first)", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(100));
    writeFileSync(join(tempDir, "identity.md"), "i".repeat(800));
    writeFileSync(join(tempDir, "soul.md"), "s".repeat(400));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.files[0]?.label).toBe("identity.md");
    expect(e.files[1]?.label).toBe("soul.md");
    expect(e.files[2]?.label).toBe("WOTANN.md");
  });
});

describe("estimateContextBudget — .wotann/ bootstrap", () => {
  it("counts .wotann/{AGENTS,SOUL,...}.md", () => {
    const dir = join(tempDir, ".wotann");
    mkdirSync(dir);
    writeFileSync(join(dir, "AGENTS.md"), "a".repeat(500));
    writeFileSync(join(dir, "SOUL.md"), "s".repeat(300));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.wotannEntries.length).toBe(2);
    expect(e.totalBytes).toBe(800);
  });

  it("counts .wotann/rules/*.md as wotannEntries", () => {
    const rulesDir = join(tempDir, ".wotann", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "ts.md"), "t".repeat(200));
    writeFileSync(join(rulesDir, "tdd.md"), "d".repeat(100));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.wotannEntries.some((w) => w.label.endsWith("ts.md"))).toBe(true);
    expect(e.wotannEntries.some((w) => w.label.endsWith("tdd.md"))).toBe(true);
  });

  it("ignores non-md files in rules dir", () => {
    const rulesDir = join(tempDir, ".wotann", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "notes.txt"), "x".repeat(1000));
    writeFileSync(join(rulesDir, "real.md"), "y".repeat(100));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.wotannEntries.length).toBe(1);
    expect(e.wotannEntries[0]?.label).toContain("real.md");
  });
});

describe("estimateContextBudget — per-subdir AGENTS.md", () => {
  it("walks immediate-child AGENTS.md files", () => {
    mkdirSync(join(tempDir, "frontend"));
    mkdirSync(join(tempDir, "backend"));
    writeFileSync(join(tempDir, "frontend", "AGENTS.md"), "f".repeat(50));
    writeFileSync(join(tempDir, "backend", "agents.md"), "b".repeat(80));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.files.some((f) => f.label.startsWith("frontend/"))).toBe(true);
    expect(e.files.some((f) => f.label.startsWith("backend/"))).toBe(true);
  });

  it("skips denylisted dirs", () => {
    mkdirSync(join(tempDir, "node_modules"));
    writeFileSync(join(tempDir, "node_modules", "AGENTS.md"), "x".repeat(99999));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.files.length).toBe(0);
    expect(e.totalBytes).toBe(0);
  });

  it("skips hidden dirs at root scan", () => {
    mkdirSync(join(tempDir, ".secret"));
    writeFileSync(join(tempDir, ".secret", "AGENTS.md"), "x".repeat(500));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    expect(e.files.length).toBe(0);
  });
});

describe("estimateContextBudget — fraction + hints", () => {
  it("computes contextFraction against maxContextTokens", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(4000));
    const e = estimateContextBudget({
      workspaceRoot: tempDir,
      maxContextTokens: 10_000,
    });
    expect(e.estimatedTokens).toBe(1000);
    expect(e.contextFraction).toBeCloseTo(0.1, 1);
    expect(e.hint).toBeUndefined();
  });

  it("emits a hint when contextFraction > 20%", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(2400));
    const e = estimateContextBudget({
      workspaceRoot: tempDir,
      maxContextTokens: 1000,
    });
    // 2400 bytes / 4 = 600 tokens; 600/1000 = 60% → over both 20% and 40% thresholds
    expect(e.hint).toBeDefined();
    expect(e.hint).toContain("60.0%");
    expect(e.hint!).toContain("trimming");
  });

  it("emits a milder hint between 20% and 40%", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(1200));
    const e = estimateContextBudget({
      workspaceRoot: tempDir,
      maxContextTokens: 1000,
    });
    // 1200/4 = 300 tokens; 30% → 20%-40% band
    expect(e.hint).toBeDefined();
    expect(e.hint).toContain("30.0%");
    expect(e.hint).not.toContain("trimming");
  });
});

describe("formatBudgetEstimateLine", () => {
  it("formats with K-suffix when tokens >= 1000", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(8000));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    const line = formatBudgetEstimateLine(e, 100_000);
    expect(line).toContain("2.0K tokens");
    expect(line).toContain("100K");
  });

  it("formats with raw count when tokens < 1000", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "w".repeat(400));
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    const line = formatBudgetEstimateLine(e, 200_000);
    expect(line).toContain("100 tokens");
  });

  it("annotates untrusted workspaces", () => {
    delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
    const e = estimateContextBudget({ workspaceRoot: tempDir });
    const line = formatBudgetEstimateLine(e, 100_000);
    expect(line).toContain("untrusted");
  });
});
