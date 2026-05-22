import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createShadowCheckpoint,
  listShadowCheckpoints,
  rollbackShadowCheckpoint,
} from "../../src/session/shadow-checkpoints.js";

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const suite = hasGit ? describe : describe.skip;

suite("shadow checkpoints", () => {
  let workspace: string;
  let home: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "wotann-shadow-workspace-"));
    home = mkdtempSync(join(tmpdir(), "wotann-shadow-home-"));
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("creates real shadow-git commits and rolls files back safely", async () => {
    writeFileSync(join(workspace, "note.txt"), "v1\n", "utf-8");
    const first = await createShadowCheckpoint({
      workspaceRoot: workspace,
      wotannHome: home,
      label: "first",
    });
    writeFileSync(join(workspace, "note.txt"), "v2\n", "utf-8");
    writeFileSync(join(workspace, "extra.txt"), "later\n", "utf-8");
    await createShadowCheckpoint({ workspaceRoot: workspace, wotannHome: home, label: "second" });

    const dryRun = await rollbackShadowCheckpoint({
      workspaceRoot: workspace,
      wotannHome: home,
      checkpoint: first.commit,
      confirmed: true,
      dryRun: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.safetyCheckpoint.id).toBeTruthy();
    expect(dryRun.changed.some((change) => change.path === "note.txt")).toBe(true);
    expect(readFileSync(join(workspace, "note.txt"), "utf-8")).toBe("v2\n");

    await rollbackShadowCheckpoint({
      workspaceRoot: workspace,
      wotannHome: home,
      checkpoint: first.commit,
      confirmed: true,
    });
    expect(readFileSync(join(workspace, "note.txt"), "utf-8")).toBe("v1\n");
    expect(existsSync(join(workspace, "extra.txt"))).toBe(true);
  });

  it("deletes extra managed files only when explicitly requested and forced", async () => {
    writeFileSync(join(workspace, "a.txt"), "a\n", "utf-8");
    const first = await createShadowCheckpoint({ workspaceRoot: workspace, wotannHome: home });
    writeFileSync(join(workspace, "b.txt"), "b\n", "utf-8");
    await createShadowCheckpoint({ workspaceRoot: workspace, wotannHome: home });

    await rollbackShadowCheckpoint({
      workspaceRoot: workspace,
      wotannHome: home,
      checkpoint: first.commit,
      confirmed: true,
      deleteExtra: true,
      force: true,
    });

    expect(existsSync(join(workspace, "a.txt"))).toBe(true);
    expect(existsSync(join(workspace, "b.txt"))).toBe(false);
  });

  it("lists recorded checkpoints with labels", async () => {
    writeFileSync(join(workspace, "a.txt"), "a\n", "utf-8");
    await createShadowCheckpoint({ workspaceRoot: workspace, wotannHome: home, label: "receipt" });

    const records = await listShadowCheckpoints({ workspaceRoot: workspace, wotannHome: home });
    expect(records[0]?.label).toBe("receipt");
    expect(records[0]?.fileCount).toBeGreaterThan(0);
  });
});
