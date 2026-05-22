/**
 * Round 63 cli-anything tests — verify the 7-phase port of
 * HKUDS/CLI-Anything works end-to-end:
 *   - analyzeProject correctly parses package.json + detects TypeScript
 *   - emitScaffoldedCli produces valid Commander-shaped output
 *   - generateCliHarness emits implementation, tests, docs, and publish patch
 *   - writeScaffold orchestrates analyze → emit → write
 *   - QB#3 honest result: missing/invalid package.json returns ok:false
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeProject,
  emitScaffoldedCli,
  generateCliHarness,
  writeScaffold,
  writeGeneratedCliHarness,
  type ProjectAnalysis,
} from "../../src/skills/cli-anything.js";

function makeProject(pkg: Record<string, unknown>, opts?: { withTsconfig?: boolean }): string {
  const dir = mkdtempSync(join(tmpdir(), "wotann-cli-any-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
  if (opts?.withTsconfig) {
    writeFileSync(join(dir, "tsconfig.json"), '{ "compilerOptions": {} }');
  }
  return dir;
}

describe("cli-anything — analyzeProject", () => {
  it("parses package.json scripts and metadata", () => {
    const root = makeProject({
      name: "my-tool",
      version: "1.2.3",
      description: "Does a thing",
      scripts: {
        build: "tsc",
        test: "vitest run",
        lint: "eslint .",
      },
    });
    const analysis = analyzeProject(root);
    expect(analysis.packageName).toBe("my-tool");
    expect(analysis.version).toBe("1.2.3");
    expect(analysis.description).toBe("Does a thing");
    expect(analysis.scripts).toHaveLength(3);
    expect(analysis.scripts.map((s) => s.name).sort()).toEqual(["build", "lint", "test"]);
  });

  it("detects TypeScript via tsconfig.json", () => {
    const ts = makeProject({ name: "ts-tool", version: "0.1.0" }, { withTsconfig: true });
    const noTs = makeProject({ name: "js-tool", version: "0.1.0" });
    expect(analyzeProject(ts).hasTypeScript).toBe(true);
    expect(analyzeProject(noTs).hasTypeScript).toBe(false);
  });

  it("resolves entry point from main → module → exports", () => {
    const mainOnly = makeProject({ name: "a", main: "dist/idx.js" });
    expect(analyzeProject(mainOnly).entryPoint).toBe("dist/idx.js");

    const moduleOnly = makeProject({ name: "b", module: "dist/idx.mjs" });
    expect(analyzeProject(moduleOnly).entryPoint).toBe("dist/idx.mjs");

    const exportsStr = makeProject({ name: "c", exports: { ".": "dist/idx.js" } });
    expect(analyzeProject(exportsStr).entryPoint).toBe("dist/idx.js");

    const exportsObj = makeProject({
      name: "d",
      exports: { ".": { import: "dist/idx.mjs", require: "dist/idx.cjs" } },
    });
    expect(analyzeProject(exportsObj).entryPoint).toBe("dist/idx.mjs");

    const noEntry = makeProject({ name: "e" });
    expect(analyzeProject(noEntry).entryPoint).toBeNull();
  });

  it("throws clear error when package.json is missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "wotann-cli-any-empty-"));
    expect(() => analyzeProject(empty)).toThrow(/package\.json not found/);
  });

  it("throws clear error when package.json is malformed", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-cli-any-bad-"));
    writeFileSync(join(dir, "package.json"), "{ not valid json");
    expect(() => analyzeProject(dir)).toThrow(/failed to parse/);
  });
});

describe("cli-anything — emitScaffoldedCli", () => {
  const sampleAnalysis: ProjectAnalysis = {
    packageName: "sample-pkg",
    version: "0.5.0",
    description: "Sample project",
    scripts: [
      { name: "build", command: "tsc" },
      { name: "test", command: "vitest run" },
    ],
    hasTypeScript: true,
    entryPoint: "dist/index.js",
  };

  it("produces Commander-shaped output", () => {
    const body = emitScaffoldedCli(sampleAnalysis);
    expect(body).toContain('import { Command } from "commander"');
    expect(body).toContain("new Command()");
    expect(body).toContain('.name("sample-pkg")');
    expect(body).toContain('.version("0.5.0")');
    expect(body).toContain("program.parse(process.argv)");
  });

  it("includes one subcommand per npm script with the script name", () => {
    const body = emitScaffoldedCli(sampleAnalysis);
    expect(body).toContain('.command("build")');
    expect(body).toContain('.command("test")');
    // Generated CLI now resolves `npm` to `npm.cmd` on win32 inline so
    // it runs cross-platform. The test asserts the Windows-aware shape.
    expect(body).toContain(
      'execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"]',
    );
    expect(body).toContain(
      'execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "test"]',
    );
  });

  it("respects cliName override", () => {
    const body = emitScaffoldedCli(sampleAnalysis, "renamed-cli");
    expect(body).toContain('.name("renamed-cli")');
    expect(body).not.toContain('.name("sample-pkg")');
  });

  it("emits a help/version-only CLI with no commands when scripts are empty", () => {
    const empty: ProjectAnalysis = { ...sampleAnalysis, scripts: [] };
    const body = emitScaffoldedCli(empty);
    expect(body).toContain("No npm scripts found");
    expect(body).not.toContain('"npm.cmd" : "npm"');
  });
});

describe("cli-anything — 7-phase harness generation", () => {
  it("generates implementation, test plan, tests, docs, and publish patch", () => {
    const root = makeProject({
      name: "seven-phase",
      version: "1.0.0",
      description: "Seven phase project",
      scripts: { build: "tsc", test: "vitest run" },
    });

    const generation = generateCliHarness({ projectRoot: root, outputDir: "out", cliName: "seven" });

    expect(generation.phases).toEqual([
      "analyze",
      "design",
      "implement",
      "test-plan",
      "tests",
      "document",
      "publish",
    ]);
    expect(generation.files.map((file) => file.path).sort()).toEqual([
      "out/HARNESS.md",
      "out/README.md",
      "out/TEST_PLAN.md",
      "out/cli.test.ts",
      "out/cli.ts",
      "out/package.bin.patch.json",
    ]);
    expect(generation.files.find((file) => file.path.endsWith("TEST_PLAN.md"))?.content).toContain(
      "seven build",
    );
  });

  it("writes every generated harness artifact", () => {
    const root = makeProject({
      name: "write-phase",
      version: "1.0.0",
      scripts: { lint: "eslint ." },
    });
    const out = join(root, "generated-cli");

    const result = writeGeneratedCliHarness({ projectRoot: root, outputDir: out });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.files).toHaveLength(6);
      expect(existsSync(join(out, "cli.ts"))).toBe(true);
      expect(existsSync(join(out, "README.md"))).toBe(true);
      expect(existsSync(join(out, "HARNESS.md"))).toBe(true);
      expect(readFileSync(join(out, "package.bin.patch.json"), "utf-8")).toContain('"bin"');
    }
  });
});

describe("cli-anything — writeScaffold", () => {
  it("writes a CLI scaffold to the configured output path", () => {
    const root = makeProject({
      name: "io-tool",
      version: "2.0.0",
      scripts: { build: "tsc", lint: "eslint ." },
    });
    const out = join(root, "generated", "cli.ts");
    const result = writeScaffold({ projectRoot: root, outputPath: out });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(existsSync(result.path)).toBe(true);
      const content = readFileSync(result.path, "utf-8");
      expect(content).toContain('.command("build")');
      expect(content).toContain('.command("lint")');
      expect(content).toContain('.name("io-tool")');
    }
  });

  it("returns ok:false with clear error when package.json is missing (QB#3)", () => {
    const empty = mkdtempSync(join(tmpdir(), "wotann-cli-any-emptyio-"));
    const result = writeScaffold({
      projectRoot: empty,
      outputPath: join(empty, "out.ts"),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/package\.json not found/);
    }
  });

  it("returns ok:false on malformed package.json (QB#3 honest)", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-cli-any-badio-"));
    writeFileSync(join(dir, "package.json"), "{ not valid }");
    const result = writeScaffold({
      projectRoot: dir,
      outputPath: join(dir, "out.ts"),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/failed to parse/);
    }
  });
});
