import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createWorkspace,
  ensureWorkspaceBootstrapFiles,
  workspaceExists,
} from "../../src/core/workspace.js";

describe("Workspace", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("createWorkspace", () => {
    it("creates .wotann/ directory with all 8 bootstrap files", () => {
      const result = createWorkspace({ targetDir: tempDir });

      expect(result.created).toBe(true);
      expect(result.alreadyExists).toBe(false);
      expect(existsSync(join(tempDir, ".wotann"))).toBe(true);

      // All 8 bootstrap files + root personality triad + config.yaml
      expect(result.filesCreated).toContain("SOUL.md");
      expect(result.filesCreated).toContain("IDENTITY.md");
      expect(result.filesCreated).toContain("USER.md");
      expect(result.filesCreated).toContain("AGENTS.md");
      expect(result.filesCreated).toContain("TOOLS.md");
      expect(result.filesCreated).toContain("HEARTBEAT.md");
      expect(result.filesCreated).toContain("BOOTSTRAP.md");
      expect(result.filesCreated).toContain("MEMORY.md");
      expect(result.filesCreated).toContain("WOTANN.md");
      expect(result.filesCreated).toContain("identity.md");
      expect(result.filesCreated).toContain("soul.md");
      expect(result.filesCreated).toContain("config.yaml");
      expect(existsSync(join(tempDir, "WOTANN.md"))).toBe(true);
      expect(existsSync(join(tempDir, "identity.md"))).toBe(true);
      expect(existsSync(join(tempDir, "soul.md"))).toBe(true);
    });

    it("creates subdirectories", () => {
      createWorkspace({ targetDir: tempDir });

      expect(existsSync(join(tempDir, ".wotann", "rules"))).toBe(true);
      expect(existsSync(join(tempDir, ".wotann", "skills"))).toBe(true);
      expect(existsSync(join(tempDir, ".wotann", "hooks"))).toBe(true);
      expect(existsSync(join(tempDir, ".wotann", "agents"))).toBe(true);
      expect(existsSync(join(tempDir, ".wotann", "personas"))).toBe(true);
      expect(existsSync(join(tempDir, ".wotann", "memory"))).toBe(true);
    });

    it("returns alreadyExists when .wotann/ exists", () => {
      createWorkspace({ targetDir: tempDir });
      const second = createWorkspace({ targetDir: tempDir });

      expect(second.created).toBe(false);
      expect(second.alreadyExists).toBe(true);
    });

    it("creates minimal workspace with --minimal", () => {
      const result = createWorkspace({ targetDir: tempDir, minimal: true });

      expect(result.filesCreated).toContain("AGENTS.md");
      expect(result.filesCreated).toContain("TOOLS.md");
      expect(result.filesCreated).toContain("MEMORY.md");
      expect(result.filesCreated).toContain("WOTANN.md");
      expect(result.filesCreated).toContain("identity.md");
      expect(result.filesCreated).toContain("soul.md");
      expect(result.filesCreated).not.toContain("SOUL.md");
      expect(result.filesCreated).not.toContain("HEARTBEAT.md");
    });

    it("does not configure a local model with legacy --free mode", () => {
      createWorkspace({ targetDir: tempDir, freeMode: true });

      const configContent = readFileSync(
        join(tempDir, ".wotann", "config.yaml"),
        "utf-8",
      );
      expect(configContent).not.toContain("ollama");
      expect(configContent).not.toContain("q8_0");
    });

    it("writes valid SOUL.md content", () => {
      createWorkspace({ targetDir: tempDir });

      const soul = readFileSync(join(tempDir, ".wotann", "SOUL.md"), "utf-8");
      expect(soul).toContain("Personality");
      expect(soul).toContain("Communication");
      expect(soul).toContain("Boundaries");
    });

    it("writes BOOTSTRAP.md with first-run instructions", () => {
      createWorkspace({ targetDir: tempDir });

      const bootstrap = readFileSync(join(tempDir, ".wotann", "BOOTSTRAP.md"), "utf-8");
      expect(bootstrap).toContain("Initialization Sequence");
      expect(bootstrap).toContain("Mode Awareness");
      expect(bootstrap).toContain("First Action");
    });

    it("writes root WOTANN.md / identity.md / soul.md for prompt-triad loading", () => {
      createWorkspace({ targetDir: tempDir });

      const wotann = readFileSync(join(tempDir, "WOTANN.md"), "utf-8");
      const identity = readFileSync(join(tempDir, "identity.md"), "utf-8");
      const soul = readFileSync(join(tempDir, "soul.md"), "utf-8");
      expect(wotann).toContain("Canonical system-prompt file");
      expect(identity).toContain("You Are WOTANN");
      expect(soul).toContain("Evidence Over Memory");
    });
  });

  describe("workspaceExists", () => {
    it("returns false when no .wotann/ directory", () => {
      expect(workspaceExists(tempDir)).toBe(false);
    });

    it("returns true after workspace creation", () => {
      createWorkspace({ targetDir: tempDir });
      expect(workspaceExists(tempDir)).toBe(true);
    });

    describe("ensureWorkspaceBootstrapFiles", () => {
      it("repairs missing bootstrap files without overwriting existing files", () => {
        createWorkspace({ targetDir: tempDir });
        rmSync(join(tempDir, ".wotann", "AGENTS.md"), { force: true });
        writeFileSync(join(tempDir, ".wotann", "USER.md"), "custom\n", "utf-8");

        const result = ensureWorkspaceBootstrapFiles({ targetDir: tempDir });

        expect(result.filesCreated).toContain("AGENTS.md");
        expect(existsSync(join(tempDir, ".wotann", "AGENTS.md"))).toBe(true);
        expect(readFileSync(join(tempDir, ".wotann", "USER.md"), "utf-8")).toBe("custom\n");
      });
    });
  });
});
