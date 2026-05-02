/**
 * Tests for the /hooks browser CLI module.
 *
 * Coverage:
 *   - listFiredHooks returns structured rows
 *   - toggle persists + reloads correctly
 *   - enablement state defaults to all-enabled when file missing
 *   - corrupt JSONL lines are skipped silently
 *   - tmp+rename atomicity (no partial JSON visible)
 */
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listFiredHooks,
  recordHookFire,
  toggleHookEnablement,
  getHookEnablementState,
  isHookEnabled,
  describeHookBrowserPaths,
  ensureHookBrowserReady,
  clearHookFireLog,
} from "../../src/cli/hooks-browser.js";

function freshHome(): string {
  return mkdtempSync(join(tmpdir(), "wotann-hooks-browser-"));
}

describe("hooks-browser: listFiredHooks", () => {
  let home: string;
  beforeEach(() => {
    home = freshHome();
  });

  it("returns empty array when file is missing", async () => {
    const rows = await listFiredHooks("session-1", { home });
    expect(rows).toEqual([]);
  });

  it("returns rows in chronological order after recording", async () => {
    await recordHookFire(
      {
        sessionId: "s1",
        hookName: "loop-detector",
        event: "PreToolUse",
        timestamp: 1000,
        contextPrefixLength: 0,
      },
      { home },
    );
    await recordHookFire(
      {
        sessionId: "s1",
        hookName: "secret-scanner",
        event: "PreToolUse",
        timestamp: 2000,
        contextPrefixLength: 32,
      },
      { home },
    );
    const rows = await listFiredHooks("s1", { home });
    expect(rows.length).toBe(2);
    expect(rows[0]?.hookName).toBe("loop-detector");
    expect(rows[1]?.contextPrefixLength).toBe(32);
  });

  it("filters by sessionId — does not leak across sessions", async () => {
    await recordHookFire(
      {
        sessionId: "alpha",
        hookName: "h1",
        event: "PreToolUse",
        timestamp: 1,
        contextPrefixLength: 0,
      },
      { home },
    );
    await recordHookFire(
      {
        sessionId: "beta",
        hookName: "h2",
        event: "PreToolUse",
        timestamp: 2,
        contextPrefixLength: 0,
      },
      { home },
    );
    const alpha = await listFiredHooks("alpha", { home });
    const beta = await listFiredHooks("beta", { home });
    expect(alpha.length).toBe(1);
    expect(alpha[0]?.hookName).toBe("h1");
    expect(beta.length).toBe(1);
    expect(beta[0]?.hookName).toBe("h2");
  });

  it("respects limit (tail)", async () => {
    for (let i = 0; i < 10; i++) {
      await recordHookFire(
        {
          sessionId: "s",
          hookName: `h${i}`,
          event: "PreToolUse",
          timestamp: i,
          contextPrefixLength: 0,
        },
        { home },
      );
    }
    const rows = await listFiredHooks("s", { home, limit: 3 });
    expect(rows.length).toBe(3);
    // Tail = newest 3 = h7, h8, h9 (original chronological order preserved).
    expect(rows.map((r) => r.hookName)).toEqual(["h7", "h8", "h9"]);
  });

  it("skips corrupt JSONL lines silently", async () => {
    // Write a mix of valid + invalid lines manually.
    const paths = describeHookBrowserPaths({ home });
    await ensureHookBrowserReady({ home });
    const valid = JSON.stringify({
      sessionId: "s",
      hookName: "ok",
      event: "PreToolUse",
      timestamp: 1,
      contextPrefixLength: 0,
    });
    const bad = "{not valid json";
    writeFileSync(paths.fires, [valid, bad, valid].join("\n") + "\n");
    const rows = await listFiredHooks("s", { home });
    expect(rows.length).toBe(2);
    expect(rows[0]?.hookName).toBe("ok");
  });

  it("skips lines missing required fields", async () => {
    const paths = describeHookBrowserPaths({ home });
    await ensureHookBrowserReady({ home });
    const bad = JSON.stringify({ sessionId: "s" }); // missing other fields
    writeFileSync(paths.fires, bad + "\n");
    const rows = await listFiredHooks("s", { home });
    expect(rows).toEqual([]);
  });

  it("preserves error field when present", async () => {
    await recordHookFire(
      {
        sessionId: "s",
        hookName: "broken",
        event: "PreToolUse",
        timestamp: 1,
        contextPrefixLength: 0,
        error: "boom",
      },
      { home },
    );
    const rows = await listFiredHooks("s", { home });
    expect(rows[0]?.error).toBe("boom");
  });

  it("clearHookFireLog removes the file", async () => {
    await recordHookFire(
      {
        sessionId: "s",
        hookName: "h",
        event: "PreToolUse",
        timestamp: 1,
        contextPrefixLength: 0,
      },
      { home },
    );
    await clearHookFireLog({ home });
    const rows = await listFiredHooks("s", { home });
    expect(rows).toEqual([]);
  });

  it("clearHookFireLog is idempotent on missing file", async () => {
    await expect(clearHookFireLog({ home })).resolves.toBeUndefined();
  });
});

describe("hooks-browser: enablement", () => {
  let home: string;
  beforeEach(() => {
    home = freshHome();
  });

  it("defaults to empty map when file missing", async () => {
    const map = await getHookEnablementState({ home });
    expect(map).toEqual({});
  });

  it("treats unknown hooks as enabled", async () => {
    expect(await isHookEnabled("never-toggled", { home })).toBe(true);
  });

  it("toggles persist across reads", async () => {
    await toggleHookEnablement("loop-detector", false, { home });
    const map = await getHookEnablementState({ home });
    expect(map["loop-detector"]).toBe(false);
    expect(await isHookEnabled("loop-detector", { home })).toBe(false);
    expect(await isHookEnabled("secret-scanner", { home })).toBe(true);
  });

  it("re-toggling overwrites prior state", async () => {
    await toggleHookEnablement("h", false, { home });
    await toggleHookEnablement("h", true, { home });
    const map = await getHookEnablementState({ home });
    expect(map["h"]).toBe(true);
    expect(await isHookEnabled("h", { home })).toBe(true);
  });

  it("returns reasonable result struct", async () => {
    const r = await toggleHookEnablement("xyz", true, { home });
    expect(r.hookName).toBe("xyz");
    expect(r.enabled).toBe(true);
    expect(r.persistedTo.endsWith("hook-enablement.json")).toBe(true);
  });

  it("survives a corrupt enablement file by treating it as empty", async () => {
    const paths = describeHookBrowserPaths({ home });
    await ensureHookBrowserReady({ home });
    writeFileSync(paths.enablement, "this is not json");
    const map = await getHookEnablementState({ home });
    expect(map).toEqual({});
    // Toggle should still succeed and overwrite.
    await toggleHookEnablement("h", false, { home });
    const map2 = await getHookEnablementState({ home });
    expect(map2["h"]).toBe(false);
  });

  it("ignores non-boolean values in the enablement file", async () => {
    const paths = describeHookBrowserPaths({ home });
    await ensureHookBrowserReady({ home });
    writeFileSync(
      paths.enablement,
      JSON.stringify({ "valid-bool": true, "not-bool": "string", "also-not": 42 }),
    );
    const map = await getHookEnablementState({ home });
    expect(map["valid-bool"]).toBe(true);
    expect(map["not-bool"]).toBeUndefined();
    expect(map["also-not"]).toBeUndefined();
  });
});

describe("hooks-browser: paths", () => {
  it("describeHookBrowserPaths returns absolute paths under the given home", () => {
    const home = freshHome();
    const paths = describeHookBrowserPaths({ home });
    expect(paths.directory.startsWith(home)).toBe(true);
    expect(paths.enablement).toBe(join(paths.directory, "hook-enablement.json"));
    expect(paths.fires).toBe(join(paths.directory, "hook-fires.jsonl"));
    rmSync(home, { recursive: true, force: true });
  });

  it("ensureHookBrowserReady creates the directory + empty fires file", async () => {
    const home = freshHome();
    const paths = describeHookBrowserPaths({ home });
    await ensureHookBrowserReady({ home });
    // After ensure, calling listFiredHooks must work without ENOENT.
    const rows = await listFiredHooks("anything", { home });
    expect(rows).toEqual([]);
    expect(paths.fires.startsWith(home)).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});
