import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  createSandboxManifest,
  materializeSandboxManifest,
} from "../../src/sandbox/manifest.js";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "wotann-manifest-"));
}

describe("sandbox manifest", () => {
  it.skipIf(process.platform === "win32")("copies local files and directories into the sandbox root", () => {
    const sourceRoot = tempRoot();
    const outRoot = tempRoot();
    const file = join(sourceRoot, "config.json");
    const dir = join(sourceRoot, "src");
    mkdirSync(dir);
    writeFileSync(file, '{"ok":true}');
    writeFileSync(join(dir, "index.ts"), "export const ok = true;\n");

    const manifest = createSandboxManifest([
      { type: "local_file", source: file, target: "inputs/config.json" },
      { type: "dir", source: dir, target: "workspace/src", readOnly: true },
    ]);
    const result = materializeSandboxManifest(manifest, outRoot);

    expect(result.entries).toEqual([
      {
        type: "local_file",
        targetPath: join(outRoot, "inputs/config.json"),
        readOnly: true,
      },
      {
        type: "dir",
        targetPath: join(outRoot, "workspace/src"),
        readOnly: true,
      },
    ]);
    expect(readFileSync(join(outRoot, "inputs/config.json"), "utf8")).toBe('{"ok":true}');
    expect(readFileSync(join(outRoot, "workspace/src/index.ts"), "utf8")).toContain("ok");
  });

  it.skipIf(process.platform === "win32")("rejects duplicate or escaping targets", () => {
    const sourceRoot = tempRoot();
    const file = join(sourceRoot, "a.txt");
    writeFileSync(file, "a");

    expect(() =>
      createSandboxManifest([
        { type: "local_file", source: file, target: "same" },
        { type: "local_file", source: file, target: "same" },
      ]),
    ).toThrow(/Duplicate sandbox manifest target/);
    expect(() =>
      createSandboxManifest([{ type: "local_file", source: file, target: "../escape" }]),
    ).toThrow(/relative sandbox path|escapes/);
    expect(() =>
      createSandboxManifest([{ type: "local_file", source: join(sourceRoot, "missing"), target: "x" }]),
    ).toThrow(/source does not exist/);
  });

  it.skipIf(process.platform === "win32")("validates git repo depth before materialization", () => {
    expect(() =>
      createSandboxManifest([{ type: "git_repo", repo: "https://example.com/repo.git", target: "repo", depth: 0 }]),
    ).toThrow(/positive integer/);
  });
});
