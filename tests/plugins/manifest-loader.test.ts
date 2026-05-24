import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  discoverPlugins,
  parsePluginManifest,
  PLUGIN_KINDS,
  type PluginKind,
} from "../../src/plugins/manifest-loader.js";

const FULL_VALID_YAML = `name: memory-honcho
version: 1.2.3
kind: memory
entry: ./index.js
description: "Honcho cross-session user modelling."
author: WOTANN Authors
license: MIT
homepage: https://wotann.com
capabilities:
  - on_session_end
  - on_pre_compress
`;

const MINIMAL_VALID_YAML = `name: tiny
version: 0.0.1
kind: tool
entry: main.js
`;

describe("parsePluginManifest — happy paths", () => {
  it("parses a fully populated manifest", () => {
    const result = parsePluginManifest(FULL_VALID_YAML);
    expect(result.ok).toBe(true);
    expect(result.errors).toBeUndefined();
    expect(result.manifest).toEqual({
      name: "memory-honcho",
      version: "1.2.3",
      kind: "memory",
      entry: "./index.js",
      description: "Honcho cross-session user modelling.",
      author: "WOTANN Authors",
      license: "MIT",
      homepage: "https://wotann.com",
      capabilities: ["on_session_end", "on_pre_compress"],
    });
  });

  it("parses a minimal manifest (only required fields)", () => {
    const result = parsePluginManifest(MINIMAL_VALID_YAML);
    expect(result.ok).toBe(true);
    expect(result.manifest?.name).toBe("tiny");
    expect(result.manifest?.kind).toBe("tool");
    expect(result.manifest?.description).toBeUndefined();
  });

  it("accepts every documented plugin kind", () => {
    for (const kind of PLUGIN_KINDS) {
      const yaml = `name: foo\nversion: 0.1.0\nkind: ${kind}\nentry: a.js\n`;
      const result = parsePluginManifest(yaml);
      expect(result.ok, `kind ${kind} should be valid`).toBe(true);
      expect(result.manifest?.kind).toBe<PluginKind>(kind);
    }
  });

  it("accepts a pre-release semver", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0-beta.3\nkind: tool\nentry: x.js\n`,
    );
    expect(result.ok).toBe(true);
    expect(result.manifest?.version).toBe("1.0.0-beta.3");
  });

  it("treats unknown top-level fields as forward-compatible (no error)", () => {
    const yaml =
      MINIMAL_VALID_YAML +
      "future_field: some-value\nanother_one:\n  nested: true\n";
    const result = parsePluginManifest(yaml);
    expect(result.ok).toBe(true);
    // Unknown fields are silently ignored — they do NOT appear on the
    // returned manifest.
    expect(result.manifest).toBeDefined();
    expect((result.manifest as Record<string, unknown>).future_field).toBeUndefined();
  });
});

describe("parsePluginManifest — input shape failures", () => {
  it("rejects empty string", () => {
    const result = parsePluginManifest("");
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/empty/);
  });

  it("rejects whitespace-only string", () => {
    const result = parsePluginManifest("   \n  \t  ");
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/empty/);
  });

  it("rejects non-string input", () => {
    const result = parsePluginManifest(42 as unknown as string);
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/string/);
  });

  it("rejects YAML that parses to an array", () => {
    const result = parsePluginManifest("- name: a\n- version: 1.0.0\n");
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/mapping/);
  });

  it("rejects YAML that parses to a scalar", () => {
    const result = parsePluginManifest("just-a-string\n");
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/mapping/);
  });

  it("rejects malformed YAML and returns the parser error", () => {
    const result = parsePluginManifest("name: [unclosed\nversion: 1.0.0\n");
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]).toMatch(/yaml parse error/i);
  });
});

describe("parsePluginManifest — required field validation", () => {
  it("rejects missing name", () => {
    const result = parsePluginManifest(`version: 1.0.0\nkind: tool\nentry: a.js\n`);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("name is required");
  });

  it("rejects missing version", () => {
    const result = parsePluginManifest(`name: a\nkind: tool\nentry: a.js\n`);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("version is required");
  });

  it("rejects missing kind", () => {
    const result = parsePluginManifest(`name: a\nversion: 1.0.0\nentry: a.js\n`);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("kind is required");
  });

  it("rejects missing entry", () => {
    const result = parsePluginManifest(`name: a\nversion: 1.0.0\nkind: tool\n`);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("entry is required");
  });

  it("collects multiple required-field errors at once (not short-circuit)", () => {
    const result = parsePluginManifest(`description: "missing required fields"\n`);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("name is required");
    expect(result.errors).toContain("version is required");
    expect(result.errors).toContain("kind is required");
    expect(result.errors).toContain("entry is required");
  });
});

describe("parsePluginManifest — field shape and type validation", () => {
  it("rejects name with invalid characters (uppercase)", () => {
    const result = parsePluginManifest(
      `name: BadName\nversion: 1.0.0\nkind: tool\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("name "))).toBe(true);
  });

  it("rejects name with invalid characters (underscores)", () => {
    const result = parsePluginManifest(
      `name: bad_name\nversion: 1.0.0\nkind: tool\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.includes("bad_name"))).toBe(true);
  });

  it("rejects malformed semver", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0\nkind: tool\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("version "))).toBe(true);
  });

  it("rejects semver with build metadata (not supported in v1)", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0+build.1\nkind: tool\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("version "))).toBe(true);
  });

  it("rejects unknown plugin kind", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: spaceship\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.includes("spaceship"))).toBe(true);
  });

  it("rejects non-string kind", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: 7\nentry: a.js\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("kind "))).toBe(true);
  });

  it("rejects empty entry", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: "  "\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("entry "))).toBe(true);
  });

  it("rejects non-string description", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\ndescription:\n  - nope\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("description "))).toBe(true);
  });

  it("rejects non-array capabilities", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\ncapabilities: "not-an-array"\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("capabilities "))).toBe(true);
  });

  it("rejects capabilities entries that are not strings", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\ncapabilities:\n  - on_session_end\n  - 42\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.includes("capabilities[1]"))).toBe(true);
  });

  it("rejects non-string author", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\nauthor: 7\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("author "))).toBe(true);
  });

  it("rejects non-string license", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\nlicense: true\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("license "))).toBe(true);
  });

  it("rejects non-string homepage", () => {
    const result = parsePluginManifest(
      `name: a\nversion: 1.0.0\nkind: tool\nentry: a.js\nhomepage:\n  url: nope\n`,
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.some((e) => e.startsWith("homepage "))).toBe(true);
  });
});

describe("discoverPlugins", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "wotann-plugin-loader-"));
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("returns empty array for missing directory", () => {
    const out = discoverPlugins(join(tmpRoot, "does-not-exist"));
    expect(out).toEqual([]);
  });

  it("returns empty array for an empty directory", () => {
    const out = discoverPlugins(tmpRoot);
    expect(out).toEqual([]);
  });

  it("returns empty array for empty / non-string input", () => {
    expect(discoverPlugins("")).toEqual([]);
    expect(discoverPlugins(null as unknown as string)).toEqual([]);
  });

  it("skips subdirectories without plugin.yaml", () => {
    mkdirSync(join(tmpRoot, "not-a-plugin"));
    writeFileSync(join(tmpRoot, "not-a-plugin", "README.md"), "# no manifest\n");
    const out = discoverPlugins(tmpRoot);
    expect(out).toEqual([]);
  });

  it("does not descend more than one level", () => {
    mkdirSync(join(tmpRoot, "outer", "inner"), { recursive: true });
    writeFileSync(
      join(tmpRoot, "outer", "inner", "plugin.yaml"),
      MINIMAL_VALID_YAML,
    );
    const out = discoverPlugins(tmpRoot);
    // The nested plugin.yaml lives two levels deep, so it must not be
    // surfaced. `outer/` itself has no plugin.yaml, so the result is
    // empty.
    expect(out).toEqual([]);
  });

  it("ignores plain files in the root", () => {
    writeFileSync(join(tmpRoot, "plugin.yaml"), MINIMAL_VALID_YAML);
    const out = discoverPlugins(tmpRoot);
    // A bare file at the root is not a plugin directory.
    expect(out).toEqual([]);
  });

  it("surfaces every valid plugin sorted by directory name", () => {
    mkdirSync(join(tmpRoot, "zeta"));
    mkdirSync(join(tmpRoot, "alpha"));
    writeFileSync(join(tmpRoot, "zeta", "plugin.yaml"), MINIMAL_VALID_YAML);
    writeFileSync(
      join(tmpRoot, "alpha", "plugin.yaml"),
      `name: alpha\nversion: 0.1.0\nkind: provider\nentry: a.js\n`,
    );
    const out = discoverPlugins(tmpRoot);
    expect(out).toHaveLength(2);
    expect(out[0]?.manifest?.name).toBe("alpha");
    expect(out[1]?.manifest?.name).toBe("tiny");
    expect(out[0]?.errors).toEqual([]);
    expect(out[1]?.errors).toEqual([]);
  });

  it("surfaces parse errors for invalid manifests without skipping siblings", () => {
    mkdirSync(join(tmpRoot, "good"));
    mkdirSync(join(tmpRoot, "bad"));
    writeFileSync(join(tmpRoot, "good", "plugin.yaml"), MINIMAL_VALID_YAML);
    writeFileSync(
      join(tmpRoot, "bad", "plugin.yaml"),
      `name: BAD_NAME\nkind: tool\nentry: a.js\n`,
    );
    const out = discoverPlugins(tmpRoot);
    expect(out).toHaveLength(2);

    const badEntry = out.find((r) => r.dir.endsWith("/bad"));
    const goodEntry = out.find((r) => r.dir.endsWith("/good"));
    expect(badEntry).toBeDefined();
    expect(goodEntry).toBeDefined();
    expect(badEntry?.manifest).toBeNull();
    expect(badEntry?.errors.length).toBeGreaterThan(0);
    expect(goodEntry?.manifest?.name).toBe("tiny");
  });
});
