/**
 * Tests for atomicWriteFile / atomicWriteJson (beads port).
 *
 * Covers:
 *   - Successful write produces final file.
 *   - Partial write does not leave a half-written final.
 *   - Concurrent writes don't corrupt the final file.
 *   - JSON helper round-trips.
 *   - Temp-name shape matches beads' pattern.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  atomicWriteFile,
  atomicWriteJson,
  _tempNameForTesting,
} from "../../src/utils/atomic-write.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wotann-atomic-write-"));
});

afterEach(() => {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

describe("atomicWriteFile — happy path", () => {
  it("writes the final file with the expected content", async () => {
    const target = join(dir, "config.txt");
    await atomicWriteFile(target, "hello world");
    expect(readFileSync(target, "utf-8")).toBe("hello world");
  });

  it("creates parent directories when ensureDir is true (default)", async () => {
    const target = join(dir, "nested", "deeper", "config.txt");
    await atomicWriteFile(target, "from the void");
    expect(readFileSync(target, "utf-8")).toBe("from the void");
  });

  it("supports Buffer / Uint8Array contents", async () => {
    const target = join(dir, "buf.bin");
    await atomicWriteFile(target, Buffer.from("ABCD"));
    expect(readFileSync(target, "utf-8")).toBe("ABCD");

    const target2 = join(dir, "u8.bin");
    await atomicWriteFile(target2, new Uint8Array([0x68, 0x69]));
    expect(readFileSync(target2, "utf-8")).toBe("hi");
  });

  it("does not leave temp files behind on success", async () => {
    const target = join(dir, "clean.txt");
    await atomicWriteFile(target, "ok");
    const remaining = readdirSync(dir);
    // exactly one file: the final one
    expect(remaining).toEqual(["clean.txt"]);
  });
});

describe("atomicWriteFile — atomicity", () => {
  it("does NOT replace the existing target when the writer fails before rename", async () => {
    // Write a sentinel "v1" first.
    const target = join(dir, "data.txt");
    await atomicWriteFile(target, "v1");

    // Now try a write that fails because the encoding is bogus —
    // Buffer.from with an unknown encoding throws synchronously, so
    // the temp file gets cleaned up and the target stays "v1".
    await expect(
      atomicWriteFile(target, "💥", { encoding: "wat" as BufferEncoding }),
    ).rejects.toThrow();

    expect(readFileSync(target, "utf-8")).toBe("v1");
    // No leftover temp files
    const remaining = readdirSync(dir).filter((f) => f.includes(".tmp."));
    expect(remaining).toEqual([]);
  });

  it("concurrent writes never produce a corrupt final (one wins, both contents are valid)", async () => {
    const target = join(dir, "race.txt");
    const writes = [
      atomicWriteFile(target, "writer-A"),
      atomicWriteFile(target, "writer-B"),
      atomicWriteFile(target, "writer-C"),
    ];
    await Promise.all(writes);
    const final = readFileSync(target, "utf-8");
    expect(["writer-A", "writer-B", "writer-C"]).toContain(final);
  });
});

describe("atomicWriteJson", () => {
  it("serialises pretty JSON with a trailing newline", async () => {
    const target = join(dir, "state.json");
    await atomicWriteJson(target, { name: "wotann", version: 1 });
    const text = readFileSync(target, "utf-8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual({ name: "wotann", version: 1 });
    // contains 2-space indent
    expect(text).toContain('  "name"');
  });
});

describe("_tempNameForTesting", () => {
  it("matches the beads-style .tmp.<pid>.<ts>.<rand> shape", () => {
    const name = _tempNameForTesting("/path/to/file.txt");
    expect(name.startsWith("/path/to/file.txt.tmp.")).toBe(true);
    // contains pid in the middle
    expect(name).toContain(`.tmp.${process.pid}.`);
    // ends with hex random of length 12
    expect(/\.[0-9a-f]{12}$/.test(name)).toBe(true);
  });
});
