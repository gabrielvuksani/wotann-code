/**
 * CLI-Anything — 7-phase CLI harness generator inspired by HKUDS/CLI-Anything.
 *
 * Introspects a JS/TS project's `package.json` and emits a complete
 * Commander-based CLI harness: implementation, test plan, Vitest tests,
 * README usage docs, and a package.json bin patch.
 *
 * Pipeline:
 *   1. Analyze    — read package.json, scripts, tsconfig, entry
 *   2. Design     — derive command names/descriptions and output layout
 *   3. Implement  — render TypeScript CLI source backed by Commander
 *   4. Test plan  — describe behavior checks per generated command
 *   5. Tests      — render Vitest smoke tests for generated source
 *   6. Document   — render README usage docs
 *   7. Publish    — render package.json bin/export patch guidance
 *
 * Quality bars:
 *   - QB#3 honest result: missing/invalid package.json returns
 *     {ok:false, error} with a clear message — never fake success.
 *   - QB#7: pure functions, no module-globals. analyzeProject + emitScaffoldedCli
 *     are referentially transparent given their inputs.
 *   - QB#13: zero process.env reads — caller passes everything via input.
 *   - All public types are `readonly`.
 *
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Input to the scaffold writer. */
export interface ScaffoldInput {
  /** Absolute path to the project root containing package.json. */
  readonly projectRoot: string;
  /** Absolute path where the generated CLI source file will be written. */
  readonly outputPath: string;
  /** Optional CLI name override. Defaults to package.json `name`. */
  readonly cliName?: string;
}

/** Result of analyzing a project. */
export interface ProjectAnalysis {
  readonly packageName: string;
  readonly version: string;
  readonly description: string;
  readonly scripts: readonly { readonly name: string; readonly command: string }[];
  readonly hasTypeScript: boolean;
  readonly entryPoint: string | null;
}

export type CliGenerationPhase =
  | "analyze"
  | "design"
  | "implement"
  | "test-plan"
  | "tests"
  | "document"
  | "publish";

export const CLI_GENERATION_PHASES: readonly CliGenerationPhase[] = [
  "analyze",
  "design",
  "implement",
  "test-plan",
  "tests",
  "document",
  "publish",
];

export interface CliCommandDesign {
  readonly name: string;
  readonly description: string;
  readonly scriptName: string;
  readonly scriptCommand: string;
}

export interface CliHarnessDesign {
  readonly cliName: string;
  readonly description: string;
  readonly commands: readonly CliCommandDesign[];
  readonly hasTypeScript: boolean;
  readonly entryPoint: string | null;
}

export interface GeneratedCliFile {
  readonly path: string;
  readonly content: string;
}

export interface CliHarnessGeneration {
  readonly phases: readonly CliGenerationPhase[];
  readonly analysis: ProjectAnalysis;
  readonly design: CliHarnessDesign;
  readonly files: readonly GeneratedCliFile[];
}

/** Result of writing a scaffold. Discriminated union for QB#3 honesty. */
export type ScaffoldResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string };

export type GeneratedCliWriteResult =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly error: string };

/**
 * Read and parse a project's package.json + sibling tsconfig.json. Pure
 * function — no caching, no env reads, no surprises.
 */
export function analyzeProject(root: string): ProjectAnalysis {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`package.json not found at ${pkgPath}`);
  }
  const raw = readFileSync(pkgPath, "utf-8");
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`failed to parse ${pkgPath}: ${msg}`);
  }

  const scriptsObj = (pkg.scripts ?? {}) as Record<string, unknown>;
  const scripts = Object.entries(scriptsObj)
    .filter(([, v]) => typeof v === "string")
    .map(([name, command]) => ({ name, command: String(command) }));

  const hasTypeScript = existsSync(join(root, "tsconfig.json"));

  // Entry resolution priority: main → module → exports["."] → null.
  const entryFromExports = (() => {
    const exp = pkg.exports;
    if (exp && typeof exp === "object" && !Array.isArray(exp)) {
      const dot = (exp as Record<string, unknown>)["."];
      if (typeof dot === "string") return dot;
      if (dot && typeof dot === "object" && !Array.isArray(dot)) {
        const dotImport = (dot as Record<string, unknown>).import;
        if (typeof dotImport === "string") return dotImport;
      }
    }
    return null;
  })();
  const entryPoint =
    (typeof pkg.main === "string" ? pkg.main : null) ??
    (typeof pkg.module === "string" ? pkg.module : null) ??
    entryFromExports;

  return {
    packageName: typeof pkg.name === "string" ? pkg.name : "(unnamed)",
    version: typeof pkg.version === "string" ? pkg.version : "0.0.0",
    description: typeof pkg.description === "string" ? pkg.description : "",
    scripts,
    hasTypeScript,
    entryPoint,
  };
}

export function designCliHarness(analysis: ProjectAnalysis, cliName?: string): CliHarnessDesign {
  const name = sanitizeCliName(cliName ?? analysis.packageName);
  const commands = analysis.scripts.map((script) => ({
    name: sanitizeCliName(script.name),
    description: `Run npm script: ${script.command}`,
    scriptName: script.name,
    scriptCommand: script.command,
  }));
  return {
    cliName: name,
    description: analysis.description || `Command-line interface for ${analysis.packageName}`,
    commands,
    hasTypeScript: analysis.hasTypeScript,
    entryPoint: analysis.entryPoint,
  };
}

/**
 * Render a Commander-based CLI source body that maps every npm script
 * to a subcommand. Pure function — same input always produces same
 * output. Caller decides what to do with the string (write, print, diff).
 */
export function emitScaffoldedCli(analysis: ProjectAnalysis, cliName?: string): string {
  const design = designCliHarness(analysis, cliName);
  const lines: string[] = [];
  lines.push(`#!/usr/bin/env node`);
  lines.push(`/**`);
  lines.push(` * WOTANN cli-anything generated CLI harness.`);
  lines.push(` * Source project: ${analysis.packageName}@${analysis.version}`);
  lines.push(` * ${analysis.scripts.length} npm scripts mapped to subcommands.`);
  lines.push(` */`);
  lines.push(``);
  lines.push(`import { Command } from "commander";`);
  lines.push(`import { execFileSync } from "node:child_process";`);
  lines.push(``);
  lines.push(`const program = new Command();`);
  lines.push(``);
  lines.push(`program`);
  lines.push(`  .name(${JSON.stringify(design.cliName)})`);
  lines.push(`  .description(${JSON.stringify(design.description)})`);
  lines.push(`  .version(${JSON.stringify(analysis.version)});`);
  lines.push(``);
  if (design.commands.length === 0) {
    lines.push(
      `// No npm scripts found in source package.json; CLI exposes --help and --version.`,
    );
    lines.push(``);
  }
  for (const command of design.commands) {
    lines.push(`program`);
    lines.push(`  .command(${JSON.stringify(command.name)})`);
    lines.push(`  .description(${JSON.stringify(command.description)})`);
    lines.push(`  .action(() => {`);
    // CRIT audit fix: emit Windows-aware npm resolution so the generated
    // CLI runs on win32 (npm ships as npm.cmd). Uses an inline ternary so
    // the emitted file doesn't need an extra import.
    lines.push(
      `    execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", ${JSON.stringify(command.scriptName)}], {`,
    );
    lines.push(`      stdio: "inherit",`);
    lines.push(`      cwd: process.cwd(),`);
    lines.push(`    });`);
    lines.push(`  });`);
    lines.push(``);
  }
  lines.push(`program.parse(process.argv);`);
  lines.push(``);
  return lines.join("\n");
}

export function emitCliTestPlan(design: CliHarnessDesign): string {
  const lines = [
    `# ${design.cliName} CLI test plan`,
    "",
    "1. `--help` prints command help without executing project scripts.",
    "2. `--version` prints the package version.",
  ];
  for (const command of design.commands) {
    lines.push(
      `${lines.length + 1}. \`${design.cliName} ${command.name}\` delegates to \`npm run ${command.scriptName}\` with inherited stdio.`,
    );
  }
  if (design.commands.length === 0) {
    lines.push("3. Empty-script projects still expose help/version and exit cleanly.");
  }
  return `${lines.join("\n")}\n`;
}

export function emitGeneratedCliTests(design: CliHarnessDesign): string {
  const lines = [
    `import { describe, it, expect } from "vitest";`,
    `import { readFileSync } from "node:fs";`,
    `import { join } from "node:path";`,
    ``,
    `describe(${JSON.stringify(`${design.cliName} generated CLI source`)}, () => {`,
    `  const source = readFileSync(join(__dirname, "cli.ts"), "utf-8");`,
    ``,
    `  it("registers the CLI name", () => {`,
    `    expect(source).toContain(${JSON.stringify(`.name("${design.cliName}")`)});`,
    `  });`,
  ];
  for (const command of design.commands) {
    lines.push(
      ``,
      `  it(${JSON.stringify(`registers ${command.name}`)}, () => {`,
      `    expect(source).toContain(${JSON.stringify(`.command("${command.name}")`)});`,
      `    expect(source).toContain(${JSON.stringify(`["run", "${command.scriptName}"]`)});`,
      `  });`,
    );
  }
  lines.push(`});`, ``);
  return lines.join("\n");
}

export function emitCliReadme(analysis: ProjectAnalysis, design: CliHarnessDesign): string {
  const lines = [
    `# ${design.cliName}`,
    "",
    design.description,
    "",
    "## Usage",
    "",
    "```bash",
    `${design.cliName} --help`,
    "```",
    "",
  ];
  if (design.commands.length > 0) {
    lines.push("## Commands", "");
    for (const command of design.commands) {
      lines.push(`- \`${design.cliName} ${command.name}\` — ${command.description}`);
    }
    lines.push("");
  }
  lines.push(
    "## Source project",
    "",
    `Generated from \`${analysis.packageName}@${analysis.version}\`.`,
    "",
  );
  return lines.join("\n");
}

export function emitHarnessGuide(design: CliHarnessDesign): string {
  const lines = [
    `# ${design.cliName} HARNESS`,
    "",
    "## Quick start",
    "",
    `Run \`${design.cliName} --help\` to inspect available commands.`,
    "",
    "## Command map",
    "",
  ];
  if (design.commands.length === 0) {
    lines.push("This project has no npm scripts, so the harness exposes help/version only.", "");
  } else {
    for (const command of design.commands) {
      lines.push(`- \`${command.name}\` -> \`npm run ${command.scriptName}\``);
    }
    lines.push("");
  }
  lines.push(
    "## Progressive disclosure",
    "",
    "Start with --help, run one generated subcommand at a time, then inspect TEST_PLAN.md before publishing.",
    "",
  );
  return lines.join("\n");
}

export function emitPublishManifestPatch(design: CliHarnessDesign): string {
  return `${JSON.stringify(
    {
      bin: {
        [design.cliName]: "./dist/cli.js",
      },
      files: ["dist", "README.md"],
    },
    null,
    2,
  )}\n`;
}

export function generateCliHarness(input: {
  readonly projectRoot: string;
  readonly outputDir?: string;
  readonly cliName?: string;
}): CliHarnessGeneration {
  const analysis = analyzeProject(input.projectRoot);
  const design = designCliHarness(analysis, input.cliName);
  const outputDir = input.outputDir ?? "generated-cli";
  const files: readonly GeneratedCliFile[] = [
    { path: join(outputDir, "cli.ts"), content: emitScaffoldedCli(analysis, design.cliName) },
    { path: join(outputDir, "TEST_PLAN.md"), content: emitCliTestPlan(design) },
    { path: join(outputDir, "cli.test.ts"), content: emitGeneratedCliTests(design) },
    { path: join(outputDir, "README.md"), content: emitCliReadme(analysis, design) },
    { path: join(outputDir, "HARNESS.md"), content: emitHarnessGuide(design) },
    { path: join(outputDir, "package.bin.patch.json"), content: emitPublishManifestPatch(design) },
  ];
  return { phases: CLI_GENERATION_PHASES, analysis, design, files };
}

export function writeGeneratedCliHarness(input: {
  readonly projectRoot: string;
  readonly outputDir: string;
  readonly cliName?: string;
}): GeneratedCliWriteResult {
  let generation: CliHarnessGeneration;
  try {
    generation = generateCliHarness(input);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const written: string[] = [];
  try {
    for (const file of generation.files) {
      const target = resolve(file.path);
      const dir = dirname(target);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(target, file.content, { mode: 0o644 });
      written.push(target);
    }
  } catch (err) {
    return { ok: false, error: `write failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, files: written };
}

/**
 * Orchestrate: analyze → emit → write. Returns a discriminated union
 * so callers can branch on success without try/catch (QB#3 honest stub).
 */
export function writeScaffold(input: ScaffoldInput): ScaffoldResult {
  let analysis: ProjectAnalysis;
  try {
    analysis = analyzeProject(input.projectRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }

  const body = emitScaffoldedCli(analysis, input.cliName);
  const target = resolve(input.outputPath);
  try {
    const dir = dirname(target);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(target, body, { mode: 0o644 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `write failed: ${msg}` };
  }
  return { ok: true, path: target };
}

function sanitizeCliName(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-");
  return sanitized.length > 0 ? sanitized : "generated-cli";
}
