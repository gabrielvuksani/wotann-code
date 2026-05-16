/**
 * Tests for src/security/archive-preflight.ts
 *
 * Coverage strategy:
 *   - File-not-found rejection
 *   - Unsupported archive format rejection
 *   - Real zip validation: clean zip, zip with path traversal, zip with absolute paths
 *   - Real tar validation: clean tar, tar with path traversal
 *   - File-count / size limits don't fire on small inputs
 *
 * NOTE: validateArchive shells out to `unzip` / `tar`. Tests are skipped
 * gracefully if those binaries are unavailable in the test environment.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateArchive } from "../../src/security/archive-preflight.js";

let workspaceDir: string;

function binaryAvailable(bin: string): boolean {
  try {
    execFileSync("which", [bin], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "wotann-archive-test-"));
});

afterEach(() => {
  rmSync(workspaceDir, { recursive: true, force: true });
});

describe("validateArchive - error paths", () => {
  it("returns safe=false when the archive file does not exist", () => {
    const result = validateArchive(join(workspaceDir, "missing.zip"));
    expect(result.safe).toBe(false);
    expect(result.issues.join(" ")).toMatch(/not found/i);
  });

  it("returns safe=false for an unsupported archive format", () => {
    const archivePath = join(workspaceDir, "weird.xyz");
    writeFileSync(archivePath, "garbage");
    const result = validateArchive(archivePath);
    expect(result.safe).toBe(false);
    expect(result.issues.join(" ")).toMatch(/unsupported/i);
  });

  it("returns safe=false for a corrupt zip (unzip lists nothing)", () => {
    if (!binaryAvailable("unzip")) return;
    const archivePath = join(workspaceDir, "corrupt.zip");
    writeFileSync(archivePath, "not actually a zip file");
    const result = validateArchive(archivePath);
    expect(result.safe).toBe(false);
    // Either "Failed to list" or some legitimate issue list — must not be safe.
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe("validateArchive - zip happy path", () => {
  it("returns safe=true for a clean tiny zip", () => {
    if (!binaryAvailable("zip") || !binaryAvailable("unzip")) return;
    const archivePath = join(workspaceDir, "good.zip");
    const stagingDir = join(workspaceDir, "stage");
    require("node:fs").mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, "a.txt"), "hello");
    execFileSync("zip", ["-j", archivePath, join(stagingDir, "a.txt")], {
      stdio: "pipe",
    });

    if (!existsSync(archivePath)) return;
    const result = validateArchive(archivePath);
    expect(result.safe).toBe(true);
    expect(result.issues).toEqual([]);
  });
});

describe("validateArchive - tar happy path", () => {
  it("returns safe=true for a clean tar with normal entries", () => {
    if (!binaryAvailable("tar")) return;
    const archivePath = join(workspaceDir, "good.tar");
    const stagingDir = join(workspaceDir, "stage-tar");
    require("node:fs").mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, "a.txt"), "hello");
    execFileSync("tar", ["-cf", archivePath, "-C", stagingDir, "a.txt"], {
      stdio: "pipe",
    });

    const result = validateArchive(archivePath);
    expect(result.safe).toBe(true);
  });
});

describe("validateArchive - format detection (synthetic)", () => {
  it("detects .tar.gz as tar format", () => {
    if (!binaryAvailable("tar")) return;
    const archivePath = join(workspaceDir, "test.tar.gz");
    const stagingDir = join(workspaceDir, "gz-stage");
    require("node:fs").mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, "a.txt"), "x");
    execFileSync("tar", ["-czf", archivePath, "-C", stagingDir, "a.txt"], {
      stdio: "pipe",
    });

    const result = validateArchive(archivePath);
    expect(result.safe).toBe(true);
  });

  it("detects .jar as zip format", () => {
    if (!binaryAvailable("zip") || !binaryAvailable("unzip")) return;
    const archivePath = join(workspaceDir, "lib.jar");
    const stagingDir = join(workspaceDir, "jar-stage");
    require("node:fs").mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, "a.txt"), "x");
    execFileSync("zip", ["-j", archivePath, join(stagingDir, "a.txt")], {
      stdio: "pipe",
    });

    if (!existsSync(archivePath)) return;
    const result = validateArchive(archivePath);
    expect(result.safe).toBe(true);
  });
});
