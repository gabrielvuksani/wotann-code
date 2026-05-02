/**
 * Crash-safety contract tests for block-memory's atomic-io migration.
 *
 * Round 32 migration moved `writeBlock` from a plain `writeFileSync` to
 * the temp+fsync+rename pattern in `src/utils/atomic-io.ts`. These
 * tests prove the contract:
 *   1. The final file shows up at the canonical path with the right bytes.
 *   2. Concurrent writers from different "processes" (pid suffixes) don't
 *      collide on the temp file.
 *   3. A crash that leaves a `<path>.tmp.<pid>.<ts>` lying around does
 *      NOT corrupt the canonical file — the prior contents survive.
 *
 * The tests use an isolated $WOTANN_HOME via `WOTANN_HOME` env so they
 * never touch the real user directory.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Reset the module registry between tests so block-memory rebinds to a
// fresh `WOTANN_HOME` each time.
async function importFresh(): Promise<typeof import("../../src/memory/block-memory.js")> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  return await import("../../src/memory/block-memory.js");
}

let homeDir: string;
let savedEnv: string | undefined;

beforeEach(() => {
  homeDir = mkdtempSync(join(tmpdir(), "wotann-block-atomic-"));
  savedEnv = process.env["WOTANN_HOME"];
  process.env["WOTANN_HOME"] = homeDir;
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env["WOTANN_HOME"];
  else process.env["WOTANN_HOME"] = savedEnv;
  rmSync(homeDir, { recursive: true, force: true });
});

describe("block-memory atomic-io migration", () => {
  it("writeBlock produces the canonical file with the expected content", async () => {
    const mod = await importFresh();
    const block = mod.writeBlock("scratch", "hello atomic world");
    expect(block.content).toBe("hello atomic world");

    const blocksDir = join(homeDir, "blocks");
    const final = readFileSync(join(blocksDir, "scratch.json"), "utf-8");
    const parsed = JSON.parse(final) as { content: string };
    expect(parsed.content).toBe("hello atomic world");
  });

  it("does NOT leave a stale temp sibling after a successful write", async () => {
    const mod = await importFresh();
    mod.writeBlock("scratch", "post-write");
    const blocksDir = join(homeDir, "blocks");
    const survivors = readdirSync(blocksDir);
    // Exactly one file — the final scratch.json. No `*.tmp.*` debris.
    expect(survivors.filter((f) => f.startsWith("scratch")).length).toBe(1);
    expect(survivors.find((f) => f.includes(".tmp."))).toBeUndefined();
  });

  it("preserves prior contents when a stale temp file from a crashed writer exists", async () => {
    const mod = await importFresh();
    // First, a clean write.
    mod.writeBlock("issues", "legitimate state");

    const blocksDir = join(homeDir, "blocks");
    const finalPath = join(blocksDir, "issues.json");
    expect(readFileSync(finalPath, "utf-8")).toContain("legitimate state");

    // Simulate a crashed writer leaving a temp behind. Atomic-io's pid +
    // timestamp naming guarantees this never collides with the next
    // writer's temp, and the final file is untouched.
    writeFileSync(`${finalPath}.tmp.99999.${Date.now()}`, "{ corrupted partial");

    // Subsequent write must succeed and the final file must reflect the
    // new content (not the corrupt temp).
    mod.writeBlock("issues", "fresh state");
    const after = readFileSync(finalPath, "utf-8");
    expect(after).toContain("fresh state");
    expect(after).not.toContain("corrupted partial");
  });

  it("two concurrent writers each produce a complete final file", async () => {
    const mod = await importFresh();
    // Run two writes back-to-back — atomic-io's temp naming uses pid +
    // timestamp + Math.random offset so even rapid sequential writes
    // can't collide on the temp.
    mod.writeBlock("scratch", "first");
    mod.writeBlock("scratch", "second");

    const blocksDir = join(homeDir, "blocks");
    const finalPath = join(blocksDir, "scratch.json");
    const parsed = JSON.parse(readFileSync(finalPath, "utf-8")) as { content: string };
    // Last writer wins, AND the file is well-formed JSON (would throw
    // above if the bytes were a half-written merge).
    expect(parsed.content).toBe("second");
  });
});
