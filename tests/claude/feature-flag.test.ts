import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decideSubscriptionFlag,
  describeSubscriptionFlag,
  persistSubscriptionOptIn,
} from "../../src/claude/hardening/feature-flag.js";

describe("decideSubscriptionFlag — env-driven", () => {
  it("env=1 → enabled true (env-truthy)", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "1" } });
    expect(d.enabled).toBe(true);
    expect(d.reason).toBe("env-truthy");
  });

  it("env=0 → enabled false (env-falsy)", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "0" } });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("env-falsy");
  });

  it("env=on → enabled true", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "ON" } });
    expect(d.enabled).toBe(true);
  });

  it("env=off → enabled false", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "Off" } });
    expect(d.enabled).toBe(false);
  });

  it("env=garbage → fail-closed (env-unrecognized)", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "maybe" } });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("env-unrecognized");
  });

  it("env empty string → falsy", () => {
    const d = decideSubscriptionFlag({ env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "" } });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("env-falsy");
  });
});

describe("decideSubscriptionFlag — persistent opt-in", () => {
  let tmp: string;
  let persistPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-flag-"));
    mkdirSync(join(tmp, ".wotann"), { recursive: true });
    persistPath = join(tmp, ".wotann", "bridge-opt-in.json");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("no env + no persist file → default OFF", () => {
    const d = decideSubscriptionFlag({ env: {}, persistPath });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("default-off");
  });

  it("persist enabled=true → enabled (persist-opt-in)", () => {
    writeFileSync(persistPath, JSON.stringify({ enabled: true }), "utf-8");
    const d = decideSubscriptionFlag({ env: {}, persistPath });
    expect(d.enabled).toBe(true);
    expect(d.reason).toBe("persist-opt-in");
  });

  it("persist enabled=false → default OFF", () => {
    writeFileSync(persistPath, JSON.stringify({ enabled: false }), "utf-8");
    const d = decideSubscriptionFlag({ env: {}, persistPath });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("default-off");
  });

  it("env=0 overrides persist enabled=true", () => {
    writeFileSync(persistPath, JSON.stringify({ enabled: true }), "utf-8");
    const d = decideSubscriptionFlag({
      env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "0" },
      persistPath,
    });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("env-falsy");
  });

  it("env=1 overrides persist enabled=false", () => {
    writeFileSync(persistPath, JSON.stringify({ enabled: false }), "utf-8");
    const d = decideSubscriptionFlag({
      env: { WOTANN_SUBSCRIPTION_SDK_ENABLED: "1" },
      persistPath,
    });
    expect(d.enabled).toBe(true);
    expect(d.reason).toBe("env-truthy");
  });

  it("corrupt JSON in persist file → default OFF (lenient)", () => {
    writeFileSync(persistPath, "this is not json", "utf-8");
    const d = decideSubscriptionFlag({ env: {}, persistPath });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("default-off");
  });

  it("missing 'enabled' field in persist → default OFF", () => {
    writeFileSync(persistPath, JSON.stringify({ other: "value" }), "utf-8");
    const d = decideSubscriptionFlag({ env: {}, persistPath });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("default-off");
  });
});

describe("decideSubscriptionFlag — backward compat", () => {
  it("accepts positional env (legacy call shape)", () => {
    const d = decideSubscriptionFlag({ WOTANN_SUBSCRIPTION_SDK_ENABLED: "1" });
    expect(d.enabled).toBe(true);
    expect(d.reason).toBe("env-truthy");
  });

  it("legacy call with no env → default OFF", () => {
    const d = decideSubscriptionFlag({});
    expect(d.enabled).toBe(false);
    // With no persist path the function looks at the real ~/.wotann
    // dir. As long as the test runner doesn't have a real opt-in file
    // there, default-off should hold. Either default-off OR
    // persist-opt-in is acceptable for this case.
    expect(["default-off", "persist-opt-in"]).toContain(d.reason);
  });
});

describe("describeSubscriptionFlag", () => {
  it("default-off describes how to opt in", () => {
    const msg = describeSubscriptionFlag({ enabled: false, reason: "default-off" });
    expect(msg).toContain("disabled");
    expect(msg.toLowerCase()).toContain("onboarding");
  });

  it("persist-opt-in mentions the file path", () => {
    const msg = describeSubscriptionFlag({ enabled: true, reason: "persist-opt-in" });
    expect(msg).toContain("opted in");
    expect(msg).toContain("bridge-opt-in.json");
  });

  it("env-truthy mentions the env var", () => {
    const msg = describeSubscriptionFlag({ enabled: true, reason: "env-truthy" });
    expect(msg).toContain("WOTANN_SUBSCRIPTION_SDK_ENABLED");
  });
});

describe("persistSubscriptionOptIn", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-persist-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("writes the file under a subdir, creating it if needed", () => {
    const path = join(tmp, ".wotann", "bridge-opt-in.json");
    const result = persistSubscriptionOptIn(true, path);
    expect(result.path).toBe(path);
    expect(result.enabled).toBe(true);
    // Round-trip through decideSubscriptionFlag
    const d = decideSubscriptionFlag({ env: {}, persistPath: path });
    expect(d.enabled).toBe(true);
    expect(d.reason).toBe("persist-opt-in");
  });

  it("write enabled=false yields default-off (file present but disabled)", () => {
    const path = join(tmp, "bridge-opt-in.json");
    persistSubscriptionOptIn(false, path);
    const d = decideSubscriptionFlag({ env: {}, persistPath: path });
    expect(d.enabled).toBe(false);
    expect(d.reason).toBe("default-off");
  });
});
