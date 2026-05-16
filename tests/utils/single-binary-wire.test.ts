/**
 * Wire test #27: RuntimeProbe → wotann-home.ts runtime detection.
 *
 * Verifies that wotann-home.ts exposes `detectWotannRuntime`,
 * `isWotannSingleBinary`, and `reportWotannHome` — production wrappers
 * around `probeRuntime`. Without this wire, single-binary.ts is a
 * zombie — defined but unreachable from production code.
 *
 * QB #6 — honest stubs (default returns are typed, never silent zeros).
 * QB #7 — per-call state; env mutation is observable on the next call.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resolveWotannHome,
  detectWotannRuntime,
  isWotannSingleBinary,
  reportWotannHome,
  WOTANN_HOME_ENV_VAR,
} from "../../src/utils/wotann-home.js";

describe("wotann-home.ts wires RuntimeProbe (Wire #27)", () => {
  const savedSea = process.env["NODE_SEA"];
  const savedBun = process.env["BUN_BINARY_BUNDLE"];
  const savedDeno = process.env["DENO_BINARY"];
  const savedHome = process.env[WOTANN_HOME_ENV_VAR];

  beforeEach(() => {
    delete process.env["NODE_SEA"];
    delete process.env["BUN_BINARY_BUNDLE"];
    delete process.env["DENO_BINARY"];
    delete process.env[WOTANN_HOME_ENV_VAR];
  });

  afterEach(() => {
    if (savedSea !== undefined) process.env["NODE_SEA"] = savedSea;
    if (savedBun !== undefined) process.env["BUN_BINARY_BUNDLE"] = savedBun;
    if (savedDeno !== undefined) process.env["DENO_BINARY"] = savedDeno;
    if (savedHome !== undefined) process.env[WOTANN_HOME_ENV_VAR] = savedHome;
  });

  it("detectWotannRuntime: detects source-mode by default on Node", () => {
    const probe = detectWotannRuntime();
    // Running under vitest -> Node, no NODE_SEA env → node-source.
    expect(probe.kind).toBe("node-source");
    expect(probe.canExtractAssets).toBe(false);
  });

  it("detectWotannRuntime: detects node-sea when NODE_SEA=1", () => {
    process.env["NODE_SEA"] = "1";
    const probe = detectWotannRuntime();
    expect(probe.kind).toBe("node-sea");
    expect(probe.canExtractAssets).toBe(true);
  });

  it("isWotannSingleBinary: false in source mode", () => {
    expect(isWotannSingleBinary()).toBe(false);
  });

  it("isWotannSingleBinary: true when NODE_SEA=1", () => {
    process.env["NODE_SEA"] = "1";
    expect(isWotannSingleBinary()).toBe(true);
  });

  it("reportWotannHome: bundles home + runtime probe", () => {
    const r = reportWotannHome();
    expect(typeof r.home).toBe("string");
    expect(r.home.length).toBeGreaterThan(0);
    expect(r.runtime.kind).toBe("node-source");
    expect(r.overriddenByEnv).toBe(false);
  });

  it("reportWotannHome: overriddenByEnv=true when WOTANN_HOME set", () => {
    process.env[WOTANN_HOME_ENV_VAR] = "/tmp/wotann-test-home";
    const r = reportWotannHome();
    expect(r.home).toBe("/tmp/wotann-test-home");
    expect(r.overriddenByEnv).toBe(true);
  });

  it("reportWotannHome: overriddenByEnv=false when WOTANN_HOME is empty string", () => {
    process.env[WOTANN_HOME_ENV_VAR] = "";
    const r = reportWotannHome();
    expect(r.overriddenByEnv).toBe(false);
    // Falls back to default ~/.wotann path
    expect(r.home).not.toBe("");
  });

  it("reportWotannHome: returns a frozen object (QB #7)", () => {
    const r = reportWotannHome();
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("reportWotannHome: detects SEA + override together", () => {
    process.env["NODE_SEA"] = "1";
    process.env[WOTANN_HOME_ENV_VAR] = "/var/wotann";
    const r = reportWotannHome();
    expect(r.home).toBe("/var/wotann");
    expect(r.overriddenByEnv).toBe(true);
    expect(r.runtime.kind).toBe("node-sea");
    expect(r.runtime.canExtractAssets).toBe(true);
  });

  it("pure: per-call state — env mutation observable on next call (QB #7)", () => {
    const a = detectWotannRuntime();
    expect(a.kind).toBe("node-source");
    process.env["NODE_SEA"] = "1";
    const b = detectWotannRuntime();
    expect(b.kind).toBe("node-sea");
    delete process.env["NODE_SEA"];
    const c = detectWotannRuntime();
    expect(c.kind).toBe("node-source");
  });

  it("resolveWotannHome remains independent of runtime probe", () => {
    // The runtime probe is purely informational — it does NOT change
    // the resolved home directory.
    process.env["NODE_SEA"] = "1";
    const homeBefore = resolveWotannHome();
    delete process.env["NODE_SEA"];
    const homeAfter = resolveWotannHome();
    expect(homeBefore).toBe(homeAfter);
  });
});
