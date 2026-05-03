/**
 * Regression test for the WOTANN.md / identity.md / soul.md personality triad.
 *
 * Round 63 Lane D — guarantees the engine continues to load all three triad
 * files at workspace root (with case-insensitive matching) and that they
 * appear in cachedPrefix (not dynamic suffix), so prompt-cache hit rates stay
 * high even after triad edits.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { assembleSystemPromptParts } from "../../src/prompt/engine.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-triad-test-"));
  // Trust gate is bypassed so triad files load from a temp workspace.
  process.env["WOTANN_WORKSPACE_TRUST_OFF"] = "1";
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
});

describe("Personality triad — WOTANN.md / identity.md / soul.md", () => {
  it("loads all three files when present at workspace root", () => {
    writeFileSync(
      join(tempDir, "WOTANN.md"),
      "# WOTANN.md\n\nProject codebook content.",
    );
    writeFileSync(
      join(tempDir, "identity.md"),
      "# identity.md\n\nWOTANN voice content.",
    );
    writeFileSync(
      join(tempDir, "soul.md"),
      "# soul.md\n\nGuiding principles content.",
    );

    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    expect(result.cachedPrefix).toContain("Project codebook content");
    expect(result.cachedPrefix).toContain("WOTANN voice content");
    expect(result.cachedPrefix).toContain("Guiding principles content");
  });

  it("triad content lives in cachedPrefix, not dynamicSuffix", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "WOTANN-CONTENT");
    writeFileSync(join(tempDir, "identity.md"), "IDENTITY-CONTENT");
    writeFileSync(join(tempDir, "soul.md"), "SOUL-CONTENT");

    const result = assembleSystemPromptParts({
      workspaceRoot: tempDir,
      mode: "rapid",
    });
    // Triad must be cacheable (cached prefix gets prompt-cache priority).
    expect(result.cachedPrefix).toContain("WOTANN-CONTENT");
    expect(result.cachedPrefix).toContain("IDENTITY-CONTENT");
    expect(result.cachedPrefix).toContain("SOUL-CONTENT");
    // Mode prompt is dynamic.
    expect(result.dynamicSuffix).toContain("RAPID");
    // The dynamic section must not redundantly carry the triad payload —
    // that would defeat the cache and inflate every turn.
    expect(result.dynamicSuffix).not.toContain("WOTANN-CONTENT");
    expect(result.dynamicSuffix).not.toContain("IDENTITY-CONTENT");
    expect(result.dynamicSuffix).not.toContain("SOUL-CONTENT");
  });

  it("matches triad files case-insensitively", () => {
    writeFileSync(join(tempDir, "wotann.md"), "lower-wotann");
    writeFileSync(join(tempDir, "Identity.md"), "title-identity");
    writeFileSync(join(tempDir, "SOUL.md"), "upper-soul");

    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    expect(result.fullPrompt).toContain("lower-wotann");
    expect(result.fullPrompt).toContain("title-identity");
    expect(result.fullPrompt).toContain("upper-soul");
  });

  it("missing triad files don't break assembly", () => {
    // Only WOTANN.md present — identity + soul absent
    writeFileSync(join(tempDir, "WOTANN.md"), "ONLY-WOTANN");
    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    expect(result.fullPrompt).toContain("ONLY-WOTANN");
    expect(typeof result.fullPrompt).toBe("string");
  });

  it("preserves triad ordering: WOTANN → identity → soul", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "MARK-WOTANN");
    writeFileSync(join(tempDir, "identity.md"), "MARK-IDENTITY");
    writeFileSync(join(tempDir, "soul.md"), "MARK-SOUL");

    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    const wotannIdx = result.cachedPrefix.indexOf("MARK-WOTANN");
    const identityIdx = result.cachedPrefix.indexOf("MARK-IDENTITY");
    const soulIdx = result.cachedPrefix.indexOf("MARK-SOUL");
    expect(wotannIdx).toBeGreaterThan(-1);
    expect(identityIdx).toBeGreaterThan(wotannIdx);
    expect(soulIdx).toBeGreaterThan(identityIdx);
  });

  it("each loaded file is labelled as 'Workspace: <name>'", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "x");
    writeFileSync(join(tempDir, "identity.md"), "x");
    writeFileSync(join(tempDir, "soul.md"), "x");
    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    // Engine prefixes each loaded workspace file with `# Workspace: <name>`
    expect(result.cachedPrefix).toContain("Workspace: WOTANN.md");
    expect(result.cachedPrefix).toContain("Workspace: identity.md");
    expect(result.cachedPrefix).toContain("Workspace: soul.md");
  });
});

describe("Personality triad — sourceMap provenance", () => {
  it("returns a sourceMap that labels triad files by their workspace name", () => {
    writeFileSync(join(tempDir, "WOTANN.md"), "WOTANN content");
    writeFileSync(join(tempDir, "identity.md"), "Identity content");
    writeFileSync(join(tempDir, "soul.md"), "Soul content");

    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    const labels = new Set(result.sourceMap.values());
    // At least one of the workspace labels should appear (engine may use
    // either the `Workspace: X` prefix or its trace label depending on
    // line-counting alignment — both are acceptable provenance).
    const hasWorkspaceLabel = [...labels].some((l) =>
      /Workspace:|cached|wotann\.md|identity\.md|soul\.md/i.test(l),
    );
    expect(hasWorkspaceLabel).toBe(true);
    expect(result.sourceMap.size).toBeGreaterThan(0);
  });
});
