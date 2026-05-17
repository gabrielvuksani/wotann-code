import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAgentTool } from "../../src/tools/agent-tools.js";

describe("TUI agent tools", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wotann-agent-tools-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "app.ts"), "const needle = true;\n");
    writeFileSync(join(root, "README.md"), "needle in docs\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("Grep falls back to the Node walker when ripgrep is unavailable", async () => {
    vi.stubEnv("PATH", "");

    const result = await executeAgentTool(
      "Grep",
      { pattern: "needle", path: root, glob: "*.ts" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).toContain("src/app.ts:1:const needle = true;");
    expect(result).toContain("node-fallback");
    expect(result).not.toContain("README.md");
  });

  it("Glob falls back to the Node walker when ripgrep is unavailable", async () => {
    vi.stubEnv("PATH", "");

    const result = await executeAgentTool(
      "Glob",
      { pattern: "src/**/*.ts", path: root },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).toContain("src/app.ts");
    expect(result).toContain("node-fallback");
    expect(result).not.toContain("README.md");
  });

  it("ExitPlanMode acknowledges the plan (control tool, never [Error])", async () => {
    const result = await executeAgentTool(
      "ExitPlanMode",
      { plan: "1. read the file\n2. edit it" },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("read the file");
  });

  it("NotebookRead extracts cell sources from a .ipynb", async () => {
    const nb = {
      cells: [
        { cell_type: "markdown", source: ["# Title\n"] },
        { cell_type: "code", source: ["print('hi')\n", "x = 1"] },
      ],
    };
    writeFileSync(join(root, "n.ipynb"), JSON.stringify(nb));

    const result = await executeAgentTool(
      "NotebookRead",
      { file_path: join(root, "n.ipynb") },
      { workingDir: root, permissionMode: "auto-approve" },
    );

    expect(result).not.toMatch(/^\[Error\]/);
    expect(result).toContain("# Title");
    expect(result).toContain("print('hi')");
    expect(result).toContain("x = 1");
  });

  it("NotebookRead fails closed (string, not throw) on a non-notebook file", async () => {
    writeFileSync(join(root, "bad.ipynb"), "not json at all");
    const result = await executeAgentTool(
      "NotebookRead",
      { file_path: join(root, "bad.ipynb") },
      { workingDir: root, permissionMode: "auto-approve" },
    );
    expect(result).toMatch(/^\[Error\] NotebookRead/);
  });
});
