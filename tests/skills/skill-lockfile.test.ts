import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSkillLockEntry,
  hashBundleFiles,
  lockfilePathForSkillsDir,
  readSkillLockfile,
  upsertSkillLockEntry,
} from "../../src/skills/skill-lockfile.js";

let tempDir = "";

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = "";
});

function makeSkill(): string {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-skill-lock-"));
  const skillDir = join(tempDir, "skills", "demo-skill");
  mkdirSync(join(skillDir, "scripts"), { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    "---\nname: demo-skill\ndescription: Demo skill\n---\n# Demo\n",
  );
  writeFileSync(join(skillDir, "scripts", "run.sh"), "echo demo\n");
  return skillDir;
}

describe("skill-lockfile", () => {
  it("hashes bundle files with stable relative paths", () => {
    const skillDir = makeSkill();

    const files = hashBundleFiles(skillDir);

    expect(files.map((file) => file.path)).toEqual(["SKILL.md", "scripts/run.sh"]);
    expect(files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
  });

  it("builds and upserts a deterministic lock entry", () => {
    const skillDir = makeSkill();
    const entry = buildSkillLockEntry({
      name: "demo-skill",
      description: "Demo skill",
      bundleDir: skillDir,
      installedPath: skillDir,
      installedAt: "2026-05-20T00:00:00.000Z",
      source: { kind: "git", url: "https://example.test/demo.git", version: "v1.0.0" },
    });

    expect(entry.skillFileSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(entry.bundleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(entry.source.version).toBe("v1.0.0");

    const lockPath = lockfilePathForSkillsDir(join(tempDir, "skills"));
    const lock = upsertSkillLockEntry(lockPath, entry);

    expect(lock.skills["demo-skill"]?.bundleSha256).toBe(entry.bundleSha256);
    expect(readSkillLockfile(lockPath).skills["demo-skill"]?.skillFileSha256).toBe(
      entry.skillFileSha256,
    );
    expect(readFileSync(lockPath, "utf-8")).toContain('"version": 1');
  });
});
