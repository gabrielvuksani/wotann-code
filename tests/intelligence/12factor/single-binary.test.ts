import { describe, it, expect } from "vitest";
import {
  probeRuntime,
  resolveAssetPath,
  buildBinaryEnv,
} from "../../../src/intelligence/12factor/single-binary.js";

describe("single-binary probe", () => {
  it("returns 'unknown' with no inputs", () => {
    const probe = probeRuntime();
    expect(probe.kind).toBe("unknown");
    expect(probe.canExtractAssets).toBe(false);
  });

  it("detects node-source by default", () => {
    const probe = probeRuntime({ versions: { node: "20.0.0" } });
    expect(probe.kind).toBe("node-source");
    expect(probe.canExtractAssets).toBe(false);
  });

  it("detects node-sea via NODE_SEA=1", () => {
    const probe = probeRuntime({
      versions: { node: "20.0.0" },
      env: { NODE_SEA: "1" },
    });
    expect(probe.kind).toBe("node-sea");
    expect(probe.canExtractAssets).toBe(true);
  });

  it("detects bun-binary via env opt-in", () => {
    const probe = probeRuntime({
      versions: { bun: "1.0.0" },
      env: { BUN_BINARY_BUNDLE: "1" },
    });
    expect(probe.kind).toBe("bun-binary");
    expect(probe.canExtractAssets).toBe(true);
  });

  it("detects deno-binary via env opt-in", () => {
    const probe = probeRuntime({
      versions: { deno: "1.40.0" },
      env: { DENO_BINARY: "1" },
    });
    expect(probe.kind).toBe("deno-binary");
  });
});

describe("resolveAssetPath", () => {
  it("returns name unchanged when source mode", () => {
    const probe = probeRuntime({ versions: { node: "20.0.0" } });
    expect(resolveAssetPath("foo.json", probe)).toBe("foo.json");
  });

  it("prefixes /sea-assets/ in binary mode", () => {
    const probe = probeRuntime({
      versions: { node: "20.0.0" },
      env: { NODE_SEA: "1" },
    });
    expect(resolveAssetPath("foo.json", probe)).toBe("/sea-assets/foo.json");
  });

  it("rejects empty asset name", () => {
    const probe = probeRuntime();
    expect(() => resolveAssetPath("", probe)).toThrow(/empty asset name/);
  });
});

describe("buildBinaryEnv", () => {
  it("filters to known binary keys", () => {
    const out = buildBinaryEnv({
      NODE_SEA: "1",
      DEBUG: "1",
      PATH: "/usr/bin",
      BUN_BINARY_BUNDLE: undefined,
    });
    expect(out["NODE_SEA"]).toBe("1");
    expect(out["BUN_BINARY_BUNDLE"]).toBeUndefined();
    expect(Object.keys(out)).toEqual(["NODE_SEA", "BUN_BINARY_BUNDLE", "DENO_BINARY"]);
  });

  it("returns a frozen object", () => {
    const out = buildBinaryEnv({});
    expect(Object.isFrozen(out)).toBe(true);
  });
});
