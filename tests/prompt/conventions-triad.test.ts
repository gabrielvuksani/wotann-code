import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { conventionsModule } from "../../src/prompt/modules/conventions.js";
import type { PromptContext } from "../../src/prompt/engine.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-conventions-triad-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function promptCtx(overrides: Partial<PromptContext> = {}): PromptContext {
  return {
    provider: "anthropic",
    model: "claude-sonnet-4-7",
    contextWindow: 200_000,
    workingDir: tempDir,
    sessionId: "test-session",
    mode: "build",
    sessionCost: 0,
    budgetRemaining: 100,
    connectedSurfaces: ["CLI"],
    phoneConnected: false,
    activeChannels: ["main"],
    ...overrides,
  };
}

function triadFile(name: string, rule: string): void {
  writeFileSync(join(tempDir, name), `# ${name}\n\n## Architecture Rules\n- ${rule}\n`);
}

describe("conventionsModule triad loading", () => {
  it("loads architecture rules from WOTANN.md, identity.md, and soul.md", () => {
    triadFile("WOTANN.md", "Root codebook rule");
    triadFile("identity.md", "Identity rule");
    triadFile("soul.md", "Soul rule");

    const lines = conventionsModule.build(promptCtx()).join("\n");

    expect(lines).toContain("Root codebook rule");
    expect(lines).toContain("Identity rule");
    expect(lines).toContain("Soul rule");
  });

  it("deduplicates repeated triad and fallback rules", () => {
    triadFile("WOTANN.md", "No duplicated prompt rules");
    triadFile("identity.md", "No duplicated prompt rules");
    triadFile("CLAUDE.md", "No duplicated prompt rules");

    const lines = conventionsModule.build(promptCtx());

    expect(lines.filter((line) => line.includes("No duplicated prompt rules"))).toHaveLength(1);
  });
});
