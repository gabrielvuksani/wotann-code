/**
 * `wotann ow mcp-scaffold <verb>` — Cline `add-a-tool` scaffolder CLI.
 *
 * Wires src/mcp/mcp-scaffolder.ts to a discoverable user surface —
 * closes the partial-museum gap flagged by the deep audit.
 *
 * Verbs:
 *   wotann ow mcp-scaffold from-json <file> [--out <dir>] [--dry-run]
 *     Reads a ToolScaffoldRequest JSON file and generates the MCP
 *     server scaffold (5 files: src/server.ts, package.json,
 *     tsconfig.json, README.md, test/server.test.ts).
 *
 *   wotann ow mcp-scaffold example
 *     Prints a sample ToolScaffoldRequest JSON to stdout.
 */

import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import {
  createNodeScaffoldFs,
  scaffoldMcpServer,
  validateScaffoldRequest,
  writeScaffold,
  type ToolScaffoldRequest,
} from "../../mcp/mcp-scaffolder.js";

const EXAMPLE_REQUEST: ToolScaffoldRequest = {
  name: "weather-mcp",
  description: "MCP server for weather lookups",
  transport: "stdio",
  tools: [
    {
      name: "get_current_weather",
      description: "Get the current weather for a city",
      inputSchema: {
        city: {
          type: "string",
          required: true,
          description: "City name",
        },
        units: {
          type: "string",
          required: false,
          description: "metric | imperial",
        },
      },
      handlerStub: "// TODO: call weather API and return current conditions",
    },
    {
      name: "get_forecast",
      description: "5-day weather forecast for a city",
      inputSchema: {
        city: {
          type: "string",
          required: true,
        },
      },
      handlerStub: "// TODO: call forecast API and return next 5 days",
    },
  ],
};

interface FromJsonOpts {
  readonly out?: string;
  readonly dryRun?: boolean;
}

async function runFromJson(file: string, opts: FromJsonOpts): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    process.stderr.write(`Cannot read ${file}: ${(err as Error).message}\n`);
    process.exit(2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`JSON parse error: ${(err as Error).message}\n`);
    process.exit(2);
  }
  const validation = validateScaffoldRequest(parsed as ToolScaffoldRequest);
  if (!validation.ok) {
    process.stderr.write(`INVALID:\n  - ${validation.errors.join("\n  - ")}\n`);
    process.exit(1);
  }
  const request = parsed as ToolScaffoldRequest;
  const result = scaffoldMcpServer(request);
  if (!result.ok) {
    process.stderr.write(`scaffold error:\n  - ${result.errors.join("\n  - ")}\n`);
    process.exit(1);
  }

  if (opts.dryRun) {
    for (const file of result.files) {
      process.stdout.write(`# ${file.path} (${file.content.length} bytes)\n`);
    }
    process.exit(0);
  }

  const outDir = resolve(opts.out ?? `./${request.name}`);
  const nodeFs = await createNodeScaffoldFs();
  const writeResult = await writeScaffold(result, outDir, nodeFs);
  if (!writeResult.ok) {
    process.stderr.write(`write failed: ${writeResult.error}\n`);
    process.exit(1);
  }
  process.stdout.write(`Wrote ${writeResult.paths.length} files to ${outDir}\n`);
  for (const path of writeResult.paths) process.stdout.write(`  ${path}\n`);
  process.exit(0);
}

function runExample(): never {
  process.stdout.write(`${JSON.stringify(EXAMPLE_REQUEST, null, 2)}\n`);
  process.exit(0);
}

export function registerMcpScaffoldWire(parent: Command): void {
  const cmd = parent
    .command("mcp-scaffold")
    .description("Generate a complete MCP server scaffold from a typed request");

  cmd
    .command("from-json <file>")
    .description("Read a ToolScaffoldRequest JSON file and generate the MCP server")
    .option("--out <dir>", "Output directory (default: ./<name>)")
    .option("--dry-run", "Print file list without writing", false)
    .action(async (file: string, opts: FromJsonOpts) => {
      try {
        await runFromJson(file, opts);
      } catch (err) {
        process.stderr.write(`scaffold failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });

  cmd
    .command("example")
    .description("Print a sample ToolScaffoldRequest JSON")
    .action(() => runExample());
}
