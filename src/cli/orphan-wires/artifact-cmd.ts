/**
 * `wotann ow artifact <verb>` — single-HTML artifact builder CLI.
 *
 * Verbs:
 *   wotann ow artifact build --name <n> [--kind react-component|react-page|html-only]
 *                            [--body <jsx-or-html-or-file>] [--theme <preset>]
 *                            [--out <dir>] [--title <t>]
 *
 *   wotann ow artifact list-themes
 *     Lists the 10 built-in theme presets.
 *
 *   wotann ow artifact example
 *     Builds a sample 'counter' artifact and writes it to ./<name>.html.
 */

import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import {
  buildArtifact,
  writeArtifact,
  type ArtifactKind,
  type ArtifactWriter,
} from "../../desktop/web-artifacts-builder.js";
import { THEME_PRESETS, listPresetNames, type ThemePreset } from "../../design/theme-presets.js";

function nodeWriter(): ArtifactWriter {
  return {
    async writeFile(path, content) {
      await fs.writeFile(path, content, "utf8");
    },
    async mkdir(path, options) {
      await fs.mkdir(path, options);
    },
  };
}

function isKind(s: string): s is ArtifactKind {
  return s === "react-component" || s === "react-page" || s === "html-only";
}

interface BuildOpts {
  readonly name?: string;
  readonly kind?: string;
  readonly body?: string;
  readonly bodyFile?: string;
  readonly theme?: string;
  readonly out?: string;
  readonly title?: string;
}

async function runBuild(opts: BuildOpts): Promise<void> {
  if (!opts.name) {
    process.stderr.write("--name <text> is required\n");
    process.exit(2);
  }
  const kind = opts.kind && isKind(opts.kind) ? opts.kind : "react-component";

  let body = opts.body;
  if (!body && opts.bodyFile) {
    try {
      body = await fs.readFile(opts.bodyFile, "utf8");
    } catch (err) {
      process.stderr.write(`Cannot read --body-file: ${(err as Error).message}\n`);
      process.exit(2);
    }
  }
  if (!body) {
    process.stderr.write("--body <jsx-or-html> or --body-file <path> required\n");
    process.exit(2);
  }

  let themePreset: ThemePreset | undefined;
  if (opts.theme) {
    const p = THEME_PRESETS[opts.theme];
    if (!p) {
      process.stderr.write(
        `Unknown theme: ${opts.theme}. Available: ${listPresetNames().join(", ")}\n`,
      );
      process.exit(2);
    }
    themePreset = p;
  }

  const result = buildArtifact({
    name: opts.name,
    kind,
    ...(kind === "html-only" ? { htmlBody: body } : { componentBody: body }),
    ...(themePreset ? { themePreset } : {}),
    ...(opts.title ? { title: opts.title } : {}),
  });

  if (!result.ok) {
    process.stderr.write(`build failed: ${result.error}\n`);
    process.exit(1);
  }

  const outDir = resolve(opts.out ?? process.cwd());
  const written = await writeArtifact(result, outDir, nodeWriter());
  if (!written.ok) {
    process.stderr.write(`write failed: ${written.error}\n`);
    process.exit(1);
  }
  process.stdout.write(`Wrote ${result.bytes.toLocaleString()} bytes to ${written.path}\n`);
  process.exit(0);
}

function runListThemes(): never {
  const names = listPresetNames();
  process.stdout.write(`Theme presets (${names.length}):\n`);
  for (const n of names) {
    const p = THEME_PRESETS[n];
    if (!p) continue;
    process.stdout.write(
      `  ${n.padEnd(18)} ${p.mode.padEnd(6)} ${p.displayName} — ${p.description}\n`,
    );
  }
  process.exit(0);
}

async function runExample(): Promise<void> {
  const result = buildArtifact({
    name: "wotann-counter",
    kind: "react-component",
    title: "WOTANN Counter — Example",
    themePreset: THEME_PRESETS.norse,
    componentBody: `
const [count, setCount] = React.useState(0);
return (
  <main className="min-h-screen p-8 flex flex-col items-center justify-center gap-6">
    <h1 className="text-4xl font-semibold">WOTANN Counter</h1>
    <div className="text-7xl font-mono tabular-nums">{count}</div>
    <div className="flex gap-3">
      <button
        className="px-4 py-2 rounded-md border border-current"
        onClick={() => setCount(c => c - 1)}
      >−</button>
      <button
        className="px-4 py-2 rounded-md border border-current"
        onClick={() => setCount(0)}
      >reset</button>
      <button
        className="px-4 py-2 rounded-md border border-current"
        onClick={() => setCount(c => c + 1)}
      >+</button>
    </div>
  </main>
);
`.trim(),
  });
  if (!result.ok) {
    process.stderr.write(`example build failed: ${result.error}\n`);
    process.exit(1);
  }
  const written = await writeArtifact(result, process.cwd(), nodeWriter());
  if (!written.ok) {
    process.stderr.write(`write failed: ${written.error}\n`);
    process.exit(1);
  }
  process.stdout.write(`Wrote example artifact: ${written.path}\n`);
  process.stdout.write(`Open it in a browser: open ${written.path}\n`);
  process.exit(0);
}

export function registerArtifactWire(parent: Command): void {
  const cmd = parent
    .command("artifact")
    .description("Build single-HTML artifacts (React + Tailwind + theme)");

  cmd
    .command("build")
    .description("Build an artifact from a body string or file")
    .requiredOption("--name <text>", "Filename (no extension); letters/digits/dash/underscore")
    .option("--kind <k>", "react-component | react-page | html-only (default: react-component)")
    .option("--body <text>", "JSX or HTML body inline")
    .option("--body-file <path>", "Read body from file")
    .option("--theme <preset>", "Theme preset (see list-themes)")
    .option("--title <text>", "Page title (default: --name)")
    .option("--out <dir>", "Output directory (default: cwd)")
    .action(async (opts: BuildOpts) => {
      try {
        await runBuild(opts);
      } catch (err) {
        process.stderr.write(`artifact build failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });

  cmd
    .command("list-themes")
    .description("List the 10 built-in theme presets")
    .action(() => runListThemes());

  cmd
    .command("example")
    .description("Build a sample 'counter' artifact and write to cwd")
    .action(async () => {
      try {
        await runExample();
      } catch (err) {
        process.stderr.write(`example failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}
