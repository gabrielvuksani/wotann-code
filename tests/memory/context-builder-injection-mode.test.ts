/**
 * Tests for the Honcho-style USER-message-level injection mode on
 * `buildMemoryContext`. See src/memory/context-builder.ts and the
 * P4 Stage 1 (Hermes Gap 4) note in the call sites.
 *
 * Stage 1 scope: only the fence name flips based on the new
 * `injectionMode` option. Inner block content must stay byte-identical
 * across modes so a future Stage 2 caller can switch surfaces without
 * any semantic change to recall content.
 *
 * Default behavior MUST be the legacy `<memory_context>` fence so all
 * existing callers continue to work without modification.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildMemoryContext, type MemoryHit } from "../../src/memory/context-builder.js";

// Isolate WOTANN_HOME so renderActiveBlocks() reads from an empty dir
// and the only contribution to the rendered block comes from the
// memoryHits we explicitly pass in. This keeps the cross-mode equality
// assertion deterministic.
let originalHome: string | undefined;
let tempHome: string;

beforeEach(() => {
  originalHome = process.env["WOTANN_HOME"];
  tempHome = mkdtempSync(join(tmpdir(), "wotann-cb-injmode-"));
  process.env["WOTANN_HOME"] = tempHome;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env["WOTANN_HOME"];
  else process.env["WOTANN_HOME"] = originalHome;
  rmSync(tempHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const SAMPLE_HITS: ReadonlyArray<MemoryHit> = [
  { id: "h1", key: "user.timezone", value: "America/Toronto", score: 0.91 },
  { id: "h2", key: "project.name", value: "WOTANN", score: 0.74 },
];

describe("buildMemoryContext — injectionMode (Hermes Gap 4 Stage 1)", () => {
  it("defaults to <memory_context> fence when injectionMode is omitted (backwards-compat)", () => {
    const result = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
    });

    expect(result.rendered.startsWith("<memory_context>\n")).toBe(true);
    expect(result.rendered.endsWith("\n</memory_context>")).toBe(true);
    expect(result.rendered.includes("<wotann-user-memory>")).toBe(false);
    expect(result.layers).toContain("hits");
  });

  it('explicit "system" mode produces the <memory_context> fence (matches default)', () => {
    const explicit = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "system",
    });
    const implicit = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
    });

    expect(explicit.rendered).toBe(implicit.rendered);
    expect(explicit.rendered.startsWith("<memory_context>\n")).toBe(true);
    expect(explicit.rendered.endsWith("\n</memory_context>")).toBe(true);
  });

  it('"user-message" mode produces the <wotann-user-memory> fence', () => {
    const result = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "user-message",
    });

    expect(result.rendered.startsWith("<wotann-user-memory>\n")).toBe(true);
    expect(result.rendered.endsWith("\n</wotann-user-memory>")).toBe(true);
    expect(result.rendered.includes("<memory_context>")).toBe(false);
    expect(result.rendered.includes("</memory_context>")).toBe(false);
    expect(result.layers).toContain("hits");
  });

  it("inner content is byte-identical across modes — only the fence name changes", () => {
    const sys = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "system",
    });
    const usr = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "user-message",
    });

    // Strip the outer fence on each side and compare the inner payload.
    const innerOf = (rendered: string, fence: string): string => {
      const open = `<${fence}>\n`;
      const close = `\n</${fence}>`;
      expect(rendered.startsWith(open)).toBe(true);
      expect(rendered.endsWith(close)).toBe(true);
      return rendered.slice(open.length, rendered.length - close.length);
    };

    const sysInner = innerOf(sys.rendered, "memory_context");
    const usrInner = innerOf(usr.rendered, "wotann-user-memory");

    expect(sysInner).toBe(usrInner);
    // Memory-hit payload itself must be present in both.
    expect(sysInner.includes("<recent_memory>")).toBe(true);
    expect(usrInner.includes("<recent_memory>")).toBe(true);
    expect(sysInner.includes("America/Toronto")).toBe(true);
    expect(usrInner.includes("America/Toronto")).toBe(true);

    // Layers and truncation signal stay equivalent — the option is
    // purely cosmetic on the outer fence.
    expect(sys.layers).toEqual(usr.layers);
    expect(sys.truncated).toBe(usr.truncated);
    expect(sys.foldedFiles).toBe(usr.foldedFiles);
    expect(sys.skippedFiles).toBe(usr.skippedFiles);
  });

  it("empty input returns empty rendered string regardless of injectionMode", () => {
    const sys = buildMemoryContext({
      includeBlocks: false,
      injectionMode: "system",
    });
    const usr = buildMemoryContext({
      includeBlocks: false,
      injectionMode: "user-message",
    });

    expect(sys.rendered).toBe("");
    expect(usr.rendered).toBe("");
    expect(sys.layers).toEqual([]);
    expect(usr.layers).toEqual([]);
  });

  it("chars / estimatedTokens differ between modes by exactly the fence-name delta", () => {
    const sys = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "system",
    });
    const usr = buildMemoryContext({
      memoryHits: SAMPLE_HITS,
      includeBlocks: false,
      injectionMode: "user-message",
    });

    // "memory_context" (14) -> "wotann-user-memory" (18) — appears in
    // open and close fences, so user-message mode is 8 chars longer.
    expect(usr.chars - sys.chars).toBe(8);
    expect(usr.rendered.length).toBe(usr.chars);
    expect(sys.rendered.length).toBe(sys.chars);
  });
});
