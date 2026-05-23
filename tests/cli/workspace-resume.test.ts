import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readWorkspaceResumeIndex,
  resolveWorkspaceResume,
  validateWorkspaceName,
  writeWorkspaceResumeRecord,
} from "../../src/cli/workspace-resume.js";

let tempDir = "";

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = "";
});

function store(): string {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-workspace-resume-"));
  return join(tempDir, "workspaces.json");
}

describe("workspace-resume", () => {
  it("binds a new workspace name to the current directory", () => {
    const storePath = store();
    const result = resolveWorkspaceResume({
      name: "client-a",
      cwd: tempDir,
      storePath,
    });

    expect(result.created).toBe(true);
    expect(result.workspaceDir).toBe(tempDir);
    expect(readWorkspaceResumeIndex(storePath).workspaces["client-a"]?.workspaceDir).toBe(tempDir);
  });

  it.skipIf(process.platform === "win32")("resumes an existing workspace name instead of the current cwd", () => {
    const storePath = store();
    writeWorkspaceResumeRecord({
      name: "client-a",
      workspaceDir: "/tmp/original",
      storePath,
      updatedAt: "2026-05-20T00:00:00.000Z",
    });

    const result = resolveWorkspaceResume({
      name: "client-a",
      cwd: "/tmp/elsewhere",
      storePath,
    });

    expect(result.created).toBe(false);
    expect(result.workspaceDir).toBe("/tmp/original");
  });

  it("rejects unsafe workspace names", () => {
    expect(() => validateWorkspaceName("../escape")).toThrow(/invalid workspace name/);
    expect(() => validateWorkspaceName("ok.name-1")).not.toThrow();
  });
});
