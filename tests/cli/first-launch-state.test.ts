/**
 * Tests for src/cli/first-launch-state.ts.
 *
 * Coverage:
 *   - isFirstLaunch() with no file → true
 *   - markLaunched() writes JSON with timestamp + version
 *   - isFirstLaunch() returns false within the cooldown window
 *   - Major-version bump within cooldown → still false
 *   - Major-version bump past cooldown → true
 *   - Same-major upgrade past cooldown → false (no nag)
 *   - Corrupt file → treated as never-launched
 *   - File-path override is honored (tmpdir → no $HOME pollution)
 *   - parseMajor() edge cases
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  firstLaunchStatePath,
  isFirstLaunch,
  markLaunched,
  parseMajor,
  readFirstLaunchState,
  RE_TRIGGER_WINDOW_MS,
  currentVersionForTests,
} from "../../src/cli/first-launch-state.js";

describe("first-launch-state — path resolution", () => {
  it("firstLaunchStatePath honors the homeDir override", () => {
    const tmp = mkdtempSync(join(tmpdir(), "wotann-fl-path-"));
    try {
      const p = firstLaunchStatePath(tmp);
      expect(p).toBe(join(tmp, ".wotann", "first-launch.json"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("firstLaunchStatePath without homeDir falls through to homedir()", () => {
    const p = firstLaunchStatePath();
    // We can't assert the exact value (varies per CI runner), but it
    // must end with the canonical relative path.
    expect(p).toMatch(/\.wotann[\/\\]first-launch\.json$/);
  });
});

describe("first-launch-state — parseMajor", () => {
  it("parses plain semver", () => {
    expect(parseMajor("0.5.44")).toBe(0);
    expect(parseMajor("1.0.0")).toBe(1);
    expect(parseMajor("12.3.4")).toBe(12);
  });

  it("strips a leading v", () => {
    expect(parseMajor("v2.0.0")).toBe(2);
  });

  it("returns null for unparseable input", () => {
    expect(parseMajor("garbage")).toBeNull();
    expect(parseMajor("")).toBeNull();
    expect(parseMajor("not.a.version")).toBeNull();
  });
});

describe("first-launch-state — first-run detection", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-fl-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("isFirstLaunch returns true when no file exists", () => {
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("isFirstLaunch returns true with positional homeDir argument", () => {
    // Verifies the polymorphic signature — pass a string OR an options
    // object. Tests below mostly use the options object form.
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("readFirstLaunchState returns null when file missing", () => {
    expect(readFirstLaunchState(tmp)).toBeNull();
  });
});

describe("first-launch-state — markLaunched", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-fl-mark-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("creates the ~/.wotann directory if missing", () => {
    expect(existsSync(join(tmp, ".wotann"))).toBe(false);
    markLaunched(tmp);
    expect(existsSync(join(tmp, ".wotann"))).toBe(true);
  });

  it("writes the JSON file with the current timestamp + version", () => {
    const before = Date.now();
    const result = markLaunched(tmp);
    const after = Date.now();

    expect(result.path).toBe(join(tmp, ".wotann", "first-launch.json"));
    expect(existsSync(result.path)).toBe(true);

    const parsed = JSON.parse(readFileSync(result.path, "utf-8")) as {
      firstLaunchAt: string;
      version: string;
    };
    const ms = Date.parse(parsed.firstLaunchAt);
    expect(ms).toBeGreaterThanOrEqual(before - 1);
    expect(ms).toBeLessThanOrEqual(after + 1);
    expect(parsed.version).toBe(currentVersionForTests());
  });

  it("accepts deterministic now + version overrides", () => {
    const fixedNow = "2026-01-01T00:00:00.000Z";
    const result = markLaunched({
      homeDir: tmp,
      now: fixedNow,
      version: "9.9.9-test",
    });
    expect(result.state.firstLaunchAt).toBe(fixedNow);
    expect(result.state.version).toBe("9.9.9-test");

    const raw = JSON.parse(readFileSync(result.path, "utf-8")) as {
      firstLaunchAt: string;
      version: string;
    };
    expect(raw.firstLaunchAt).toBe(fixedNow);
    expect(raw.version).toBe("9.9.9-test");
  });

  it("after markLaunched, isFirstLaunch returns false within the cooldown", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-05-01T00:00:00.000Z",
      version: "0.5.44",
    });
    // "Now" is 5 days later — well within the 30-day window.
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: new Date("2026-05-06T00:00:00.000Z"),
        currentVersion: "0.5.44",
      }),
    ).toBe(false);
  });

  it("overwrites an existing file (re-stamping after a retrigger)", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-01-01T00:00:00.000Z",
      version: "0.5.0",
    });
    markLaunched({
      homeDir: tmp,
      now: "2026-05-15T00:00:00.000Z",
      version: "1.0.0",
    });
    const state = readFirstLaunchState(tmp);
    expect(state).not.toBeNull();
    expect(state!.firstLaunchAt).toBe("2026-05-15T00:00:00.000Z");
    expect(state!.version).toBe("1.0.0");
  });
});

describe("first-launch-state — major-version-bump re-trigger", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-fl-bump-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("same major + within cooldown → false", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-05-01T00:00:00.000Z",
      version: "0.5.44",
    });
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: new Date("2026-05-10T00:00:00.000Z"),
        currentVersion: "0.5.50",
      }),
    ).toBe(false);
  });

  it("same major + past cooldown → still false (no nag)", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-01-01T00:00:00.000Z",
      version: "0.5.0",
    });
    // 100 days later, still 0.x — should NOT retrigger.
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: new Date("2026-04-11T00:00:00.000Z"),
        currentVersion: "0.5.50",
      }),
    ).toBe(false);
  });

  it("major bump + within cooldown → false (cooldown protects)", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-05-01T00:00:00.000Z",
      version: "0.5.44",
    });
    // 10 days later, major jumped to 1.x — cooldown not yet exhausted.
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: new Date("2026-05-11T00:00:00.000Z"),
        currentVersion: "1.0.0",
      }),
    ).toBe(false);
  });

  it("major bump + past cooldown → true (re-trigger)", () => {
    markLaunched({
      homeDir: tmp,
      now: "2026-01-01T00:00:00.000Z",
      version: "0.5.0",
    });
    // 100 days later AND major jumped → retrigger.
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: new Date("2026-04-11T00:00:00.000Z"),
        currentVersion: "1.0.0",
      }),
    ).toBe(true);
  });

  it("exactly at the cooldown boundary → true (>= treats boundary as elapsed)", () => {
    const launched = new Date("2026-01-01T00:00:00.000Z");
    markLaunched({
      homeDir: tmp,
      now: launched,
      version: "0.5.0",
    });
    const exactly = new Date(launched.getTime() + RE_TRIGGER_WINDOW_MS);
    expect(
      isFirstLaunch({
        homeDir: tmp,
        now: exactly,
        currentVersion: "1.0.0",
      }),
    ).toBe(true);
  });
});

describe("first-launch-state — corruption / honest-empty handling", () => {
  let tmp: string;
  let path: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-fl-corrupt-"));
    mkdirSync(join(tmp, ".wotann"), { recursive: true });
    path = join(tmp, ".wotann", "first-launch.json");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("malformed JSON → treat as never-launched", () => {
    writeFileSync(path, "not json at all", "utf-8");
    expect(readFirstLaunchState(tmp)).toBeNull();
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("empty file → treat as never-launched", () => {
    writeFileSync(path, "", "utf-8");
    expect(readFirstLaunchState(tmp)).toBeNull();
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("missing firstLaunchAt key → treat as never-launched", () => {
    writeFileSync(path, JSON.stringify({ version: "0.5.0" }), "utf-8");
    expect(readFirstLaunchState(tmp)).toBeNull();
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("missing version key → treat as never-launched", () => {
    writeFileSync(
      path,
      JSON.stringify({ firstLaunchAt: "2026-01-01T00:00:00.000Z" }),
      "utf-8",
    );
    expect(readFirstLaunchState(tmp)).toBeNull();
    expect(isFirstLaunch(tmp)).toBe(true);
  });

  it("wrong-type firstLaunchAt → treat as never-launched", () => {
    writeFileSync(
      path,
      JSON.stringify({ firstLaunchAt: 12345, version: "0.5.0" }),
      "utf-8",
    );
    expect(readFirstLaunchState(tmp)).toBeNull();
    expect(isFirstLaunch(tmp)).toBe(true);
  });
});
