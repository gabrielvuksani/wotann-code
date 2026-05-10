/**
 * `wotann ow agent-manifest <verb>` — AAIF agent.yaml CLI.
 *
 * Wires src/agents/yaml-manifest.ts to the user surface.
 *
 * Verbs:
 *   wotann ow agent-manifest validate <file.yaml>
 *   wotann ow agent-manifest show <file.yaml>     — JSON dump
 *   wotann ow agent-manifest steer <file.yaml> <query>
 *     Builds a steering prompt with top-K few-shot examples by
 *     Jaccard similarity to the query.
 *   wotann ow agent-manifest diff <a.yaml> <b.yaml>
 *   wotann ow agent-manifest merge <base.yaml> <override.yaml>
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  buildSteeringPrompt,
  diffManifests,
  mergeManifests,
  parseAgentYaml,
  serializeAgentYaml,
  validateManifest,
} from "../../agents/yaml-manifest.js";

async function readYaml(path: string): Promise<string> {
  try {
    return await fs.readFile(path, "utf8");
  } catch (err) {
    process.stderr.write(`Cannot read ${path}: ${(err as Error).message}\n`);
    process.exit(2);
  }
}

async function runValidate(file: string): Promise<void> {
  const raw = await readYaml(file);
  const parsed = parseAgentYaml(raw);
  if (!parsed.ok) {
    process.stderr.write(`PARSE: ${parsed.error}${parsed.line ? ` (line ${parsed.line})` : ""}\n`);
    process.exit(1);
  }
  const v = validateManifest(parsed.manifest);
  if (!v.ok) {
    process.stderr.write(`INVALID:\n  - ${v.errors.join("\n  - ")}\n`);
    process.exit(1);
  }
  process.stdout.write(`VALID: ${parsed.manifest.name}\n`);
  process.exit(0);
}

async function runShow(file: string): Promise<void> {
  const raw = await readYaml(file);
  const parsed = parseAgentYaml(raw);
  if (!parsed.ok) {
    process.stderr.write(`PARSE: ${parsed.error}\n`);
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(parsed.manifest, null, 2)}\n`);
  process.exit(0);
}

async function runSteer(file: string, query: string): Promise<void> {
  const raw = await readYaml(file);
  const parsed = parseAgentYaml(raw);
  if (!parsed.ok) {
    process.stderr.write(`PARSE: ${parsed.error}\n`);
    process.exit(1);
  }
  const prompt = buildSteeringPrompt(parsed.manifest, query);
  process.stdout.write(`${prompt}\n`);
  process.exit(0);
}

async function runDiff(a: string, b: string): Promise<void> {
  const [rawA, rawB] = await Promise.all([readYaml(a), readYaml(b)]);
  const pA = parseAgentYaml(rawA);
  const pB = parseAgentYaml(rawB);
  if (!pA.ok || !pB.ok) {
    process.stderr.write(`PARSE failure (a=${pA.ok}, b=${pB.ok})\n`);
    process.exit(1);
  }
  const d = diffManifests(pA.manifest, pB.manifest);
  process.stdout.write(`${JSON.stringify(d, null, 2)}\n`);
  process.exit(0);
}

async function runMerge(base: string, override: string): Promise<void> {
  const [rawBase, rawOverride] = await Promise.all([readYaml(base), readYaml(override)]);
  const pBase = parseAgentYaml(rawBase);
  const pOverride = parseAgentYaml(rawOverride);
  if (!pBase.ok || !pOverride.ok) {
    process.stderr.write(`PARSE failure\n`);
    process.exit(1);
  }
  const merged = mergeManifests(pBase.manifest, pOverride.manifest);
  process.stdout.write(serializeAgentYaml(merged));
  process.exit(0);
}

export function registerAgentManifestWire(parent: Command): void {
  const cmd = parent
    .command("agent-manifest")
    .description("AAIF agent.yaml — validate, show, steer, diff, merge");

  cmd.command("validate <file>").action(async (file: string) => runValidate(file));
  cmd.command("show <file>").action(async (file: string) => runShow(file));
  cmd
    .command("steer <file> <query>")
    .description("Build steering prompt with top-K examples by Jaccard")
    .action(async (file: string, query: string) => runSteer(file, query));
  cmd.command("diff <a> <b>").action(async (a: string, b: string) => runDiff(a, b));
  cmd.command("merge <base> <override>").action(async (b: string, o: string) => runMerge(b, o));
}
