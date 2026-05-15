/**
 * Tests for the SessionArtifacts wire into OutputTruncationMiddleware
 * (V9 ZW-4). The wire spills oversize tool outputs (≥200KB) to
 * ~/.wotann/artifacts/{sessionId}/ via SessionArtifacts.spill() and
 * replaces the inline content with a small reference.
 *
 * Backward compat invariants:
 *   - Outputs below the artifact-spill threshold flow through the
 *     existing isolation/truncate path.
 *   - When sessionId is invalid or missing, no spill happens.
 *   - When spill throws (best-effort) the middleware falls back to
 *     standard truncation rather than failing the tool call.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  OutputTruncationMiddleware,
  createOutputTruncationMiddleware,
} from "../../src/middleware/output-truncation.js";
import { SessionArtifacts } from "../../src/storage/session-artifacts.js";
import type { MiddlewareContext, AgentResult } from "../../src/middleware/types.js";

function makeCtx(sessionId: string): MiddlewareContext {
  return {
    sessionId,
    userMessage: "test",
    recentHistory: [],
    workingDir: process.cwd(),
  };
}

describe("OutputTruncation × SessionArtifacts — V9 ZW-4 wire", () => {
  let artifactsRoot: string;

  beforeEach(() => {
    artifactsRoot = mkdtempSync(join(tmpdir(), "wotann-artifacts-"));
  });

  afterEach(() => {
    rmSync(artifactsRoot, { recursive: true, force: true });
  });

  it("spillToolOutput writes to artifact store and returns a reference", () => {
    const mw = new OutputTruncationMiddleware();
    // Override the artifact store path so we don't touch ~/.wotann.
    // SessionArtifacts is constructed with default root inside the
    // middleware; we instead test the public method directly with the
    // store the middleware exposes (sanity-check the bridge).
    const content = "x".repeat(250_000);
    const result = mw.spillToolOutput("test-session", "Read", content);
    expect(result).not.toBeNull();
    expect(result?.truncated).toBe(true);
    expect(result?.content).toContain("[Tool output spilled to artifact:");
    expect(mw.getArtifactSpillCount()).toBe(1);
  });

  it("getArtifactStore exposes a SessionArtifacts instance", () => {
    const mw = new OutputTruncationMiddleware();
    const store = mw.getArtifactStore();
    expect(store).toBeInstanceOf(SessionArtifacts);
  });

  it("middleware adapter spills large outputs when sessionId is valid", () => {
    const mw = new OutputTruncationMiddleware();
    const adapter = createOutputTruncationMiddleware(mw);
    const ctx = makeCtx("session-abc");

    const big = "y".repeat(250_000);
    const result: AgentResult = { content: big, toolName: "Read" };
    const out = adapter.after?.(ctx, result);
    expect(out).toBeDefined();
    expect(out?.content).toContain("Tool output spilled to artifact:");
    expect(mw.getArtifactSpillCount()).toBe(1);
  });

  it("middleware adapter does NOT spill when content is under threshold", () => {
    const mw = new OutputTruncationMiddleware();
    const adapter = createOutputTruncationMiddleware(mw);
    const ctx = makeCtx("session-abc");

    const small = "z".repeat(1_000);
    const result: AgentResult = { content: small, toolName: "Read" };
    const out = adapter.after?.(ctx, result);
    // Small content passes through unchanged.
    expect(out).toBe(result);
    expect(mw.getArtifactSpillCount()).toBe(0);
  });

  it("middleware adapter skips spill when sessionId has invalid characters", () => {
    const mw = new OutputTruncationMiddleware();
    const adapter = createOutputTruncationMiddleware(mw);
    const ctx = makeCtx("session/with/slashes");

    const big = "w".repeat(250_000);
    const result: AgentResult = { content: big, toolName: "Read" };
    const out = adapter.after?.(ctx, result);
    // Should fall through to isolation/truncation path — no spill.
    expect(mw.getArtifactSpillCount()).toBe(0);
    expect(out).toBeDefined();
  });
});

describe("SessionArtifacts standalone — verifies the underlying primitive", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wotann-sa-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("spill → read round-trip", () => {
    const sa = new SessionArtifacts({ root });
    const content = "hello\nworld\n";
    const record = sa.spill("session-xyz", "Bash", content);
    expect(existsSync(record.path)).toBe(true);
    expect(readFileSync(record.path, "utf8")).toBe(content);
    expect(sa.read("session-xyz", "Bash")).toBe(content);
  });

  it("list returns all artifacts sorted by name", () => {
    const sa = new SessionArtifacts({ root });
    sa.spill("s1", "Read", "a");
    sa.spill("s1", "Bash", "b");
    sa.spill("s1", "Edit", "c");
    const list = sa.list("s1");
    expect(list.length).toBe(3);
    const names = list.map((r) => r.name);
    expect(names).toEqual([...names].sort());
  });
});
