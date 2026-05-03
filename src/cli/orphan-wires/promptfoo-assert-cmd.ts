/**
 * `wotann ow assert run <case-file.json>` — surfaces the
 * promptfoo-style assertion engine as a CLI command. The case-file is a
 * JSON document with the AssertionCase schema; the CLI evaluates it and
 * prints a human-readable pass/fail summary.
 *
 * Round 63 lane-B port surfacing src/ports/promptfoo-assertions.ts.
 *
 * Pattern matches src/cli/orphan-wires/cli-anything-cmd.ts: thin
 * Commander wrapper over the public port API. Errors print to stderr;
 * exit code is 0 if all cases pass, 1 if any case fails or returns
 * unknown.
 *
 * QB#3 honest stub: malformed JSON or schema -> stderr error + exit 1.
 *      Never silent success.
 */

import { readFileSync } from "node:fs";

import type { Command } from "commander";

import { evaluateCases, type AssertionCase } from "../../ports/promptfoo-assertions.js";

interface RunOpts {
  readonly verbose?: boolean;
}

function isAssertionCase(value: unknown): value is AssertionCase {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.output === "string" && Array.isArray(v.assertions);
}

function isCaseList(value: unknown): value is readonly AssertionCase[] {
  return Array.isArray(value) && value.every(isAssertionCase);
}

export function registerPromptfooAssertWire(parent: Command): void {
  const cmd = parent
    .command("assert")
    .description(
      "Promptfoo-style declarative assertions over LLM outputs (port of promptfoo/promptfoo)",
    );

  cmd
    .command("run <case-file>")
    .description("Evaluate a JSON file containing an array of AssertionCase records")
    .option("--verbose", "Print every assertion's reason, not just failures", false)
    .action(async (caseFile: string, opts: RunOpts) => {
      let raw: string;
      try {
        raw = readFileSync(caseFile, "utf-8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[assert] cannot read ${caseFile}: ${msg}\n`);
        process.exit(1);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[assert] invalid JSON in ${caseFile}: ${msg}\n`);
        process.exit(1);
      }
      if (!isCaseList(parsed)) {
        process.stderr.write(
          `[assert] ${caseFile} must be an array of AssertionCase records ({id, output, assertions})\n`,
        );
        process.exit(1);
      }
      const result = await evaluateCases(parsed);
      const lines: string[] = [];
      lines.push(
        `[assert] cases=${result.cases.length} passed=${result.passed} failed=${result.failed} unknown=${result.unknown}`,
      );
      for (const c of result.cases) {
        const status = c.pass
          ? "PASS"
          : c.results.some((r) => r.verdict === "unknown")
            ? "UNKNOWN"
            : "FAIL";
        lines.push(`  ${status} ${c.caseId} score=${c.score}/${c.maxScore}`);
        if (opts.verbose || !c.pass) {
          for (const r of c.results) {
            if (opts.verbose || r.verdict !== "pass") {
              lines.push(`    [${r.verdict}] ${r.assertion.type}: ${r.reason}`);
            }
          }
        }
      }
      process.stdout.write(lines.join("\n") + "\n");
      process.exit(result.failed === 0 && result.unknown === 0 ? 0 : 1);
    });
}
