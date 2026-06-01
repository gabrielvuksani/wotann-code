import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  canonicalizePathForCheck,
  safeWriteFileWithinWorkspace,
} from "../../src/utils/path-realpath.js";

describe("safeWriteFileWithinWorkspace", () => {
  let root: string;
  let workspace: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wotann-path-realpath-"));
    workspace = join(root, "workspace");
    outside = join(root, "outside");
    mkdirSync(workspace);
    mkdirSync(outside);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("creates nested parent directories for contained writes", () => {
    const target = join(workspace, "nested", "result.txt");

    expect(safeWriteFileWithinWorkspace(target, workspace, "inside")).toBe(
      canonicalizePathForCheck(target),
    );
    expect(readFileSync(target, "utf-8")).toBe("inside");
  });

  it("refuses a symlinked parent that escapes the workspace", () => {
    const outsideTarget = join(outside, "result.txt");
    symlinkSync(outside, join(workspace, "linked-parent"));

    expect(() =>
      safeWriteFileWithinWorkspace(join(workspace, "linked-parent", "result.txt"), workspace, "escape"),
    ).toThrow(/escapes workspace/i);
    expect(() => readFileSync(outsideTarget, "utf-8")).toThrow();
  });

  it("refuses a symlinked leaf that escapes the workspace", () => {
    const outsideTarget = join(outside, "result.txt");
    writeFileSync(outsideTarget, "before");
    symlinkSync(outsideTarget, join(workspace, "linked-leaf.txt"));

    expect(() =>
      safeWriteFileWithinWorkspace(join(workspace, "linked-leaf.txt"), workspace, "escape"),
    ).toThrow(/escapes workspace|symbolic link/i);
    expect(readFileSync(outsideTarget, "utf-8")).toBe("before");
  });

  it("refuses user-directed writes into the workspace .wotann control subtree", () => {
    const target = join(workspace, ".wotann", "taint-audit", "session.json");

    expect(() => safeWriteFileWithinWorkspace(target, workspace, "{\"entries\":[]}")).toThrow(
      /workspace control subtree/i,
    );
    expect(() => readFileSync(target, "utf-8")).toThrow();
  });

  it("allows a system-owned narrow root inside .wotann", () => {
    const captures = join(workspace, ".wotann", "captures");
    const target = join(captures, "photo.jpg");

    expect(safeWriteFileWithinWorkspace(target, captures, "bytes")).toBe(
      canonicalizePathForCheck(target),
    );
    expect(readFileSync(target, "utf-8")).toBe("bytes");
  });
});
