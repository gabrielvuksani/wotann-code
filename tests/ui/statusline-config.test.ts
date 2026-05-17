/**
 * Tests for `statusline-config.ts` — YAML config for the configurable
 * status bar.
 *
 * Coverage:
 *   - Default segment list is the W14 ladder
 *   - Missing file → defaults (no warning)
 *   - Malformed YAML → defaults + warning
 *   - Empty file → defaults (no warning)
 *   - Unknown tokens dropped + listed in warning
 *   - Duplicates deduplicated preserving first-seen order
 *   - Save round-trips through load
 *   - Accept both top-level list AND { segments: [...] } shapes
 *   - `configFromSegments` mirrors loader normalisation
 */

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_SEGMENTS,
  DEFAULT_SEGMENTS,
  configFromSegments,
  loadStatuslineConfig,
  saveStatuslineConfig,
  statuslineConfigPath,
} from "../../src/ui/statusline-config.js";

let tmpHome: string;
let configPath: string;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), "wotann-statusline-test-"));
  configPath = join(tmpHome, "statusline.yaml");
});

afterEach(() => {
  try {
    rmSync(tmpHome, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("loadStatuslineConfig — defaults", () => {
  it("returns the W14 ladder when the config file is missing", () => {
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("default");
    expect(cfg.segments).toEqual(DEFAULT_SEGMENTS);
    expect(cfg.warning).toBeUndefined();
  });

  it("returns defaults when the file is empty", () => {
    writeFileSync(configPath, "", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("default");
    expect(cfg.segments).toEqual(DEFAULT_SEGMENTS);
    expect(cfg.warning).toBeUndefined();
  });

  it("default segment list contains all 8 tokens", () => {
    expect(DEFAULT_SEGMENTS.length).toBe(8);
    expect(DEFAULT_SEGMENTS).toEqual(ALL_SEGMENTS);
  });
});

describe("loadStatuslineConfig — malformed input", () => {
  it("falls back to defaults with a warning on malformed YAML", () => {
    writeFileSync(configPath, "this: is: not: yaml\n   - {{", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("default");
    expect(cfg.segments).toEqual(DEFAULT_SEGMENTS);
    expect(cfg.warning).toMatch(/Malformed|defaults/);
  });

  it("drops unknown tokens and lists them in the warning", () => {
    writeFileSync(configPath, "segments:\n  - model\n  - bogus\n  - tokens\n", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("file");
    expect(cfg.segments).toEqual(["model", "tokens"]);
    expect(cfg.warning).toMatch(/Unknown segment/);
    expect(cfg.warning).toContain("bogus");
  });

  it("dedupes duplicates preserving first-seen order", () => {
    writeFileSync(
      configPath,
      "segments:\n  - model\n  - cost\n  - model\n  - cost\n",
      "utf-8",
    );
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.segments).toEqual(["model", "cost"]);
  });

  it("falls back to defaults when every token is unknown", () => {
    writeFileSync(configPath, "segments:\n  - foo\n  - bar\n", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("default");
    expect(cfg.segments).toEqual(DEFAULT_SEGMENTS);
    expect(cfg.warning).toMatch(/No recognised|using defaults/);
  });
});

describe("loadStatuslineConfig — valid input + shapes", () => {
  it("accepts a top-level list shape", () => {
    writeFileSync(configPath, "- model\n- effort\n- cost\n", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("file");
    expect(cfg.segments).toEqual(["model", "effort", "cost"]);
    expect(cfg.warning).toBeUndefined();
  });

  it("accepts the { segments: [...] } shape", () => {
    writeFileSync(configPath, "segments:\n  - tokens\n  - branch\n", "utf-8");
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("file");
    expect(cfg.segments).toEqual(["tokens", "branch"]);
  });
});

describe("saveStatuslineConfig", () => {
  it("round-trips through loadStatuslineConfig", () => {
    saveStatuslineConfig(["model", "tokens", "cost"], { pathOverride: configPath });
    expect(existsSync(configPath)).toBe(true);
    const cfg = loadStatuslineConfig({ pathOverride: configPath });
    expect(cfg.source).toBe("file");
    expect(cfg.segments).toEqual(["model", "tokens", "cost"]);
  });

  it("drops unknown tokens before writing", () => {
    // Cast to bypass the literal-union compile check — tests must
    // exercise the runtime drop path that callers from JS-land hit.
    const segs = ["model", "bogus", "cost"] as unknown as Parameters<
      typeof saveStatuslineConfig
    >[0];
    const out = saveStatuslineConfig(segs, { pathOverride: configPath });
    expect(out.written).toEqual(["model", "cost"]);
    const written = readFileSync(configPath, "utf-8");
    expect(written).toContain("model");
    expect(written).toContain("cost");
    expect(written).not.toContain("bogus");
  });
});

describe("configFromSegments", () => {
  it("returns defaults when given an empty list", () => {
    const cfg = configFromSegments([]);
    expect(cfg.source).toBe("default");
    expect(cfg.segments).toEqual(DEFAULT_SEGMENTS);
  });

  it("flags unknown tokens in warning while keeping the rest", () => {
    const cfg = configFromSegments(["model", "bogus", "tokens"]);
    expect(cfg.source).toBe("file");
    expect(cfg.segments).toEqual(["model", "tokens"]);
    expect(cfg.warning).toContain("bogus");
  });
});

describe("statuslineConfigPath", () => {
  it("composes path under .wotann/", () => {
    const p = statuslineConfigPath("/home/test");
    expect(p).toBe("/home/test/.wotann/statusline.yaml");
  });
});
